import type {
  CheckpointRecordRequest,
  CheckpointRecordResponse,
  PendingFieldEvent,
  ShiftOfflineData,
} from '@garita/shared';
import { readClock } from '@/lib/clock/clock';
import type { LocalCheckpointRecord } from '@/lib/db/database';
import { parseAndValidateQr } from './qr-parser';
import { sendableEvents } from '@/lib/cola/held-events';
import * as Network from 'expo-network';
import { checkFieldPermissions } from '@/features/permisos/permissions';
import type * as LocationModule from '@/lib/location';
import { getCurrentLocation, LocationError } from '@/lib/location';
import { nfcAvailability } from '@/lib/nfc';
import { processScan, resetScanActionsForTesting, setScanActionsForTesting } from './scan-action';
jest.mock('@/lib/clock/clock', () => ({
  readClock: jest.fn(async (_repository: unknown, deviceTime: string) => ({
    deviceTime,
    trustedAt: deviceTime,
    elapsedMs: 1000,
    bootId: 'test-boot',
    referenceOffsetMs: 0,
    timeStatus: 'verified',
  })),
}));

jest.mock('@/lib/nfc', () => ({
  nfcAvailability: jest.fn(async () => 'ready'),
}));

// Los defaults de ubicación, permisos y red solo se ejercitan en el bloque final del archivo.
jest.mock('@/features/permisos/permissions', () => ({
  checkFieldPermissions: jest.fn(async () => 'ok'),
}));
jest.mock('@/lib/location', () => ({
  ...jest.requireActual<typeof LocationModule>('@/lib/location'),
  getCurrentLocation: jest.fn(),
}));
jest.mock('expo-network', () => ({
  getNetworkStateAsync: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })),
}));

// Shift with rounds:
// 1. "Perimetral": 22:00 to 06:00, 2-hour windows (120 min), grace 15 min, points: ['cp-porton', 'cp-galpon']
// 2. "Interna": 22:00 to 06:00, 2-hour windows (120 min), grace 15 min, points: ['cp-galpon', 'cp-oficina']
const shiftData: ShiftOfflineData = {
  shift: {
    id: 'shift-deposito',
    siteId: 'site-deposito',
    siteName: 'Depósito Ruta 9',
    startsAt: '2026-10-14T22:00:00.000Z',
    endsAt: '2026-10-15T06:00:00.000Z',
    timezone: 'UTC',
    assignmentId: 'assign-1',
  },
  rounds: [
    {
      roundId: 'round-perimetral',
      roundVersionId: 'v-perimetral',
      name: 'Perimetral',
      frequencyMinutes: 120,
      windowStartLocal: '22:00',
      windowEndLocal: '06:00',
      graceMinutes: 15,
      checkpointIds: ['cp-porton', 'cp-galpon'],
    },
    {
      roundId: 'round-interna',
      roundVersionId: 'v-interna',
      name: 'Interna',
      frequencyMinutes: 120,
      windowStartLocal: '22:00',
      windowEndLocal: '06:00',
      graceMinutes: 15,
      checkpointIds: ['cp-galpon', 'cp-oficina'],
    },
  ],
  windows: [
    // Window 0: 22:00–24:00 (00:00), grace until 00:15
    {
      roundId: 'round-perimetral',
      index: 0,
      startUtc: '2026-10-14T22:00:00.000Z',
      endUtc: '2026-10-15T00:00:00.000Z',
      label: '22:00–00:00',
    },
    // Window 1: 00:00–02:00, grace until 02:15
    {
      roundId: 'round-perimetral',
      index: 1,
      startUtc: '2026-10-15T00:00:00.000Z',
      endUtc: '2026-10-15T02:00:00.000Z',
      label: '00:00–02:00',
    },
    // Interna Window 0: 22:00–24:00
    {
      roundId: 'round-interna',
      index: 0,
      startUtc: '2026-10-14T22:00:00.000Z',
      endUtc: '2026-10-15T00:00:00.000Z',
      label: '22:00–00:00',
    },
  ],
  checkpoints: [
    {
      id: 'cp-porton',
      name: 'Portón trasero',
      qrVersion: 1,
      nfcUid: null,
      isIndoor: false,
    },
    {
      id: 'cp-galpon',
      name: 'Galpón 1',
      qrVersion: 1,
      nfcUid: null,
      isIndoor: true,
    },
    {
      id: 'cp-oficina',
      name: 'Oficina guardia',
      qrVersion: 1,
      nfcUid: null,
      isIndoor: true,
    },
  ],
  serverTime: { serverNowUtc: '2026-10-14T22:00:00.000Z' },
};

function createMockRepository() {
  const pendingEvents: PendingFieldEvent[] = [];
  const checkpointRecords: LocalCheckpointRecord[] = [];
  const sentEvents = new Set<string>();
  const meta = new Map<string, string>();

  return {
    meta,
    getSyncMeta: jest.fn((key: string) => Promise.resolve(meta.get(key) ?? null)),
    setSyncMeta: jest.fn((key: string, value: string) => {
      meta.set(key, value);
      return Promise.resolve();
    }),
    pendingEvents,
    checkpointRecords,
    sentEvents,
    saveShiftData: jest.fn(async () => shiftData),
    getShiftData: jest.fn(async () => shiftData),
    clearShiftData: jest.fn(async () => undefined),
    addPendingEvent: jest.fn(async (event: PendingFieldEvent) => {
      pendingEvents.push(event);
    }),
    updatePendingEventPayload: jest.fn(async (id: string, payload: unknown) => {
      const found = pendingEvents.find((event) => event.id === id);
      if (found) found.payload = payload;
    }),
    listPendingEvents: jest.fn(async () => pendingEvents.filter((e) => !sentEvents.has(e.id))),
    markPendingEventSent: jest.fn(async (id: string) => {
      sentEvents.add(id);
    }),
    saveCheckpointRecord: jest.fn(async (record: LocalCheckpointRecord) => {
      const idx = checkpointRecords.findIndex((r) => r.recordId === record.recordId);
      if (idx >= 0) checkpointRecords[idx] = record;
      else checkpointRecords.push(record);
      return record;
    }),
    listCheckpointRecords: jest.fn(async (shiftId?: string) =>
      shiftId ? checkpointRecords.filter((r) => r.shiftId === shiftId) : [...checkpointRecords],
    ),
    updateCheckpointRecordServerResult: jest.fn(
      async (recordId: string, result: 'recorded' | 'rejected', reason?: string | null) => {
        const found = checkpointRecords.find((r) => r.recordId === recordId);
        if (found) {
          found.serverResult = result;
          found.serverReason = reason ?? null;
        }
      },
    ),
  };
}

describe('scan-action: processScan', () => {
  let mockRepo: ReturnType<typeof createMockRepository>;
  let sendMock: jest.Mock<Promise<CheckpointRecordResponse>, [CheckpointRecordRequest]>;
  let feedbackMock: jest.Mock<Promise<void>, []>;

  beforeEach(() => {
    mockRepo = createMockRepository();
    sendMock = jest.fn((req) => {
      const parsed =
        req.method === 'qr' ? parseAndValidateQr(req.scannedValue, shiftData.checkpoints) : null;
      if (parsed && !parsed.valid)
        return Promise.resolve({
          result: 'rejected' as const,
          recordId: req.recordId,
          reason: parsed.reason,
        });
      const local = mockRepo.checkpointRecords.find((record) => record.recordId === req.recordId);
      return Promise.resolve({
        result: 'recorded' as const,
        recordId: req.recordId,
        checkpointId: local?.checkpointId ?? 'cp-porton',
        countedFor: local?.countedFor ?? [
          { roundId: 'round-perimetral', windowIndex: 0, late: false },
        ],
        outOfWindow: local?.outOfWindow ?? false,
      });
    });
    feedbackMock = jest.fn(async () => undefined);

    setScanActionsForTesting({
      now: () => new Date('2026-10-14T22:30:00.000Z'),
      online: async () => true,
      permissions: async () => 'ok',
      location: async () => ({
        status: 'ok',
        latitude: -34.6,
        longitude: -58.4,
        accuracyMeters: 10,
        simulation: 'not_simulated',
        takenAt: '2026-10-14T22:30:00.000Z',
      }),
      nfc: async () => 'on',
      uuid: () => '0199c2c6-958d-7a4a-9f4f-f2ca1b852040',
      send: sendMock,
      repository: async () => mockRepo as never,
      feedback: feedbackMock,
      triggerSync: jest.fn(),
    });
  });

  afterEach(() => {
    resetScanActionsForTesting();
  });

  it('HU-12: normaliza el UID y reutiliza imputación, cola y feedback para NFC', async () => {
    const data = {
      ...shiftData,
      checkpoints: shiftData.checkpoints.map((p) => ({
        ...p,
        nfcUid: p.id === 'cp-galpon' ? '04AABBCC' : null,
      })),
    };
    const result = await processScan('04:aa:bb:cc', data, 'nfc');
    expect(result).toMatchObject({ status: 'counted', checkpointId: 'cp-galpon' });
    expect(mockRepo.pendingEvents[0]?.payload).toMatchObject({
      method: 'nfc',
      scannedValue: '04AABBCC',
      phoneNfc: 'on',
    });
    expect(mockRepo.checkpointRecords[0]?.countedFor).toHaveLength(2);
    expect(feedbackMock).toHaveBeenCalledTimes(1);
  });

  it('HU-12: conserva una etiqueta desconocida o reemplazada como intento pendiente sin registro', async () => {
    setScanActionsForTesting({ online: async () => false });
    expect(await processScan('04AABBCC', shiftData, 'nfc')).toMatchObject({
      status: 'invalid_attempt',
      reason: 'tag_not_associated',
    });
    expect(mockRepo.checkpointRecords).toHaveLength(0);
    expect(mockRepo.pendingEvents[0]?.payload).toMatchObject({
      method: 'nfc',
      scannedValue: '04AABBCC',
    });
    expect(feedbackMock).not.toHaveBeenCalled();
  });

  it('HU-12: confirma después de guardar y antes de una respuesta HTTP lenta, aun sin ubicación', async () => {
    const data = {
      ...shiftData,
      checkpoints: shiftData.checkpoints.map((p) => ({
        ...p,
        nfcUid: p.id === 'cp-porton' ? '04AABBCC' : null,
      })),
    };
    let resolveSend!: (response: CheckpointRecordResponse) => void;
    const slowResponse = new Promise<CheckpointRecordResponse>((resolve) => {
      resolveSend = resolve;
    });
    const location = jest.fn(async () => ({
      status: 'unverifiable' as const,
      latitude: null,
      longitude: null,
      accuracyMeters: null,
      simulation: 'unavailable' as const,
      takenAt: null,
    }));
    setScanActionsForTesting({ location, send: async () => slowResponse });
    let saved = false;
    const operation = processScan('04AABBCC', data, 'nfc', (result) => {
      saved = true;
      expect(result.status).toBe('counted');
      expect(mockRepo.pendingEvents).toHaveLength(1);
      expect(mockRepo.checkpointRecords).toHaveLength(1);
      expect(feedbackMock).toHaveBeenCalledTimes(1);
    });
    for (let index = 0; index < 30 && !saved; index++) await Promise.resolve();
    expect(saved).toBe(true);
    expect(mockRepo.pendingEvents[0]?.payload).toMatchObject({
      location: { status: 'unverifiable' },
    });
    resolveSend({
      result: 'recorded',
      recordId: '0199c2c6-958d-7a4a-9f4f-f2ca1b852040',
      checkpointId: 'cp-porton',
      countedFor: [],
      outOfWindow: false,
    });
    await operation;
  });

  it('confirma antes de tener la ubicación, no la envía sin ella y respeta el orden', async () => {
    const data = {
      ...shiftData,
      checkpoints: shiftData.checkpoints.map((p) => ({
        ...p,
        nfcUid: { 'cp-porton': '04AABB01', 'cp-galpon': '04AABB02' }[p.id] ?? null,
      })),
    };
    const at = (latitude: number) => ({
      status: 'ok' as const,
      latitude,
      longitude: -64,
      accuracyMeters: 12,
      simulation: 'not_simulated' as const,
      takenAt: '2026-10-14T22:30:00.000Z',
    });
    let resolveFirst!: (value: ReturnType<typeof at>) => void;
    const ids = ['0199c2c6-958d-7a4a-9f4f-f2ca1b852041', '0199c2c6-958d-7a4a-9f4f-f2ca1b852042'];
    setScanActionsForTesting({
      uuid: jest.fn().mockReturnValueOnce(ids[0]).mockReturnValueOnce(ids[1]),
      location: jest
        .fn()
        .mockImplementationOnce(() => new Promise((resolve) => (resolveFirst = resolve)))
        .mockResolvedValueOnce(at(-31.2)),
    });
    const savedFirst = jest.fn();
    const savedSecond = jest.fn();
    const first = processScan('04AABB01', data, 'nfc', savedFirst);
    for (let index = 0; index < 30; index++) await Promise.resolve();
    const second = processScan('04AABB02', data, 'nfc', savedSecond);
    for (let index = 0; index < 30; index++) await Promise.resolve();

    // Las dos ya están guardadas y confirmadas; ninguna puede salir sin la ubicación de la primera.
    expect(savedFirst).toHaveBeenCalledTimes(1);
    expect(savedSecond).toHaveBeenCalledTimes(1);
    expect(mockRepo.pendingEvents).toHaveLength(2);
    expect(sendableEvents(mockRepo.pendingEvents)).toEqual([]);
    expect(sendMock).not.toHaveBeenCalled();

    resolveFirst(at(-31.1));
    await Promise.all([first, second]);
    expect(
      sendMock.mock.calls.map(([request]) => [request.recordId, request.location.latitude]),
    ).toEqual([
      [ids[0], -31.1],
      [ids[1], -31.2],
    ]);
    expect(sendableEvents(mockRepo.pendingEvents)).toHaveLength(2);
  });

  it('si una lectura falla, la siguiente va por la cola y no la adelanta', async () => {
    const ids = ['0199c2c6-958d-7a4a-9f4f-f2ca1b852041', '0199c2c6-958d-7a4a-9f4f-f2ca1b852042'];
    // Al avisarle a la cola, las lecturas ya están liberadas.
    const triggerSync = jest.fn(() => {
      expect(sendableEvents(mockRepo.pendingEvents)).toEqual(mockRepo.pendingEvents);
    });
    setScanActionsForTesting({
      uuid: jest.fn().mockReturnValueOnce(ids[0]).mockReturnValueOnce(ids[1]),
      triggerSync,
    });
    sendMock.mockRejectedValueOnce(new Error('corte'));
    await processScan('GQR1.cp-porton.1.sig', shiftData);
    await processScan('GQR1.cp-galpon.1.sig', shiftData);
    expect(sendMock.mock.calls.map(([request]) => request.recordId)).toEqual([ids[0]]);
    expect(triggerSync).toHaveBeenCalledTimes(2);
    expect(sendableEvents(mockRepo.pendingEvents)).toHaveLength(2);
  });

  it('la cola no puede mandar la lectura ni lo posterior mientras se está enviando', async () => {
    let resolveSend!: (response: CheckpointRecordResponse) => void;
    const sending = new Promise<void>((started) => {
      setScanActionsForTesting({
        send: () => {
          started();
          return new Promise((resolve) => (resolveSend = resolve));
        },
      });
    });
    const scan = processScan('GQR1.cp-porton.1.sig', shiftData);
    await sending;
    expect(sendableEvents(mockRepo.pendingEvents)).toEqual([]);
    resolveSend({
      result: 'recorded',
      recordId: '0199c2c6-958d-7a4a-9f4f-f2ca1b852040',
      checkpointId: 'cp-porton',
      countedFor: [],
      outOfWindow: false,
    });
    await scan;
    expect(mockRepo.sentEvents.size).toBe(1);
    expect(sendableEvents(mockRepo.pendingEvents)).toHaveLength(1);
  });

  it('si no se puede completar la ubicación, envía lo mismo que quedó guardado', async () => {
    mockRepo.updatePendingEventPayload.mockRejectedValueOnce(new Error('disco lleno'));
    await processScan('GQR1.cp-porton.1.validSignature123456789012345678901234567890', shiftData);
    expect(sendMock.mock.calls[0]?.[0]).toEqual(mockRepo.pendingEvents[0]?.payload);
    expect(sendMock.mock.calls[0]?.[0].location.status).toBe('unverifiable');
  });

  it('HU-12: informa reemplazo que confirma la API y no crea un registro local', async () => {
    sendMock.mockImplementation(async (request) => ({
      result: 'rejected',
      recordId: request.recordId,
      reason: 'tag_replaced',
    }));
    expect(await processScan('04AABBCC', shiftData, 'nfc')).toMatchObject({
      status: 'invalid_attempt',
      reason: 'tag_replaced',
      message: 'Etiqueta reemplazada. Intento guardado.',
    });
    expect(mockRepo.checkpointRecords).toHaveLength(0);
    expect(mockRepo.sentEvents.size).toBe(1);
  });

  it('HU-12: invalida una etiqueta reemplazada después de descargar el turno', async () => {
    const data = {
      ...shiftData,
      checkpoints: shiftData.checkpoints.map((p) => ({
        ...p,
        nfcUid: p.id === 'cp-porton' ? '04AABBCC' : null,
      })),
    };
    sendMock.mockImplementation(async (request) => ({
      result: 'rejected',
      recordId: request.recordId,
      reason: 'tag_replaced',
    }));
    expect(await processScan('04AABBCC', data, 'nfc')).toMatchObject({
      status: 'invalid_attempt',
      reason: 'tag_replaced',
    });
    expect(mockRepo.checkpointRecords[0]).toMatchObject({
      serverResult: 'rejected',
      serverReason: 'tag_replaced',
    });
  });

  // CA1, BDD 1
  it('CA1 & BDD 1: valid QR scan confirms immediately with vibration/sound and "{Punto} registrado"', async () => {
    const result = await processScan(
      'GQR1.cp-porton.1.validSignature123456789012345678901234567890',
      shiftData,
    );

    expect(result).toEqual({
      status: 'counted',
      message: 'Portón trasero registrado',
      checkpointId: 'cp-porton',
      checkpointName: 'Portón trasero',
      recordId: '0199c2c6-958d-7a4a-9f4f-f2ca1b852040',
      countedFor: [{ roundId: 'round-perimetral', windowIndex: 0, late: false }],
    });
    expect(feedbackMock).toHaveBeenCalledTimes(1);

    // Verified saved as pending event
    expect(mockRepo.addPendingEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        id: '0199c2c6-958d-7a4a-9f4f-f2ca1b852040',
        type: 'checkpoint_record',
        payload: expect.objectContaining({
          method: 'qr',
          shiftId: 'shift-deposito',
        }),
      }),
    );
    expect(mockRepo.pendingEvents[0]?.payload).toMatchObject({ location: { status: 'ok' } });

    // Verified saved in local checkpoint records
    expect(mockRepo.saveCheckpointRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        recordId: '0199c2c6-958d-7a4a-9f4f-f2ca1b852040',
        checkpointName: 'Portón trasero',
        outOfWindow: false,
      }),
    );

    // Verified sent and marked
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(mockRepo.markPendingEventSent).toHaveBeenCalledWith(
      '0199c2c6-958d-7a4a-9f4f-f2ca1b852040',
    );
    expect(mockRepo.checkpointRecords[0]?.serverResult).toBe('recorded');
  });

  // CA2, BDD 2
  it('CA2 & BDD 2: QR of another site is saved as checkpoint_record and informs user', async () => {
    const result = await processScan('GQR1.cp-planta-norte.1.sig123', shiftData);

    expect(result).toEqual({
      status: 'invalid_attempt',
      reason: 'other_site',
      message: 'Este punto no pertenece a tu turno',
      recordId: '0199c2c6-958d-7a4a-9f4f-f2ca1b852040',
    });
    expect(feedbackMock).not.toHaveBeenCalled();
    expect(mockRepo.saveCheckpointRecord).not.toHaveBeenCalled();
    expect(mockRepo.addPendingEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'checkpoint_record',
        payload: expect.objectContaining({
          scannedValue: 'GQR1.cp-planta-norte.1.sig123',
        }),
      }),
    );
  });

  it('CA2: malformed QR saves checkpoint_record and informs user', async () => {
    const result = await processScan('CORRUPTED_CODE', shiftData);

    expect(result).toEqual({
      status: 'invalid_attempt',
      reason: 'malformed',
      message: 'Código QR no válido',
      recordId: '0199c2c6-958d-7a4a-9f4f-f2ca1b852040',
    });
    expect(mockRepo.addPendingEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'checkpoint_record',
        payload: expect.objectContaining({ scannedValue: 'CORRUPTED_CODE' }),
      }),
    );
  });

  it('CA2: outdated QR version saves checkpoint_record and informs user', async () => {
    // cp-porton has qrVersion 1, scanned version 2
    const result = await processScan('GQR1.cp-porton.2.sig123', shiftData);

    expect(result).toEqual({
      status: 'invalid_attempt',
      reason: 'outdated_version',
      message: 'Código QR desactualizado',
      recordId: '0199c2c6-958d-7a4a-9f4f-f2ca1b852040',
    });
    expect(mockRepo.addPendingEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'checkpoint_record',
      }),
    );
  });

  // CA3, BDD 3
  it('CA3 & BDD 3: no location in 5 seconds results in unverifiable location', async () => {
    setScanActionsForTesting({
      location: async () => ({
        status: 'unverifiable',
        latitude: null,
        longitude: null,
        accuracyMeters: null,
        simulation: 'unavailable',
        takenAt: null,
      }),
    });

    const result = await processScan(
      'GQR1.cp-porton.1.sig1234567890123456789012345678901234567890',
      shiftData,
    );
    expect(result.status).toBe('counted');
    expect(mockRepo.addPendingEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          location: expect.objectContaining({ status: 'unverifiable' }),
        }),
      }),
    );
  });

  it('CA3: location disabled / permissions missing results in disabled location', async () => {
    setScanActionsForTesting({
      location: async () => ({
        status: 'disabled',
        latitude: null,
        longitude: null,
        accuracyMeters: null,
        simulation: 'unavailable',
        takenAt: null,
      }),
    });

    const result = await processScan(
      'GQR1.cp-porton.1.sig1234567890123456789012345678901234567890',
      shiftData,
    );
    expect(result.status).toBe('counted');
    expect(mockRepo.pendingEvents[0]?.payload).toMatchObject({ location: { status: 'disabled' } });
  });

  // CA4, BDD 4
  it('CA4 & BDD 4: point already recorded in current window does not generate another record', async () => {
    // Previous record exists for cp-porton in window 0
    mockRepo.checkpointRecords.push({
      recordId: 'rec-prev-1',
      shiftId: 'shift-deposito',
      checkpointId: 'cp-porton',
      checkpointName: 'Portón trasero',
      occurredAtUtc: '2026-10-14T22:15:00.000Z',
      countedFor: [{ roundId: 'round-perimetral', windowIndex: 0, late: false }],
      outOfWindow: false,
      serverResult: 'recorded',
      serverReason: null,
      createdAt: '2026-10-14T22:15:01.000Z',
    });

    // Pedro scans again at 23:30 (inside window 0, but half duration is 60 min so minimum time passed, yet window already has cp-porton)
    setScanActionsForTesting({ now: () => new Date('2026-10-14T23:30:00.000Z') });

    const result = await processScan(
      'GQR1.cp-porton.1.sig1234567890123456789012345678901234567890',
      shiftData,
    );

    expect(result).toEqual({
      status: 'already_recorded',
      message: 'Este punto ya está registrado en esta vuelta',
      checkpointId: 'cp-porton',
      checkpointName: 'Portón trasero',
    });
    // No record generated
    expect(mockRepo.addPendingEvent).not.toHaveBeenCalled();
    expect(mockRepo.saveCheckpointRecord).not.toHaveBeenCalled();
  });

  // CA5
  it('CA5: scan outside of any window and grace is saved as out_of_window', async () => {
    // Scan at 04:00 (outside window 0 and 1)
    setScanActionsForTesting({ now: () => new Date('2026-10-15T04:00:00.000Z') });

    const result = await processScan(
      'GQR1.cp-porton.1.sig1234567890123456789012345678901234567890',
      shiftData,
    );

    expect(result).toEqual({
      status: 'out_of_window',
      message: 'Portón trasero registrado fuera de ventana',
      checkpointId: 'cp-porton',
      checkpointName: 'Portón trasero',
      recordId: '0199c2c6-958d-7a4a-9f4f-f2ca1b852040',
    });
    expect(mockRepo.saveCheckpointRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        outOfWindow: true,
        countedFor: [],
      }),
    );
  });

  // CA6, BDD 5
  it('CA6 & BDD 5: scan during grace counts for previous window with late: true', async () => {
    // Window 0 is 22:00–00:00 with 15 min grace (until 00:15). Window 1 is 00:00–02:00.
    // Portón is scanned at 00:10 (inside grace of window 0). Since window 0 lacks Portón, it counts for window 0!
    setScanActionsForTesting({ now: () => new Date('2026-10-15T00:10:00.000Z') });

    const result = await processScan(
      'GQR1.cp-porton.1.sig1234567890123456789012345678901234567890',
      shiftData,
    );

    expect(result).toEqual({
      status: 'counted',
      message: 'Portón trasero registrado',
      checkpointId: 'cp-porton',
      checkpointName: 'Portón trasero',
      recordId: '0199c2c6-958d-7a4a-9f4f-f2ca1b852040',
      countedFor: [{ roundId: 'round-perimetral', windowIndex: 0, late: true }],
    });
  });

  // CA7, BDD 6
  it('CA7 & BDD 6: scan before minimum time is rejected with exact formatted message', async () => {
    // Portón was recorded at 00:10 for window 0
    mockRepo.checkpointRecords.push({
      recordId: 'rec-grace',
      shiftId: 'shift-deposito',
      checkpointId: 'cp-porton',
      checkpointName: 'Portón trasero',
      occurredAtUtc: '2026-10-15T00:10:00.000Z',
      countedFor: [{ roundId: 'round-perimetral', windowIndex: 0, late: true }],
      outOfWindow: false,
      serverResult: 'recorded',
      serverReason: null,
      createdAt: '2026-10-15T00:10:01.000Z',
    });

    // Pedro scans again at 00:11 (candidate is Window 1: 00:00–02:00, duration 2h, half is 1h, so retryAfter is 01:10)
    setScanActionsForTesting({ now: () => new Date('2026-10-15T00:11:00.000Z') });

    const result = await processScan(
      'GQR1.cp-porton.1.sig1234567890123456789012345678901234567890',
      shiftData,
    );

    expect(result).toEqual({
      status: 'too_soon',
      message: 'Ya registraste Portón trasero a las 0:10. Podés volver a registrarlo desde la 1:10',
      checkpointId: 'cp-porton',
      checkpointName: 'Portón trasero',
      retryAfterUtc: '2026-10-15T01:10:00.000Z',
    });
    expect(mockRepo.addPendingEvent).not.toHaveBeenCalled();
    expect(mockRepo.saveCheckpointRecord).not.toHaveBeenCalled();
  });

  // CA9, BDD 7
  it('CA9 & BDD 7: shared checkpoint between two rounds counts for both rounds', async () => {
    // Galpón 1 is shared between Perimetral and Interna
    setScanActionsForTesting({ now: () => new Date('2026-10-14T22:30:00.000Z') });

    const result = await processScan(
      'GQR1.cp-galpon.1.sig1234567890123456789012345678901234567890',
      shiftData,
    );

    expect(result).toEqual({
      status: 'counted',
      message: 'Galpón 1 registrado',
      checkpointId: 'cp-galpon',
      checkpointName: 'Galpón 1',
      recordId: '0199c2c6-958d-7a4a-9f4f-f2ca1b852040',
      countedFor: [
        { roundId: 'round-perimetral', windowIndex: 0, late: false },
        { roundId: 'round-interna', windowIndex: 0, late: false },
      ],
    });
  });

  // Offline behavior
  it('stores event locally without calling API when offline', async () => {
    setScanActionsForTesting({ online: async () => false });

    const result = await processScan(
      'GQR1.cp-porton.1.sig1234567890123456789012345678901234567890',
      shiftData,
    );

    expect(result.status).toBe('counted');
    expect(mockRepo.addPendingEvent).toHaveBeenCalled();
    expect(mockRepo.saveCheckpointRecord).toHaveBeenCalled();
    expect(sendMock).not.toHaveBeenCalled();
    expect(mockRepo.sentEvents.has('0199c2c6-958d-7a4a-9f4f-f2ca1b852040')).toBe(false);
  });

  // Server rejected response
  it('updates local record when server returns rejected', async () => {
    sendMock.mockResolvedValueOnce({
      result: 'rejected',
      recordId: '0199c2c6-958d-7a4a-9f4f-f2ca1b852040',
      reason: 'signature',
    });

    const result = await processScan(
      'GQR1.cp-porton.1.sig1234567890123456789012345678901234567890',
      shiftData,
    );

    expect(result.status).toBe('invalid_attempt');
    expect(mockRepo.updateCheckpointRecordServerResult).toHaveBeenCalledWith(
      '0199c2c6-958d-7a4a-9f4f-f2ca1b852040',
      'rejected',
      'signature',
    );
  });
  it('uses a server QR rejection instead of displaying a counted success', async () => {
    sendMock.mockImplementation((req) =>
      Promise.resolve({ result: 'rejected', recordId: req.recordId, reason: 'outdated_version' }),
    );
    expect(await processScan('GQR1.cp-porton.1.sig', shiftData)).toMatchObject({
      status: 'invalid_attempt',
      reason: 'outdated_version',
    });
    expect(mockRepo.checkpointRecords[0]?.serverResult).toBe('rejected');
  });
  it('removes a not_generated response from local compliance and returns its cause', async () => {
    sendMock.mockImplementation((req) =>
      Promise.resolve({
        result: 'not_generated',
        recordId: req.recordId,
        cause: 'already_recorded',
        retryAfterUtc: null,
      }),
    );
    expect(await processScan('GQR1.cp-porton.1.sig', shiftData)).toMatchObject({
      status: 'already_recorded',
    });
    expect(mockRepo.checkpointRecords[0]).toMatchObject({
      serverResult: 'rejected',
      serverReason: 'already_recorded',
    });
  });
  it('reconciles imputation and advances sync metadata after direct delivery', async () => {
    sendMock.mockImplementation((req) =>
      Promise.resolve({
        result: 'recorded',
        recordId: req.recordId,
        checkpointId: 'cp-porton',
        countedFor: [],
        outOfWindow: true,
      }),
    );
    expect(await processScan('GQR1.cp-porton.1.sig', shiftData)).toMatchObject({
      status: 'out_of_window',
    });
    expect(mockRepo.checkpointRecords[0]).toMatchObject({
      countedFor: [],
      outOfWindow: true,
      serverResult: 'recorded',
    });
    expect(mockRepo.meta.get('synced_until')).toBe('2026-10-14T22:30:00.000Z');
    expect(mockRepo.meta.get('last_sync_at')).toBe('2026-10-14T22:30:00.000Z');
  });
  it('accepts an NFC association newer than downloaded data', async () => {
    expect(await processScan('04AABBCC', shiftData, 'nfc')).toMatchObject({
      status: 'counted',
      checkpointId: 'cp-porton',
    });
    expect(mockRepo.checkpointRecords[0]?.serverResult).toBe('recorded');
  });
  it('schedules the queue when direct delivery fails', async () => {
    const triggerSync = jest.fn();
    setScanActionsForTesting({ triggerSync });
    sendMock.mockRejectedValue(new Error('offline'));
    await processScan('GQR1.cp-porton.1.sig', shiftData);
    expect(triggerSync).toHaveBeenCalled();
    expect(mockRepo.sentEvents.size).toBe(0);
  });

  it('schedules sync when the clock is pending without attempting a direct send', async () => {
    const triggerSync = jest.fn();
    setScanActionsForTesting({ triggerSync });
    jest.mocked(readClock).mockResolvedValueOnce({
      deviceTime: '2026-10-14T22:30:00.000Z',
      trustedAt: null,
      elapsedMs: 1000,
      bootId: 'test-boot',
      referenceOffsetMs: null,
      timeStatus: 'pending',
    });
    await processScan('GQR1.cp-porton.1.sig', shiftData);
    expect(sendMock).not.toHaveBeenCalled();
    expect(triggerSync).toHaveBeenCalled();
    expect(mockRepo.pendingEvents).toHaveLength(1);
  });
  it('does not certify past an older event still pending after direct delivery', async () => {
    const triggerSync = jest.fn();
    setScanActionsForTesting({ triggerSync });
    mockRepo.pendingEvents.push({
      id: '00000000-0000-4000-8000-000000000001',
      type: 'checkpoint_record',
      payload: {},
      occurredAtDevice: '2026-10-14T22:20:00.000Z',
      createdAt: '2026-10-14T22:20:00.000Z',
    });
    await processScan('GQR1.cp-porton.1.sig', shiftData);
    expect(mockRepo.meta.get('synced_until')).toBeUndefined();
    expect(triggerSync).toHaveBeenCalled();
  });
  it('compares pending events by trusted time like computeSyncedUntil', async () => {
    mockRepo.pendingEvents.push({
      id: '00000000-0000-4000-8000-000000000002',
      type: 'checkpoint_record',
      // Reloj del celular adelantado: la hora del dispositivo es posterior, la confiable anterior.
      payload: { clock: { trustedAt: '2026-10-14T22:20:00.000Z' } },
      occurredAtDevice: '2026-10-14T22:40:00.000Z',
      createdAt: '2026-10-14T22:40:00.000Z',
    });
    await processScan('GQR1.cp-porton.1.sig', shiftData);
    expect(mockRepo.meta.get('synced_until')).toBeUndefined();
  });
});

describe('scan-action: dependencias por defecto y ramas de respuesta', () => {
  const validQr = 'GQR1.cp-porton.1.sig1234567890123456789012345678901234567890';
  const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  let mockRepo: ReturnType<typeof createMockRepository>;
  let send: jest.Mock<Promise<CheckpointRecordResponse>, [CheckpointRecordRequest]>;

  function recorded(
    request: CheckpointRecordRequest,
    checkpointId = 'cp-porton',
  ): CheckpointRecordResponse {
    return {
      result: 'recorded',
      recordId: request.recordId,
      checkpointId,
      countedFor: [],
      outOfWindow: false,
    };
  }

  function payloadLocation() {
    return (mockRepo.pendingEvents.at(-1)?.payload as CheckpointRecordRequest | undefined)
      ?.location;
  }

  beforeEach(() => {
    mockRepo = createMockRepository();
    send = jest.fn(async (request: CheckpointRecordRequest) => recorded(request));
    jest.mocked(getCurrentLocation).mockReset();
    jest.mocked(checkFieldPermissions).mockReset().mockResolvedValue('ok');
    jest
      .mocked(Network.getNetworkStateAsync)
      .mockReset()
      .mockResolvedValue({ isConnected: true, isInternetReachable: true } as never);
    jest.mocked(nfcAvailability).mockReset().mockResolvedValue('ready');
    resetScanActionsForTesting();
    setScanActionsForTesting({
      now: () => new Date('2026-10-14T22:30:00.000Z'),
      repository: async () => mockRepo as never,
      send,
      feedback: async () => undefined,
      triggerSync: jest.fn(),
    });
  });

  afterEach(() => {
    jest.useRealTimers();
    resetScanActionsForTesting();
  });

  it.each([
    [{ isConnected: false, isInternetReachable: true }, 0],
    [{ isConnected: true, isInternetReachable: false }, 0],
    [{ isConnected: true, isInternetReachable: null }, 1],
  ])('decide si envía en línea según el estado de red %j', async (networkState, sends) => {
    jest.mocked(Network.getNetworkStateAsync).mockResolvedValueOnce(networkState as never);
    await processScan(validQr, shiftData);
    expect(send).toHaveBeenCalledTimes(sends);
  });

  it('usa randomUUID del entorno como identificador de la lectura', async () => {
    const id = '0199c2c6-958d-7a4a-9f4f-f2ca1b852077';
    const original = globalThis.crypto;
    Object.defineProperty(globalThis, 'crypto', {
      value: { randomUUID: () => id },
      configurable: true,
    });
    try {
      expect(await processScan(validQr, shiftData)).toMatchObject({ recordId: id });
    } finally {
      Object.defineProperty(globalThis, 'crypto', { value: original, configurable: true });
    }
  });

  it('genera un UUID v4 válido aunque el entorno no tenga crypto', async () => {
    const original = globalThis.crypto;
    Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });
    try {
      expect(await processScan(validQr, shiftData)).toMatchObject({
        recordId: expect.stringMatching(UUID_V4),
      });
    } finally {
      Object.defineProperty(globalThis, 'crypto', { value: original, configurable: true });
    }
  });

  it.each([
    ['ready', 'on'],
    ['disabled', 'off'],
    ['unsupported', 'unsupported'],
  ] as const)('traduce el estado de NFC %s a %s', async (state, expected) => {
    jest.mocked(nfcAvailability).mockResolvedValueOnce(state);
    await processScan(validQr, shiftData);
    expect(mockRepo.pendingEvents.at(-1)?.payload).toMatchObject({ phoneNfc: expected });
  });

  it('si no se puede leer el NFC, lo informa como no soportado', async () => {
    jest.mocked(nfcAvailability).mockRejectedValueOnce(new Error('sin módulo'));
    await processScan(validQr, shiftData);
    expect(mockRepo.pendingEvents.at(-1)?.payload).toMatchObject({ phoneNfc: 'unsupported' });
  });

  it.each(['location_denied', 'location_approximate', 'location_services_off'] as const)(
    'no pide la posición cuando el permiso está en %s',
    async (permission) => {
      jest.mocked(checkFieldPermissions).mockResolvedValueOnce(permission);
      await processScan(validQr, shiftData);
      expect(getCurrentLocation).not.toHaveBeenCalled();
      expect(payloadLocation()).toMatchObject({ status: 'disabled', latitude: null });
    },
  );

  it('trata como denegado el permiso que no se puede consultar', async () => {
    jest.mocked(checkFieldPermissions).mockRejectedValueOnce(new Error('sin permisos'));
    await processScan(validQr, shiftData);
    expect(getCurrentLocation).not.toHaveBeenCalled();
    expect(payloadLocation()).toMatchObject({ status: 'disabled' });
  });

  it('toma la posición con un tope de 5 segundos y la guarda como ok', async () => {
    jest.mocked(getCurrentLocation).mockResolvedValueOnce({
      latitude: -34.6,
      longitude: -58.4,
      accuracyMeters: 8,
      timestamp: '2026-10-14T22:30:00.000Z',
      simulation: 'not_simulated',
    });
    await processScan(validQr, shiftData);
    expect(getCurrentLocation).toHaveBeenCalledWith({ timeoutMs: 5000 });
    expect(payloadLocation()).toEqual({
      status: 'ok',
      latitude: -34.6,
      longitude: -58.4,
      accuracyMeters: 8,
      simulation: 'not_simulated',
      takenAt: '2026-10-14T22:30:00.000Z',
    });
  });

  it.each([
    ['PERMISSION_DENIED', 'disabled'],
    ['LOCATION_TIMEOUT', 'unverifiable'],
  ] as const)('traduce el error de ubicación %s a estado %s', async (code, status) => {
    jest.mocked(getCurrentLocation).mockRejectedValueOnce(new LocationError(code, 'sin ubicación'));
    await processScan(validQr, shiftData);
    expect(payloadLocation()).toMatchObject({ status });
  });

  it('si la ubicación falla por otra causa, guarda la lectura como sin verificar', async () => {
    jest.mocked(getCurrentLocation).mockRejectedValueOnce(new Error('sensor roto'));
    await processScan(validQr, shiftData);
    expect(payloadLocation()).toMatchObject({ status: 'unverifiable', latitude: null });
  });

  it('si la ubicación no llega, envía la lectura igual sin ella', async () => {
    setScanActionsForTesting({
      location: async () => {
        throw new Error('sin GPS');
      },
    });
    await processScan(validQr, shiftData);
    expect(send.mock.calls[0]?.[0].location.status).toBe('unverifiable');
  });

  it('si no se puede guardar la lectura local, falla sin enviarla ni retenerla', async () => {
    const id = '0199c2c6-958d-7a4a-9f4f-f2ca1b852041';
    setScanActionsForTesting({ uuid: () => id });
    mockRepo.addPendingEvent.mockRejectedValueOnce(new Error('disco lleno'));
    await expect(processScan(validQr, shiftData)).rejects.toThrow('disco lleno');
    expect(send).not.toHaveBeenCalled();
    expect(sendableEvents([{ id }])).toEqual([{ id }]);
  });

  it('si avisar a la cola falla, la lectura queda guardada y la siguiente espera detrás', async () => {
    const triggerSync = jest.fn().mockImplementationOnce(() => {
      throw new Error('cola no disponible');
    });
    setScanActionsForTesting({ online: async () => false, triggerSync });
    const first = await processScan(validQr, shiftData);
    expect(first).toMatchObject({ status: 'counted', checkpointId: 'cp-porton' });
    expect(mockRepo.checkpointRecords).toHaveLength(1);
    expect(mockRepo.pendingEvents).toHaveLength(1);
    expect(triggerSync).toHaveBeenCalledTimes(1);

    setScanActionsForTesting({ online: async () => true });
    const second = await processScan(
      'GQR1.cp-galpon.1.sig1234567890123456789012345678901234567890',
      shiftData,
    );
    expect(second).toMatchObject({ status: 'counted', checkpointId: 'cp-galpon' });
    expect(send).not.toHaveBeenCalled();
    expect(mockRepo.pendingEvents).toHaveLength(2);
    expect(triggerSync).toHaveBeenCalledTimes(2);
  });

  it('si avisar a la cola falla después de entregar en línea, la lectura queda entregada y el resultado llega igual', async () => {
    // Otra lectura queda pendiente mientras se envía la actual: el aviso a la cola se hace igual.
    send.mockImplementationOnce(async (req) => {
      mockRepo.pendingEvents.push({
        id: '00000000-0000-4000-8000-000000000001',
        type: 'checkpoint_record',
        payload: {},
        occurredAtDevice: '2026-10-14T22:40:00.000Z',
        createdAt: '2026-10-14T22:40:00.000Z',
      });
      return {
        result: 'recorded',
        recordId: req.recordId,
        checkpointId: 'cp-porton',
        countedFor: [{ roundId: 'round-perimetral', windowIndex: 0, late: false }],
        outOfWindow: false,
      };
    });
    const triggerSync = jest.fn(() => {
      throw new Error('cola no disponible');
    });
    setScanActionsForTesting({ triggerSync });
    const result = await processScan('GQR1.cp-porton.1.sig', shiftData);
    expect(result).toMatchObject({ status: 'counted', checkpointId: 'cp-porton' });
    expect(mockRepo.checkpointRecords[0]?.serverResult).toBe('recorded');
    expect(mockRepo.sentEvents.size).toBe(1);
    expect(triggerSync).toHaveBeenCalledTimes(1);
  });

  it('si el envío no responde en 15 segundos, la lectura queda pendiente y la cola la reintenta', async () => {
    jest.useFakeTimers();
    send.mockImplementation(() => new Promise<CheckpointRecordResponse>(() => undefined));
    const triggerSync = jest.fn();
    setScanActionsForTesting({ triggerSync });
    const scan = processScan(validQr, shiftData);
    await jest.advanceTimersByTimeAsync(15_000);
    await expect(scan).resolves.toMatchObject({ status: 'counted' });
    expect(mockRepo.sentEvents.size).toBe(0);
    expect(triggerSync).toHaveBeenCalledTimes(1);
  });

  it('no adelanta la sincronización si hay un evento anterior pendiente sin hora confiable', async () => {
    mockRepo.addPendingEvent.mockImplementationOnce(async (event: PendingFieldEvent) => {
      mockRepo.pendingEvents.push(event, {
        id: '0199c2c6-958d-7a4a-9f4f-f2ca1b852099',
        type: 'shift_close',
        payload: {},
        occurredAtDevice: '2026-10-14T21:00:00.000Z',
        createdAt: '2026-10-14T21:00:00.000Z',
      });
    });
    const triggerSync = jest.fn();
    setScanActionsForTesting({ triggerSync });
    await processScan(validQr, shiftData);
    expect(mockRepo.meta.has('synced_until')).toBe(false);
    expect(mockRepo.meta.get('last_sync_at')).toBe('2026-10-14T22:30:00.000Z');
    expect(triggerSync).toHaveBeenCalledTimes(1);
  });

  it('guarda el mensaje SDM tanto en lecturas válidas como en intentos inválidos', async () => {
    await processScan(validQr, shiftData, 'qr', undefined, 'sdm-valido');
    await processScan('CORRUPTED_CODE', shiftData, 'qr', undefined, 'sdm-invalido');
    expect(mockRepo.pendingEvents.map((event) => event.payload)).toMatchObject([
      { sdmMessage: 'sdm-valido' },
      { sdmMessage: 'sdm-invalido' },
    ]);
  });

  it('usa un nombre genérico cuando el servidor confirma un punto que no está en el turno', async () => {
    send.mockImplementationOnce(async (request) => recorded(request, 'cp-desconocido'));
    expect(await processScan(validQr, shiftData)).toMatchObject({
      status: 'counted',
      checkpointId: 'cp-desconocido',
      checkpointName: 'Punto de control',
      message: 'Punto de control registrado',
    });
  });

  it('informa el reintento cuando el servidor rechaza un punto por tiempo', async () => {
    send.mockImplementationOnce(async (request) => ({
      result: 'not_generated',
      recordId: request.recordId,
      cause: 'too_soon',
      retryAfterUtc: '2026-10-14T22:45:00.000Z',
    }));
    expect(await processScan(validQr, shiftData)).toMatchObject({
      status: 'too_soon',
      checkpointName: 'Portón trasero',
      retryAfterUtc: '2026-10-14T22:45:00.000Z',
      message: 'Este punto se registró hace poco. Esperá antes de volver a registrarlo.',
    });
  });

  it('si el servidor dice too_soon sin hora de reintento, lo trata como ya registrado', async () => {
    send.mockImplementationOnce(async (request) => ({
      result: 'not_generated',
      recordId: request.recordId,
      cause: 'too_soon',
      retryAfterUtc: null,
    }));
    expect(await processScan(validQr, shiftData)).toMatchObject({ status: 'already_recorded' });
  });

  it('no inventa punto cuando el servidor no genera registro para un intento inválido', async () => {
    send.mockImplementationOnce(async (request) => ({
      result: 'not_generated',
      recordId: request.recordId,
      cause: 'already_recorded',
      retryAfterUtc: null,
    }));
    expect(await processScan('CORRUPTED_CODE', shiftData)).toMatchObject({
      status: 'already_recorded',
      checkpointId: '',
      checkpointName: 'Punto de control',
    });
  });
});
