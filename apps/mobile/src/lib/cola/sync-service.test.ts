import type {
  ConnectionNoticeRequest,
  ConnectionNoticeResponse,
  PendingFieldEvent,
  ShiftOfflineData,
  SyncBatchRequest,
  SyncBatchResponse,
} from '@garita/shared';
import {
  createFieldRepository,
  type FieldDatabase,
  type LocalCheckpointRecord,
  type MigrationDatabase,
  type LocalPanicAlert,
} from '@/lib/db/database';
import {
  dismissSyncNotice,
  getSyncSnapshot,
  processSyncQueue,
  resetSyncServiceForTesting,
  sendConnectionNoticeIfNeeded,
  setSyncServiceForTesting,
  initSyncService,
} from './sync-service';
import { holdEvent, releaseEvent } from './held-events';
import { ApiError } from '@/lib/api-client';
import { z } from 'zod';
import { dispatchPanicAlert } from '@/features/panico/transport';
import * as Network from 'expo-network';
import { AppState } from 'react-native';

jest.mock('@/lib/fotos/photo-queue', () => ({ processIncidentPhotos: jest.fn() }));
jest.mock('@/features/panico/transport', () => ({ dispatchPanicAlert: jest.fn() }));

class MockMemoryDatabase implements FieldDatabase, MigrationDatabase {
  version = 4;
  shift: unknown | null = null;
  events: PendingFieldEvent[] = [];
  sent = new Set<string>();
  rejected = new Map<string, string>();
  records: LocalCheckpointRecord[] = [];
  meta = new Map<string, string>();
  panics: LocalPanicAlert[] = [];
  photos: {
    photoId: string;
    incidentId: string;
    uri: string;
    attempts: number;
    nextAttemptAt: string | null;
  }[] = [];
  async readIncidentPhotos() {
    return this.photos;
  }
  async deleteIncidentPhoto(photoId: string) {
    this.photos = this.photos.filter((photo) => photo.photoId !== photoId);
  }
  async readPanicAlerts() {
    return this.panics;
  }
  async insertPanicAlert(alert: LocalPanicAlert) {
    this.panics.push(alert);
  }
  async updatePanicAlert(alert: LocalPanicAlert) {
    this.panics = this.panics.map((saved) =>
      saved.request.alertId === alert.request.alertId ? alert : saved,
    );
  }

  async getVersion() {
    return this.version;
  }
  async setVersion(v: number) {
    this.version = v;
  }
  async exec() {}
  async transaction<T>(work: () => Promise<T>): Promise<T> {
    return work();
  }
  async replaceShift(data: ShiftOfflineData | null) {
    this.shift = data;
    if (!data) this.records = [];
  }
  async readShift() {
    return this.shift;
  }
  async insertEvent(event: PendingFieldEvent) {
    if (!this.events.some(({ id }) => id === event.id)) this.events.push(event);
  }
  async markEventSent(id: string) {
    this.sent.add(id);
  }
  async markEventRejected(id: string, reason: string) {
    this.rejected.set(id, reason);
  }
  async countPendingEvents() {
    return this.events.filter(
      ({ id, type }) =>
        !this.sent.has(id) &&
        !this.rejected.has(id) &&
        (type === 'checkpoint_record' || type === 'shift_close' || type === 'incident'),
    ).length;
  }
  async readEvents(limit?: number) {
    const active = this.events
      .filter(
        ({ id, type }) =>
          !this.sent.has(id) &&
          !this.rejected.has(id) &&
          (type === 'checkpoint_record' || type === 'shift_close' || type === 'incident'),
      )
      .sort((a, b) => {
        const timeDiff = Date.parse(a.occurredAtDevice) - Date.parse(b.occurredAtDevice);
        return timeDiff !== 0 ? timeDiff : Date.parse(a.createdAt) - Date.parse(b.createdAt);
      });
    return limit !== undefined ? active.slice(0, limit) : active;
  }
  async readPendingEvents(limit?: number) {
    return this.readEvents(limit);
  }
  async getSyncMeta(key: string) {
    return this.meta.get(key) ?? null;
  }
  async setSyncMeta(key: string, value: string) {
    this.meta.set(key, value);
  }
  async getPendingEventRejectReason(id: string) {
    return this.rejected.get(id) ?? null;
  }
  async insertCheckpointRecord(record: LocalCheckpointRecord) {
    const idx = this.records.findIndex((r) => r.recordId === record.recordId);
    if (idx >= 0) this.records[idx] = record;
    else this.records.push(record);
  }
  async readCheckpointRecords(shiftId?: string) {
    return shiftId ? this.records.filter((r) => r.shiftId === shiftId) : this.records;
  }
  async updateCheckpointRecordServerResult(
    recordId: string,
    result: 'recorded' | 'rejected',
    reason?: string | null,
  ) {
    const record = this.records.find((r) => r.recordId === recordId);
    if (record) {
      record.serverResult = result;
      record.serverReason = reason ?? null;
    }
  }
}

describe('SyncService (HU-13)', () => {
  let db: MockMemoryDatabase;
  let repo: ReturnType<typeof createFieldRepository>;
  let sendBatchMock: jest.Mock<Promise<SyncBatchResponse>, [SyncBatchRequest, (string | null)?]>;
  let sendNoticeMock: jest.Mock<
    Promise<ConnectionNoticeResponse>,
    [ConnectionNoticeRequest, (string | null)?]
  >;
  let credentialToken: string | null;
  let credentialReadError: Error | null;
  let deleteCredentialMock: jest.Mock<Promise<void>, []>;
  let fetchShiftStatusMock: jest.Mock<Promise<string>, [string]>;
  let onlineStatus: boolean;
  let appStateStatus: 'active' | 'background' | 'inactive';
  let timersScheduled: { fn: () => void; ms: number }[];

  const shiftData: ShiftOfflineData = {
    shift: {
      id: 'shift-100',
      siteId: 'site-1',
      siteName: 'Planta Industrial',
      startsAt: '2026-10-14T08:00:00.000Z',
      endsAt: '2026-10-14T16:00:00.000Z',
      timezone: 'America/Argentina/Buenos_Aires',
      assignmentId: 'assign-1',
    },
    rounds: [],
    windows: [],
    checkpoints: [],
    serverTime: { serverNowUtc: '2026-10-14T08:00:00.000Z' },
  };

  beforeEach(async () => {
    db = new MockMemoryDatabase();
    repo = createFieldRepository(db);
    await repo.saveShiftData(shiftData);
    credentialToken = 'cred-token-abc';
    credentialReadError = null;
    onlineStatus = true;
    appStateStatus = 'active';
    timersScheduled = [];

    sendBatchMock = jest.fn(async (req: SyncBatchRequest) => ({
      results: req.events.map((e) => ({
        status: 'accepted' as const,
        eventId:
          e.type === 'checkpoint_record'
            ? (e.payload as { recordId: string }).recordId
            : (e.payload as { eventId: string }).eventId,
        outcome: {
          result: 'recorded' as const,
          recordId:
            e.type === 'checkpoint_record'
              ? e.payload.recordId
              : '00000000-0000-4000-8000-000000000001',
          checkpointId: 'cp-1',
          countedFor: [],
          outOfWindow: false,
        },
      })),
      receivedAt: '2026-10-14T10:00:00.000Z',
    }));

    sendNoticeMock = jest.fn(async (_req: ConnectionNoticeRequest, _token?: string | null) => ({
      receivedAt: '2026-10-14T10:00:00.000Z',
    }));

    deleteCredentialMock = jest.fn(async () => {
      credentialToken = null;
    });

    fetchShiftStatusMock = jest.fn(async (_shiftId: string) => 'in_progress');

    setSyncServiceForTesting({
      now: () => new Date('2026-10-14T10:00:00.000Z'),
      online: async () => onlineStatus,
      appState: () => appStateStatus,
      repository: async () => repo,
      sendBatch: sendBatchMock,
      sendNotice: sendNoticeMock,
      getCredentialToken: async () => {
        if (credentialReadError) throw credentialReadError;
        return credentialToken;
      },
      deleteCredential: deleteCredentialMock,
      fetchShiftStatus: fetchShiftStatusMock,
      setTimeout: (fn, ms) => {
        timersScheduled.push({ fn, ms });
        return timersScheduled.length;
      },
      clearTimeout: () => {},
      setInterval: () => 1,
      clearInterval: () => {},
    });
  });

  afterEach(() => {
    resetSyncServiceForTesting();
  });

  async function addCheckpointEvent(id: string, occurredAtDevice: string): Promise<void> {
    await repo.addPendingEvent({
      id,
      type: 'checkpoint_record',
      payload: {
        recordId: id,
        shiftId: 'shift-100',
        method: 'qr',
        scannedValue: id,
        occurredAtDevice,
        location: {
          status: 'disabled',
          latitude: null,
          longitude: null,
          accuracyMeters: null,
          simulation: 'unavailable',
          takenAt: null,
        },
        phoneNfc: 'on',
      },
      occurredAtDevice,
      createdAt: occurredAtDevice,
    });
  }

  async function addPanic() {
    return repo.savePanicAlert({
      request: {
        alertId: '00000000-0000-4000-8000-000000000999',
        shiftId: 'shift-100',
        occurredAtDevice: '2026-10-14T10:00:00.000Z',
        location: {
          status: 'disabled',
          latitude: null,
          longitude: null,
          accuracyMeters: null,
          simulation: 'unavailable',
          takenAt: null,
        },
      },
      state: null,
      smsState: 'pending',
      attempts: 0,
    });
  }

  it('sends panic before 300 pending events through its own request', async () => {
    const panic = await addPanic();
    for (let index = 0; index < 300; index++)
      await addCheckpointEvent(
        `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
        '2026-10-14T08:10:00.000Z',
      );
    jest.mocked(dispatchPanicAlert).mockImplementation(async (alert) => {
      expect(sendBatchMock).not.toHaveBeenCalled();
      await repo.updatePanicAlert({
        ...alert,
        state: {
          alertId: alert.request.alertId,
          status: 'active',
          receivedAt: '2026-10-14T10:00:00Z',
          confirmedAt: null,
        },
      });
    });
    const start = Date.now();
    await processSyncQueue();
    expect(dispatchPanicAlert).toHaveBeenCalledWith(panic);
    expect(Date.now() - start).toBeLessThan(3000);
    expect(sendBatchMock).toHaveBeenCalledTimes(3);
  });

  it('keeps the close event and credential while panic is pending', async () => {
    await addPanic();
    await repo.addPendingEvent({
      id: '00000000-0000-4000-8000-000000000998',
      type: 'shift_close',
      payload: { shiftId: 'shift-100' },
      occurredAtDevice: '2026-10-14T10:01:00Z',
      createdAt: '2026-10-14T10:01:00Z',
    });
    jest.mocked(dispatchPanicAlert).mockResolvedValue(undefined);
    await processSyncQueue();
    expect(sendBatchMock).not.toHaveBeenCalled();
    expect(deleteCredentialMock).not.toHaveBeenCalled();
    expect(await repo.getShiftData()).not.toBeNull();
  });

  it('H1: sends a panic occurring before the offline close, then sends the close', async () => {
    await addPanic();
    const closeId = '00000000-0000-4000-8000-000000000998';
    await repo.addPendingEvent({
      id: closeId,
      type: 'shift_close',
      payload: { shiftId: 'shift-100' },
      occurredAtDevice: '2026-10-14T10:01:00Z',
      createdAt: '2026-10-14T10:01:00Z',
    });
    const order: string[] = [];
    jest.mocked(dispatchPanicAlert).mockImplementation(async (alert) => {
      order.push('panic');
      await repo.patchPanicAlert(alert.request.alertId, {
        state: {
          alertId: alert.request.alertId,
          status: 'active',
          receivedAt: '2026-10-14T10:00:01Z',
          confirmedAt: null,
        },
      });
    });
    sendBatchMock.mockImplementation(async () => {
      order.push('close');
      return {
        results: [{ eventId: closeId, status: 'duplicate' }],
        receivedAt: '2026-10-14T10:02:00Z',
      };
    });
    await processSyncQueue();
    expect(order).toEqual(['panic', 'close']);
    expect(deleteCredentialMock).toHaveBeenCalledTimes(1);
  });

  it('H1: preserves a legacy panic after local close without sending or blocking the close', async () => {
    const panic = await addPanic();
    const closeId = '00000000-0000-4000-8000-000000000998';
    await repo.addPendingEvent({
      id: closeId,
      type: 'shift_close',
      payload: { shiftId: 'shift-100' },
      occurredAtDevice: '2026-10-14T09:59:00Z',
      createdAt: '2026-10-14T09:59:00Z',
    });
    jest.mocked(dispatchPanicAlert).mockClear();
    sendBatchMock.mockResolvedValue({
      results: [{ eventId: closeId, status: 'duplicate' }],
      receivedAt: '2026-10-14T10:02:00Z',
    });
    await processSyncQueue();
    expect(dispatchPanicAlert).not.toHaveBeenCalled();
    expect(sendBatchMock).toHaveBeenCalledTimes(1);
    expect((await repo.listPanicAlerts())[0]).toMatchObject({
      state: null,
      blockedReason: 'shift_closed',
    });
    expect(await repo.getSyncMeta(`panic_after_close:${panic.request.alertId}`)).toBe(
      'Turno cerrado localmente',
    );
    expect(deleteCredentialMock).toHaveBeenCalledTimes(1);
  });

  it('resumes pending panic on network recovery and foreground', async () => {
    await addPanic();
    jest.mocked(dispatchPanicAlert).mockResolvedValue(undefined);
    const network = jest
      .spyOn(Network, 'addNetworkStateListener')
      .mockReturnValue({ remove: jest.fn() });
    const foreground = jest
      .spyOn(AppState, 'addEventListener')
      .mockReturnValue({ remove: jest.fn() });
    const stop = initSyncService();
    const onNetwork = network.mock.calls[0]![0];
    const onState = foreground.mock.calls[0]![1];
    await onNetwork({
      isConnected: true,
      isInternetReachable: true,
      type: Network.NetworkStateType.WIFI,
    });
    for (let index = 0; index < 30; index++) await Promise.resolve();
    expect(dispatchPanicAlert).toHaveBeenCalled();
    jest.mocked(dispatchPanicAlert).mockClear();
    onState('active');
    for (let index = 0; index < 30; index++) await Promise.resolve();
    expect(dispatchPanicAlert).toHaveBeenCalled();
    stop();
    network.mockRestore();
    foreground.mockRestore();
  });

  it('si piden sincronizar durante un envío, vuelve a intentarlo al terminar', async () => {
    await addCheckpointEvent('00000000-0000-4000-8000-000000000001', '2026-10-14T09:00:00.000Z');
    sendBatchMock.mockImplementationOnce(async () => {
      expect(await processSyncQueue()).toMatchObject({ success: false });
      return {
        results: [{ status: 'duplicate', eventId: '00000000-0000-4000-8000-000000000001' }],
        receivedAt: '2026-10-14T10:00:00.000Z',
      };
    });
    await processSyncQueue();
    expect(timersScheduled.map(({ ms }) => ms)).toEqual([0]);
  });

  it('si el envío se corta con un error inesperado, tampoco pierde el pedido', async () => {
    setSyncServiceForTesting({
      online: async () => true,
      repository: async () => {
        await processSyncQueue();
        throw new Error('base');
      },
      setTimeout: (fn, ms) => timersScheduled.push({ fn, ms }),
      clearTimeout: () => {},
    });
    await expect(processSyncQueue()).rejects.toThrow('base');
    await expect(processSyncQueue()).rejects.toThrow('base');
    expect(timersScheduled.map(({ ms }) => ms)).toEqual([0, 0]);

    // El reintento también falla: no queda un rechazo sin manejar y espera antes del próximo.
    timersScheduled.at(-1)?.fn();
    await new Promise<void>((resolve) => setImmediate(() => resolve()));
    expect(timersScheduled.at(-1)?.ms).toBeGreaterThan(0);
  });

  it('no envía una lectura que espera su ubicación ni lo que sigue', async () => {
    const ids = ['1', '2', '3'].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
    for (const [index, id] of ids.entries())
      await addCheckpointEvent(id, `2026-10-14T08:00:0${index}.000Z`);
    const sent = () =>
      sendBatchMock.mock.calls.flatMap(([request]) =>
        request.events.map((event) => (event.payload as { recordId: string }).recordId),
      );
    holdEvent(ids[1]!);
    await processSyncQueue();
    expect(sent()).toEqual([ids[0]]);
    expect(await repo.countPendingEvents()).toBe(2);
    releaseEvent(ids[1]!);
    await processSyncQueue();
    expect(sent()).toEqual(ids);
  });

  it('sends pending events in batches of up to 100 in order of occurredAtDevice (CA1, CA2)', async () => {
    // Add 120 checkpoint records with different times
    for (let i = 1; i <= 120; i++) {
      const pad = String(i).padStart(3, '0');
      const time = `2026-10-14T08:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`;
      const id = `00000000-0000-4000-8000-${pad.padStart(12, '0')}`;
      await repo.addPendingEvent({
        id,
        type: 'checkpoint_record',
        payload: {
          recordId: id,
          shiftId: 'shift-100',
          method: 'qr',
          scannedValue: `QR-${i}`,
          occurredAtDevice: time,
          location: {
            status: 'ok',
            latitude: -34.6,
            longitude: -58.4,
            accuracyMeters: 5,
            simulation: 'not_simulated',
            takenAt: time,
          },
          phoneNfc: 'on',
        },
        occurredAtDevice: time,
        createdAt: time,
      });
      await repo.saveCheckpointRecord({
        recordId: id,
        shiftId: 'shift-100',
        checkpointId: `cp-${i}`,
        checkpointName: `Punto ${i}`,
        occurredAtUtc: time,
        countedFor: [],
        outOfWindow: false,
        createdAt: time,
      });
    }

    expect(await repo.countPendingEvents()).toBe(120);

    const outcome = await processSyncQueue();

    expect(outcome.success).toBe(true);
    expect(outcome.batchesSent).toBe(2);
    expect(outcome.processed).toBe(120);

    // Batch 1 has 100 events
    expect(sendBatchMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        shiftId: 'shift-100',
        events: expect.any(Array),
        pendingCount: 20,
        syncedUntil: null,
      }),
      'cred-token-abc',
    );
    expect(sendBatchMock.mock.calls[0]![0].events).toHaveLength(100);

    // Batch 2 has remaining 20 events
    expect(sendBatchMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        shiftId: 'shift-100',
        events: expect.any(Array),
        pendingCount: 0,
      }),
      'cred-token-abc',
    );
    expect(sendBatchMock.mock.calls[1]![0].events).toHaveLength(20);

    // After sync, pending count is 0
    expect(await repo.countPendingEvents()).toBe(0);
  });

  it('H-2: limits database query to SYNC_BATCH_MAX_EVENTS per iteration without reading all rows into memory', async () => {
    for (let i = 1; i <= 250; i++) {
      const pad = String(i).padStart(3, '0');
      const time = `2026-10-14T08:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`;
      const id = `00000000-0000-4000-8000-${pad.padStart(12, '0')}`;
      await repo.addPendingEvent({
        id,
        type: 'checkpoint_record',
        payload: {
          recordId: id,
          shiftId: 'shift-100',
          method: 'qr',
          scannedValue: `QR-${i}`,
          occurredAtDevice: time,
          location: {
            status: 'ok',
            latitude: -34.6,
            longitude: -58.4,
            accuracyMeters: 5,
            simulation: 'not_simulated',
            takenAt: time,
          },
          phoneNfc: 'on',
        },
        occurredAtDevice: time,
        createdAt: time,
      });
    }

    const listSpy = jest.spyOn(repo, 'listPendingEvents');

    const outcome = await processSyncQueue();
    expect(outcome.success).toBe(true);
    expect(outcome.batchesSent).toBe(3);

    // Verify that every call to listPendingEvents received { limit: 100 }
    // (or { limit: 1 } at cleanup check) and that no call returned more than 100 rows
    expect(listSpy).toHaveBeenCalled();
    for (const call of listSpy.mock.calls) {
      const options = call[0];
      expect(options?.limit).toBeDefined();
      expect(options?.limit).toBeLessThanOrEqual(100);
    }
    for (const resultPromise of listSpy.mock.results) {
      const rows = await resultPromise.value;
      expect(rows.length).toBeLessThanOrEqual(100);
    }
  });

  it('updates checkpoint_records with server result when accepted', async () => {
    const id = '00000000-0000-4000-8000-000000000001';
    await repo.addPendingEvent({
      id,
      type: 'checkpoint_record',
      payload: {
        recordId: id,
        shiftId: 'shift-100',
        method: 'qr',
        scannedValue: 'QR-1',
        occurredAtDevice: '2026-10-14T08:30:00.000Z',
        location: {
          status: 'ok',
          latitude: -34.6,
          longitude: -58.4,
          accuracyMeters: 5,
          simulation: 'not_simulated',
          takenAt: '2026-10-14T08:30:00.000Z',
        },
        phoneNfc: 'on',
      },
      occurredAtDevice: '2026-10-14T08:30:00.000Z',
      createdAt: '2026-10-14T08:30:00.000Z',
    });
    await repo.saveCheckpointRecord({
      recordId: id,
      shiftId: 'shift-100',
      checkpointId: 'cp-1',
      checkpointName: 'Punto 1',
      occurredAtUtc: '2026-10-14T08:30:00.000Z',
      countedFor: [],
      outOfWindow: false,
      createdAt: '2026-10-14T08:30:00.000Z',
    });

    sendBatchMock.mockResolvedValueOnce({
      results: [
        {
          status: 'accepted',
          eventId: id,
          outcome: {
            result: 'rejected',
            recordId: id,
            reason: 'outdated_version',
          },
        },
      ],
      receivedAt: '2026-10-14T10:00:00.000Z',
    });

    await processSyncQueue();

    const records = await repo.listCheckpointRecords('shift-100');
    expect(records[0]!.serverResult).toBe('rejected');
    expect(records[0]!.serverReason).toBe('outdated_version');
  });

  it('handles resending after connection cut without duplicating locally (CA3)', async () => {
    const id = '00000000-0000-4000-8000-000000000001';
    await repo.addPendingEvent({
      id,
      type: 'checkpoint_record',
      payload: {
        recordId: id,
        shiftId: 'shift-100',
        method: 'qr',
        scannedValue: 'QR-1',
        occurredAtDevice: '2026-10-14T08:30:00.000Z',
        location: {
          status: 'ok',
          latitude: -34.6,
          longitude: -58.4,
          accuracyMeters: 5,
          simulation: 'not_simulated',
          takenAt: '2026-10-14T08:30:00.000Z',
        },
        phoneNfc: 'on',
      },
      occurredAtDevice: '2026-10-14T08:30:00.000Z',
      createdAt: '2026-10-14T08:30:00.000Z',
    });

    // Server returns duplicate (it had received it before the cut)
    sendBatchMock.mockResolvedValueOnce({
      results: [{ status: 'duplicate', eventId: id }],
      receivedAt: '2026-10-14T10:00:00.000Z',
    });

    await processSyncQueue();

    expect(await repo.countPendingEvents()).toBe(0);
    const records = await repo.listCheckpointRecords('shift-100');
    expect(records).toHaveLength(0); // wasn't in checkpoint_records or marked recorded
  });

  it('does not block the queue when an event is rejected by the server and stores reject_reason (Validation)', async () => {
    const badId = '00000000-0000-4000-8000-000000000001';
    const goodId = '00000000-0000-4000-8000-000000000002';

    await repo.addPendingEvent({
      id: badId,
      type: 'checkpoint_record',
      payload: {
        recordId: badId,
        shiftId: 'shift-100',
        method: 'qr',
        scannedValue: 'BAD',
        occurredAtDevice: '2026-10-14T08:10:00.000Z',
        location: {
          status: 'disabled',
          latitude: null,
          longitude: null,
          accuracyMeters: null,
          simulation: 'unavailable',
          takenAt: null,
        },
        phoneNfc: 'unsupported',
      },
      occurredAtDevice: '2026-10-14T08:10:00.000Z',
      createdAt: '2026-10-14T08:10:00.000Z',
    });

    await repo.addPendingEvent({
      id: goodId,
      type: 'checkpoint_record',
      payload: {
        recordId: goodId,
        shiftId: 'shift-100',
        method: 'qr',
        scannedValue: 'GOOD',
        occurredAtDevice: '2026-10-14T08:20:00.000Z',
        location: {
          status: 'disabled',
          latitude: null,
          longitude: null,
          accuracyMeters: null,
          simulation: 'unavailable',
          takenAt: null,
        },
        phoneNfc: 'unsupported',
      },
      occurredAtDevice: '2026-10-14T08:20:00.000Z',
      createdAt: '2026-10-14T08:20:00.000Z',
    });

    sendBatchMock.mockResolvedValueOnce({
      results: [
        {
          status: 'rejected',
          eventId: badId,
          reason: 'invalid_data',
          message: 'Datos inválidos',
        },
        {
          status: 'accepted',
          eventId: goodId,
          outcome: {
            result: 'recorded',
            recordId: goodId,
            checkpointId: 'cp-good',
            countedFor: [],
            outOfWindow: false,
          },
        },
      ],
      receivedAt: '2026-10-14T10:00:00.000Z',
    });

    const result = await processSyncQueue();
    expect(result.success).toBe(true);

    // The good one was accepted, the bad one was rejected
    expect(await repo.countPendingEvents()).toBe(0);
    expect(await repo.getPendingEventRejectReason(badId)).toBe('invalid_data');
  });

  it('retries with exponential backoff on network failure or 5xx without limit of attempts (CA11)', async () => {
    const id = '00000000-0000-4000-8000-000000000001';
    await repo.addPendingEvent({
      id,
      type: 'checkpoint_record',
      payload: {
        recordId: id,
        shiftId: 'shift-100',
        method: 'qr',
        scannedValue: 'QR-1',
        occurredAtDevice: '2026-10-14T08:30:00.000Z',
        location: {
          status: 'ok',
          latitude: -34.6,
          longitude: -58.4,
          accuracyMeters: 5,
          simulation: 'not_simulated',
          takenAt: '2026-10-14T08:30:00.000Z',
        },
        phoneNfc: 'on',
      },
      occurredAtDevice: '2026-10-14T08:30:00.000Z',
      createdAt: '2026-10-14T08:30:00.000Z',
    });

    sendBatchMock.mockRejectedValue(new Error('Network error (503 Service Unavailable)'));

    const outcome = await processSyncQueue();
    expect(outcome.success).toBe(false);

    // Nothing was marked sent
    expect(await repo.countPendingEvents()).toBe(1);

    // Timer was scheduled with initial backoff (5 seconds = 5000 ms)
    expect(timersScheduled).toHaveLength(1);
    expect(timersScheduled[0]!.ms).toBe(5000);

    // Fail again
    await processSyncQueue();
    expect(timersScheduled).toHaveLength(2);
    expect(timersScheduled[1]!.ms).toBe(10000); // 10 seconds
  });

  it('computes syncedUntil correctly for partial and complete synchronization (CA7)', async () => {
    const time1 = '2026-10-14T08:10:00.000Z';
    const time2 = '2026-10-14T08:20:00.000Z';
    const id1 = '00000000-0000-4000-8000-000000000001';
    const id2 = '00000000-0000-4000-8000-000000000002';

    await repo.addPendingEvent({
      id: id1,
      type: 'checkpoint_record',
      payload: {
        recordId: id1,
        shiftId: 'shift-100',
        method: 'qr',
        scannedValue: '1',
        occurredAtDevice: time1,
        location: {
          status: 'disabled',
          latitude: null,
          longitude: null,
          accuracyMeters: null,
          simulation: 'unavailable',
          takenAt: null,
        },
        phoneNfc: 'on',
      },
      occurredAtDevice: time1,
      createdAt: time1,
    });

    await repo.addPendingEvent({
      id: id2,
      type: 'checkpoint_record',
      payload: {
        recordId: id2,
        shiftId: 'shift-100',
        method: 'qr',
        scannedValue: '2',
        occurredAtDevice: time2,
        location: {
          status: 'disabled',
          latitude: null,
          longitude: null,
          accuracyMeters: null,
          simulation: 'unavailable',
          takenAt: null,
        },
        phoneNfc: 'on',
      },
      occurredAtDevice: time2,
      createdAt: time2,
    });

    // Send only first batch with event 1 accepted
    sendBatchMock.mockResolvedValueOnce({
      results: [
        {
          status: 'accepted',
          eventId: id1,
          outcome: {
            result: 'recorded',
            recordId: id1,
            checkpointId: 'cp-1',
            countedFor: [],
            outOfWindow: false,
          },
        },
      ],
      receivedAt: '2026-10-14T10:00:00.000Z',
    });

    await processSyncQueue();
    expect(await repo.getSyncMeta('synced_until')).toBe(time1);
  });

  it('CA7: advances syncedUntil through a rejected event at the end of the batch', async () => {
    const time1 = '2026-10-14T08:10:00.000Z';
    const time2 = '2026-10-14T08:20:00.000Z';
    const id1 = '00000000-0000-4000-8000-000000000011';
    const id2 = '00000000-0000-4000-8000-000000000012';
    await addCheckpointEvent(id1, time1);
    await addCheckpointEvent(id2, time2);
    sendBatchMock.mockResolvedValueOnce({
      results: [
        {
          status: 'accepted',
          eventId: id1,
          outcome: {
            result: 'recorded',
            recordId: id1,
            checkpointId: 'cp-1',
            countedFor: [],
            outOfWindow: false,
          },
        },
        { status: 'rejected', eventId: id2, reason: 'invalid_data', message: 'Datos inválidos' },
      ],
      receivedAt: '2026-10-14T10:00:00.000Z',
    });

    await processSyncQueue();

    expect(await repo.getSyncMeta('synced_until')).toBe(time2);
    expect(await repo.getPendingEventRejectReason(id2)).toBe('invalid_data');
  });

  it('CA7: advances syncedUntil through a rejected event in the middle when no later result arrives', async () => {
    const time1 = '2026-10-14T08:10:00.000Z';
    const time2 = '2026-10-14T08:20:00.000Z';
    const time3 = '2026-10-14T08:30:00.000Z';
    const id1 = '00000000-0000-4000-8000-000000000021';
    const id2 = '00000000-0000-4000-8000-000000000022';
    const id3 = '00000000-0000-4000-8000-000000000023';
    await addCheckpointEvent(id1, time1);
    await addCheckpointEvent(id2, time2);
    await addCheckpointEvent(id3, time3);
    sendBatchMock.mockResolvedValueOnce({
      results: [
        {
          status: 'accepted',
          eventId: id1,
          outcome: {
            result: 'recorded',
            recordId: id1,
            checkpointId: 'cp-1',
            countedFor: [],
            outOfWindow: false,
          },
        },
        { status: 'rejected', eventId: id2, reason: 'invalid_data', message: 'Datos inválidos' },
      ],
      receivedAt: '2026-10-14T10:00:00.000Z',
    });

    await processSyncQueue();

    expect(await repo.getSyncMeta('synced_until')).toBe(time2);
  });

  it('CA7: does not advance syncedUntil when the server does not respond', async () => {
    const previous = '2026-10-14T08:00:00.000Z';
    await repo.setSyncMeta('synced_until', previous);
    await addCheckpointEvent('00000000-0000-4000-8000-000000000031', '2026-10-14T08:10:00.000Z');
    sendBatchMock.mockRejectedValueOnce(new Error('Network error'));

    await processSyncQueue();

    expect(await repo.getSyncMeta('synced_until')).toBe(previous);
  });

  it('sends connection notice every 2 minutes only with shift in progress, online and foreground (CA5)', async () => {
    // With shift in progress, online and active: sends notice
    const sent = await sendConnectionNoticeIfNeeded();
    expect(sent).toBe(true);
    expect(sendNoticeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        shiftId: 'shift-100',
        sentAtDevice: '2026-10-14T10:00:00.000Z',
        pendingCount: 0,
        syncedUntil: null,
      }),
      'cred-token-abc',
    );

    // If app is in background: does not send
    appStateStatus = 'background';
    expect(await sendConnectionNoticeIfNeeded()).toBe(false);

    // If offline: does not send
    appStateStatus = 'active';
    onlineStatus = false;
    expect(await sendConnectionNoticeIfNeeded()).toBe(false);

    // If no shift in progress: does not send
    onlineStatus = true;
    await repo.clearShiftData();
    expect(await sendConnectionNoticeIfNeeded()).toBe(false);
  });

  it('silently ignores connection notice failure (CA5)', async () => {
    sendNoticeMock.mockRejectedValueOnce(new Error('Network error'));
    const result = await sendConnectionNoticeIfNeeded();
    expect(result).toBe(false); // returns false, does not throw
  });

  it('processes 500 events across 5 batches without degrading (Performance CA)', async () => {
    const startTime = Date.now();
    for (let i = 1; i <= 500; i++) {
      const pad = String(i).padStart(3, '0');
      const time = `2026-10-14T08:00:${String(i % 60).padStart(2, '0')}.000Z`;
      const id = `00000000-0000-4000-8000-${pad.padStart(12, '0')}`;
      await repo.addPendingEvent({
        id,
        type: 'checkpoint_record',
        payload: {
          recordId: id,
          shiftId: 'shift-100',
          method: 'qr',
          scannedValue: `QR-${i}`,
          occurredAtDevice: time,
          location: {
            status: 'ok',
            latitude: -34.6,
            longitude: -58.4,
            accuracyMeters: 5,
            simulation: 'not_simulated',
            takenAt: time,
          },
          phoneNfc: 'on',
        },
        occurredAtDevice: time,
        createdAt: time,
      });
    }

    const outcome = await processSyncQueue();
    const duration = Date.now() - startTime;

    expect(outcome.success).toBe(true);
    expect(outcome.batchesSent).toBe(5);
    expect(outcome.processed).toBe(500);
    expect(await repo.countPendingEvents()).toBe(0);
    expect(duration).toBeLessThan(30000); // Less than 30s as per CA
  });

  it('clears shift data and deletes shift credential when shift_close is confirmed and queue is empty', async () => {
    const closeId = '00000000-0000-4000-8000-000000000099';
    await repo.addPendingEvent({
      id: closeId,
      type: 'shift_close',
      payload: {
        shiftId: 'shift-100',
        eventId: closeId,
        occurredAtDevice: '2026-10-14T16:00:00.000Z',
        location: {
          status: 'ok',
          latitude: -34.6,
          longitude: -58.4,
          accuracyMeters: 5,
          simulation: 'not_simulated',
          takenAt: '2026-10-14T16:00:00.000Z',
        },
      },
      occurredAtDevice: '2026-10-14T16:00:00.000Z',
      createdAt: '2026-10-14T16:00:00.000Z',
    });

    sendBatchMock.mockResolvedValueOnce({
      results: [
        {
          status: 'accepted',
          eventId: closeId,
          outcome: {
            status: 'closed',
            closedAt: '2026-10-14T16:00:00.000Z',
            closedEarly: false,
          },
        },
      ],
      receivedAt: '2026-10-14T16:00:01.000Z',
    });

    await processSyncQueue();

    expect(deleteCredentialMock).toHaveBeenCalled();
    expect(await repo.getShiftData()).toBeNull();
  });
  it.each(['recorded', 'not_generated'] as const)(
    'reconciles server %s with local compliance',
    async (result) => {
      const id = '00000000-0000-4000-8000-000000000001';
      await addCheckpointEvent(id, '2026-10-14T08:30:00.000Z');
      await repo.saveCheckpointRecord({
        recordId: id,
        shiftId: 'shift-100',
        checkpointId: 'cp-1',
        checkpointName: 'Punto',
        occurredAtUtc: '2026-10-14T08:30:00.000Z',
        countedFor: [{ roundId: 'r', windowIndex: 0, late: false }],
        outOfWindow: false,
        createdAt: '2026-10-14T08:30:00.000Z',
      });
      sendBatchMock.mockResolvedValueOnce({
        receivedAt: '2026-10-14T10:00:00.000Z',
        results: [
          {
            status: 'accepted',
            eventId: id,
            outcome:
              result === 'recorded'
                ? {
                    result,
                    recordId: id,
                    checkpointId: 'cp-1',
                    countedFor: [{ roundId: 'r', windowIndex: 1, late: true }],
                    outOfWindow: false,
                  }
                : { result, recordId: id, cause: 'already_recorded', retryAfterUtc: null },
          },
        ],
      });
      await processSyncQueue();
      expect(db.records[0]).toMatchObject(
        result === 'recorded'
          ? { countedFor: [{ roundId: 'r', windowIndex: 1, late: true }], serverResult: 'recorded' }
          : { serverResult: 'rejected', serverReason: 'already_recorded' },
      );
    },
  );

  async function addCloseEvent(id: string) {
    await repo.addPendingEvent({
      id,
      type: 'shift_close',
      payload: {
        shiftId: 'shift-100',
        eventId: id,
        occurredAtDevice: '2026-10-14T16:00:00.000Z',
        location: {
          status: 'disabled',
          latitude: null,
          longitude: null,
          accuracyMeters: null,
          simulation: 'unavailable',
          takenAt: null,
        },
      },
      occurredAtDevice: '2026-10-14T16:00:00.000Z',
      createdAt: '2026-10-14T16:00:00.000Z',
    });
  }

  const invalidCredential = () =>
    new ApiError('Credencial de turno no válida o vencida', 401, {
      code: 'INVALID_SHIFT_CREDENTIAL',
      message: 'Credencial de turno no válida o vencida',
    });
  const photo = {
    photoId: '00000000-0000-4000-8000-0000000000f1',
    incidentId: '00000000-0000-4000-8000-0000000000e1',
    uri: 'file:///foto.jpg',
    attempts: 0,
    nextAttemptAt: null,
  };

  describe('rechazos definitivos', () => {
    it.each([
      ['401 de credencial', invalidCredential()],
      [
        '409 de turno distinto',
        new ApiError('No coincide', 409, { code: 'SHIFT_ID_MISMATCH', message: 'No coincide' }),
      ],
    ])('con %s libera el turno, guarda lo pendiente y no reintenta', async (_label, error) => {
      const id = '00000000-0000-4000-8000-000000000001';
      await addCheckpointEvent(id, '2026-10-14T08:30:00.000Z');
      db.photos = [photo];
      sendBatchMock.mockRejectedValue(error);

      const outcome = await processSyncQueue();

      expect(outcome.rejected).toBe(1);
      expect(timersScheduled).toHaveLength(0);
      expect(sendBatchMock).toHaveBeenCalledTimes(1);
      expect(await repo.countPendingEvents()).toBe(0);
      expect(db.rejected.has(id)).toBe(true);
      expect(db.photos).toHaveLength(0);
      expect(await repo.getShiftData()).toBeNull();
      expect(deleteCredentialMock).toHaveBeenCalled();
      const snapshot = await getSyncSnapshot();
      expect(snapshot.notice).toContain(error.message);
      expect(snapshot.serverUnreachable).toBe(false);
    });

    it.each([
      ['403 en HTML (portal cautivo)', new ApiError('La API respondió con el estado 403', 403)],
      ['404 en HTML (proxy)', new ApiError('La API respondió con el estado 404', 404)],
      ['401 sin el código de la API', new ApiError('No autorizado', 401, { message: 'x' })],
      ['410', new ApiError('Gone', 410)],
    ])('con %s no borra nada y reintenta', async (_label, error) => {
      await addCheckpointEvent('00000000-0000-4000-8000-000000000001', '2026-10-14T08:30:00.000Z');
      sendBatchMock.mockRejectedValueOnce(error);

      await processSyncQueue();

      expect(timersScheduled).toHaveLength(1);
      expect(await repo.countPendingEvents()).toBe(1);
      expect(await repo.getShiftData()).not.toBeNull();
      expect(deleteCredentialMock).not.toHaveBeenCalled();
    });

    it('si no puede leer la credencial (celular bloqueado) reintenta sin tocar el turno', async () => {
      await addCheckpointEvent('00000000-0000-4000-8000-000000000001', '2026-10-14T08:30:00.000Z');
      credentialReadError = new Error('Keystore bloqueado');

      await processSyncQueue();

      expect(sendBatchMock).not.toHaveBeenCalled();
      expect(timersScheduled).toHaveLength(1);
      expect(await repo.getShiftData()).not.toBeNull();
    });

    it('sin credencial no manda el lote con otro token y libera el turno', async () => {
      await addCheckpointEvent('00000000-0000-4000-8000-000000000001', '2026-10-14T08:30:00.000Z');
      credentialToken = null;

      await processSyncQueue();

      expect(sendBatchMock).not.toHaveBeenCalled();
      expect(await repo.getShiftData()).toBeNull();
      expect((await getSyncSnapshot()).notice).toContain('falta la credencial');
    });

    it('con 400 aísla el registro inválido y envía el resto', async () => {
      const good = '00000000-0000-4000-8000-000000000001';
      const bad = '00000000-0000-4000-8000-000000000002';
      await addCheckpointEvent(good, '2026-10-14T08:30:00.000Z');
      await addCheckpointEvent(bad, '2026-10-14T08:31:00.000Z');
      await repo.saveCheckpointRecord({
        recordId: bad,
        shiftId: 'shift-100',
        checkpointId: 'cp-1',
        checkpointName: 'Punto',
        occurredAtUtc: '2026-10-14T08:31:00.000Z',
        countedFor: [],
        outOfWindow: false,
        createdAt: '2026-10-14T08:31:00.000Z',
      });
      const accept = sendBatchMock.getMockImplementation()!;
      sendBatchMock.mockImplementation(async (request, token) => {
        const ids = request.events.map((e) => (e.payload as { recordId: string }).recordId);
        if (ids.includes(bad))
          throw new ApiError('Estructura no válida', 400, { message: 'Estructura no válida' });
        return accept(request, token);
      });

      const outcome = await processSyncQueue();

      expect(outcome.rejected).toBe(1);
      expect(db.sent.has(good)).toBe(true);
      expect(db.rejected.get(bad)).toBe('Estructura no válida');
      expect(db.records.find((r) => r.recordId === bad)?.serverResult).toBe('rejected');
      expect(timersScheduled).toHaveLength(0);
      expect(await repo.getShiftData()).not.toBeNull();
      expect((await getSyncSnapshot()).notice).toContain('Estructura no válida');
    });

    it('tras descartar un registro por 400 reinicia la espera creciente', async () => {
      const first = '00000000-0000-4000-8000-000000000001';
      await addCheckpointEvent(first, '2026-10-14T08:30:00.000Z');
      sendBatchMock.mockRejectedValueOnce(new TypeError('Network request failed'));
      await processSyncQueue();
      sendBatchMock.mockRejectedValueOnce(new TypeError('Network request failed'));
      await processSyncQueue();
      expect(timersScheduled.map((t) => t.ms)).toEqual([5000, 10000]);

      sendBatchMock.mockRejectedValueOnce(new ApiError('Inválido', 400, { message: 'Inválido' }));
      await processSyncQueue();
      await addCheckpointEvent('00000000-0000-4000-8000-000000000002', '2026-10-14T08:31:00.000Z');
      sendBatchMock.mockRejectedValueOnce(new TypeError('Network request failed'));
      await processSyncQueue();

      expect(timersScheduled.at(-1)!.ms).toBe(5000);
    });

    it('un payload JSON que es un arreglo no cuenta como respuesta de la API', async () => {
      await addCheckpointEvent('00000000-0000-4000-8000-000000000001', '2026-10-14T08:30:00.000Z');
      sendBatchMock.mockRejectedValueOnce(new ApiError('Raro', 400, []));
      await processSyncQueue();
      expect(await repo.countPendingEvents()).toBe(1);
      expect(timersScheduled).toHaveLength(1);
    });

    it('un registro que no pasa el esquema local se descarta en vez de trabar la cola', async () => {
      const id = '00000000-0000-4000-8000-000000000001';
      await addCheckpointEvent(id, '2026-10-14T08:30:00.000Z');
      sendBatchMock.mockImplementationOnce(async () => {
        throw new z.ZodError([]);
      });

      const outcome = await processSyncQueue();

      expect(outcome.rejected).toBe(1);
      expect(db.rejected.has(id)).toBe(true);
      expect(timersScheduled).toHaveLength(0);
      expect((await getSyncSnapshot()).serverUnreachable).toBe(false);
    });

    it('sigue reintentando con 402, 429 y 5xx', async () => {
      await addCheckpointEvent('00000000-0000-4000-8000-000000000001', '2026-10-14T08:30:00.000Z');
      for (const status of [402, 429, 503]) {
        sendBatchMock.mockRejectedValueOnce(new ApiError('Falla', status, { message: 'Falla' }));
        await processSyncQueue();
      }
      expect(timersScheduled).toHaveLength(3);
      expect(await repo.countPendingEvents()).toBe(1);
      expect(await repo.getShiftData()).not.toBeNull();
    });

    it('un error de red marca al servidor como inalcanzable hasta el próximo envío exitoso', async () => {
      await addCheckpointEvent('00000000-0000-4000-8000-000000000001', '2026-10-14T08:30:00.000Z');
      sendBatchMock.mockRejectedValueOnce(new TypeError('Network request failed'));

      await processSyncQueue();
      expect((await getSyncSnapshot()).serverUnreachable).toBe(true);

      const outcome = await processSyncQueue();
      expect(outcome).toMatchObject({ success: true, rejected: 0 });
      expect((await getSyncSnapshot()).serverUnreachable).toBe(false);
    });

    it('un cierre rechazado libera el turno, avisa y lo informa como rechazado', async () => {
      const closeId = '00000000-0000-4000-8000-000000000099';
      await addCloseEvent(closeId);
      sendBatchMock.mockResolvedValueOnce({
        results: [
          {
            status: 'rejected',
            eventId: closeId,
            reason: 'invalid_data',
            message: 'El turno no está en curso',
          },
        ],
        receivedAt: '2026-10-14T16:00:01.000Z',
      });

      const outcome = await processSyncQueue();

      expect(outcome.rejected).toBe(1);
      expect(await repo.getShiftData()).toBeNull();
      expect(deleteCredentialMock).toHaveBeenCalled();
      expect((await getSyncSnapshot()).notice).toContain('El turno no está en curso');
    });

    it('el aviso se descarta', async () => {
      sendBatchMock.mockRejectedValueOnce(invalidCredential());
      await addCheckpointEvent('00000000-0000-4000-8000-000000000001', '2026-10-14T08:30:00.000Z');
      await processSyncQueue();

      await dismissSyncNotice();

      expect((await getSyncSnapshot()).notice).toBeNull();
    });
  });

  describe('reconciliación con el servidor', () => {
    it.each(['closed', 'auto_closed', 'cancelled'])(
      'con la cola vacía libera el turno si el servidor lo tiene %s',
      async (status) => {
        fetchShiftStatusMock.mockResolvedValueOnce(status);

        await processSyncQueue();

        expect(fetchShiftStatusMock).toHaveBeenCalledWith('shift-100');
        expect(await repo.getShiftData()).toBeNull();
        expect(deleteCredentialMock).toHaveBeenCalled();
        expect((await getSyncSnapshot()).notice).not.toBeNull();
      },
    );

    it('mantiene el turno si sigue en curso', async () => {
      await processSyncQueue();
      expect(await repo.getShiftData()).not.toBeNull();
      expect((await getSyncSnapshot()).notice).toBeNull();
    });

    it.each([403, 404])(
      'con %i de la API lo libera: el turno ya no es del vigilador',
      async (status) => {
        fetchShiftStatusMock.mockRejectedValueOnce(new ApiError('No', status, { message: 'No' }));
        await processSyncQueue();
        expect(await repo.getShiftData()).toBeNull();
      },
    );

    it.each([
      ['red', new TypeError('Network request failed')],
      ['sesión vencida', new ApiError('No autorizado', 401, { message: 'No autorizado' })],
      ['suspensión', new ApiError('Cuenta suspendida', 402, { message: 'x' })],
      ['5xx', new ApiError('Falla', 500, { message: 'Falla' })],
      ['404 en HTML', new ApiError('La API respondió con el estado 404', 404)],
    ])('un error de %s no decide nada', async (_label, error) => {
      fetchShiftStatusMock.mockRejectedValueOnce(error);
      await processSyncQueue();
      expect(await repo.getShiftData()).not.toBeNull();
      expect(deleteCredentialMock).not.toHaveBeenCalled();
    });

    it('no consulta mientras queda algo por enviar', async () => {
      await addCheckpointEvent('00000000-0000-4000-8000-000000000001', '2026-10-14T08:30:00.000Z');
      sendBatchMock.mockRejectedValueOnce(new TypeError('Network request failed'));
      await processSyncQueue();
      expect(fetchShiftStatusMock).not.toHaveBeenCalled();
    });

    it('si entra un registro mientras consulta, no libera el turno', async () => {
      fetchShiftStatusMock.mockImplementationOnce(async () => {
        await addCheckpointEvent(
          '00000000-0000-4000-8000-000000000001',
          '2026-10-14T09:59:00.000Z',
        );
        return 'auto_closed';
      });

      await processSyncQueue();

      expect(await repo.getShiftData()).not.toBeNull();
      expect(db.rejected.size).toBe(0);
    });

    it('con fotos por subir espera, sin gastar la ventana de un minuto', async () => {
      db.photos = [photo];
      await processSyncQueue();
      expect(fetchShiftStatusMock).not.toHaveBeenCalled();

      db.photos = [];
      await processSyncQueue();
      expect(fetchShiftStatusMock).toHaveBeenCalledTimes(1);
    });

    it('consulta como mucho una vez por minuto', async () => {
      await processSyncQueue();
      await processSyncQueue();
      expect(fetchShiftStatusMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('caminos de borde del envío', () => {
    const acceptedFor = (id: string) => ({
      status: 'accepted' as const,
      eventId: id,
      outcome: {
        result: 'recorded' as const,
        recordId: id,
        checkpointId: 'cp-1',
        countedFor: [],
        outOfWindow: false,
      },
    });

    it('informa sin conexión y no envía si la red cae al revisar un lote', async () => {
      for (let index = 0; index < 101; index++)
        await addCheckpointEvent(
          `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
          '2026-10-14T08:10:00.000Z',
        );
      sendBatchMock.mockImplementationOnce(async (req: SyncBatchRequest) => {
        onlineStatus = false;
        return {
          results: req.events.map((e) => acceptedFor((e.payload as { recordId: string }).recordId)),
          receivedAt: '2026-10-14T10:00:00.000Z',
        };
      });

      const outcome = await processSyncQueue();

      expect(sendBatchMock).toHaveBeenCalledTimes(1);
      expect(outcome).toMatchObject({ batchesSent: 1, success: false });
      expect((await getSyncSnapshot()).isOffline).toBe(true);
    });

    it('guarda la hora del servidor que llega con el lote', async () => {
      await addCheckpointEvent('00000000-0000-4000-8000-000000000001', '2026-10-14T08:30:00.000Z');
      sendBatchMock.mockImplementationOnce(async (req: SyncBatchRequest) => ({
        serverTime: '2026-10-14T10:00:05.000Z',
        results: req.events.map((e) => acceptedFor((e.payload as { recordId: string }).recordId)),
        receivedAt: '2026-10-14T10:00:00.000Z',
      }));

      await processSyncQueue();

      expect(await repo.countPendingEvents()).toBe(0);
      const stored = await repo.getSyncMeta('time_reference');
      expect(stored ? (JSON.parse(stored) as unknown) : null).toMatchObject({
        bootId: 'test-boot',
        serverTime: '2026-10-14T10:00:05.000Z',
        offsetMs: expect.any(Number),
      });
    });

    it('trata un error de API sin estado HTTP como fallo de conexión y reintenta', async () => {
      await addCheckpointEvent('00000000-0000-4000-8000-000000000001', '2026-10-14T08:30:00.000Z');
      sendBatchMock.mockRejectedValueOnce(new ApiError('respuesta ilegible'));

      const outcome = await processSyncQueue();

      expect(outcome).toMatchObject({ success: false, rejected: 0 });
      expect((await getSyncSnapshot()).serverUnreachable).toBe(false);
      expect(timersScheduled).toHaveLength(1);
      expect(await repo.countPendingEvents()).toBe(1);
    });

    it('marca el servidor como caído ante un 5xx y reintenta sin tocar los eventos', async () => {
      await addCheckpointEvent('00000000-0000-4000-8000-000000000001', '2026-10-14T08:30:00.000Z');
      sendBatchMock.mockRejectedValueOnce(new ApiError('Falla', 503, { message: 'Falla' }));

      await processSyncQueue();

      expect((await getSyncSnapshot()).serverUnreachable).toBe(true);
      expect(timersScheduled).toHaveLength(1);
    });

    it('descarta el reintento pendiente cuando el servidor rechaza el turno', async () => {
      await addCheckpointEvent('00000000-0000-4000-8000-000000000001', '2026-10-14T08:30:00.000Z');
      sendBatchMock.mockRejectedValueOnce(new TypeError('Network request failed'));
      await processSyncQueue();
      expect(timersScheduled).toHaveLength(1);

      sendBatchMock.mockRejectedValueOnce(
        new ApiError('Credencial de turno no válida o vencida', 401, {
          code: 'INVALID_SHIFT_CREDENTIAL',
          message: 'Credencial de turno no válida o vencida',
        }),
      );
      await processSyncQueue();

      expect(await repo.getShiftData()).toBeNull();
      expect((await getSyncSnapshot()).notice).toContain('Credencial de turno');
    });

    it('avisa que el cierre fue rechazado cuando el servidor no acepta el evento de cierre', async () => {
      await repo.addPendingEvent({
        id: '00000000-0000-4000-8000-000000000998',
        type: 'shift_close',
        payload: { shiftId: 'shift-100' },
        occurredAtDevice: '2026-10-14T10:01:00Z',
        createdAt: '2026-10-14T10:01:00Z',
      });
      sendBatchMock.mockRejectedValueOnce(
        new ApiError('Cierre inválido', 422, { code: 'SHIFT_CLOSE_INVALID', message: 'x' }),
      );

      const outcome = await processSyncQueue();

      expect(outcome.rejected).toBe(1);
      expect(await repo.getShiftData()).toBeNull();
      expect(deleteCredentialMock).toHaveBeenCalled();
      expect((await getSyncSnapshot()).notice).toContain('rechazó el cierre del turno');
    });

    it('libera el turno cerrado cuando la cola quedó vacía', async () => {
      await repo.setSyncMeta('shift_closed_done', 'true');

      await processSyncQueue();

      expect(await repo.getShiftData()).toBeNull();
      expect(deleteCredentialMock).toHaveBeenCalled();
    });

    it('envía los incidentes junto con los registros del lote', async () => {
      await repo.addPendingEvent({
        id: '00000000-0000-4000-8000-000000000e01',
        type: 'incident',
        payload: { eventId: '00000000-0000-4000-8000-000000000e01', shiftId: 'shift-100' },
        occurredAtDevice: '2026-10-14T08:40:00.000Z',
        createdAt: '2026-10-14T08:40:00.000Z',
      } as never);

      await processSyncQueue();

      expect(sendBatchMock).toHaveBeenCalledWith(
        expect.objectContaining({
          events: [expect.objectContaining({ type: 'incident' })],
        }),
        'cred-token-abc',
      );
    });

    it('reintenta sin enviar si el reloj de un evento no se puede preparar', async () => {
      await repo.addPendingEvent({
        id: '00000000-0000-4000-8000-000000000001',
        type: 'checkpoint_record',
        payload: {
          recordId: '00000000-0000-4000-8000-000000000001',
          shiftId: 'shift-100',
          clock: { roto: true },
        },
        occurredAtDevice: '2026-10-14T08:30:00.000Z',
        createdAt: '2026-10-14T08:30:00.000Z',
      } as never);

      const outcome = await processSyncQueue();

      expect(outcome.success).toBe(false);
      expect(sendBatchMock).not.toHaveBeenCalled();
      expect(timersScheduled).toHaveLength(1);
    });

    it('usa el turno del primer evento cuando el celular no tiene el turno cargado', async () => {
      await repo.clearShiftData();
      await addCheckpointEvent('00000000-0000-4000-8000-000000000001', '2026-10-14T08:30:00.000Z');

      await processSyncQueue();

      expect(sendBatchMock).toHaveBeenCalledWith(
        expect.objectContaining({ shiftId: 'shift-100' }),
        'cred-token-abc',
      );
    });

    it('consulta el estado del turno y lo da por terminado si el servidor devuelve un estado desconocido', async () => {
      fetchShiftStatusMock.mockResolvedValueOnce('archivado');

      await processSyncQueue();

      expect(await repo.getShiftData()).toBeNull();
      expect((await getSyncSnapshot()).notice).toBe('El turno ya no está en curso en el servidor.');
    });
  });
});
