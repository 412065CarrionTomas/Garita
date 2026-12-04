import { ConflictException, Logger, UnprocessableEntityException } from '@nestjs/common';
import { SyncBatchService } from './sync-batch.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { Clock } from '../../common/clock';
import type { CheckpointRecordsService } from '../checkpoint-records/checkpoint-records.service';
import { computeRequestHash } from '../checkpoint-records/checkpoint-records.service';
import type { ShiftExecutionService } from '../shift-execution/shift-execution.service';
import type { ShiftSyncStateService } from './shift-sync-state.service';
import type { ShiftCredentialPayload } from './shift-credential.service';
import type { AuthenticatedUser } from '../auth/auth.types';
import type { IncidentsService } from '../incidents/incidents.service';
import type {
  CheckpointRecordRequest,
  IncidentReport,
  ShiftOfflineData,
  SyncBatchRequest,
} from '@garita/shared';

interface SyncBatchRecord {
  id?: string;
  shiftId: string;
  receivedAt: Date;
  eventCount: number;
  pendingCount: number;
  syncedUntil: Date | null;
}

interface CheckpointRecordMock {
  recordId: string;
  checkpointId: string;
  occurredAtDevice: Date;
  countedFor: { roundId: string; windowIndex: number; late: boolean }[];
  outOfWindow: boolean;
  requestHash: string;
  shiftId?: string;
}

interface InvalidScanMock {
  reason: 'outdated_version';
  recordId: string;
  requestHash: string;
}

interface ShiftEventMock {
  shiftId: string;
  deviceEventId: string;
  response?: Record<string, unknown>;
}

describe('SyncBatchService', () => {
  const fixedNow = new Date('2026-10-14T12:00:00.000Z');
  let clock: Clock;
  let prisma: PrismaService;
  let checkpointRecordsService: CheckpointRecordsService;
  let shiftExecutionService: ShiftExecutionService;
  let syncStateService: ShiftSyncStateService;
  let incidentsService: IncidentsService;
  let updateSyncStateMock: jest.Mock;
  let service: SyncBatchService;

  let syncBatches: SyncBatchRecord[];
  let checkpointRecords: Map<string, CheckpointRecordMock>;
  let invalidScanAttempts: Map<string, InvalidScanMock>;
  let shiftEvents: Map<string, ShiftEventMock>;

  const credential: ShiftCredentialPayload = {
    shiftId: 'shift-1',
    assignmentId: 'assign-1',
    userId: 'guard-1',
    companyId: 'company-1',
    exp: 1800000000,
  };

  const guardUser: AuthenticatedUser = {
    userId: 'guard-1',
    companyId: 'company-1',
    role: 'guard',
    status: 'active',
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  beforeEach(() => {
    syncBatches = [];
    checkpointRecords = new Map();
    invalidScanAttempts = new Map();
    shiftEvents = new Map();

    clock = { now: () => fixedNow };

    prisma = {
      tenantPrisma: {
        syncBatch: {
          create: jest.fn((args: { data: SyncBatchRecord }) => {
            syncBatches.push(args.data);
            return Promise.resolve({ id: 'batch-1', ...args.data });
          }),
        },
        shift: {
          findFirst: jest.fn(() =>
            Promise.resolve({
              id: 'shift-1',
              companyId: 'company-1',
              siteId: 'site-1',
              status: 'in_progress',
              assignments: [
                {
                  id: 'assign-1',
                  guardId: 'guard-1',
                  startsAt: new Date('2026-10-14T08:00:00.000Z'),
                  endsAt: new Date('2026-10-14T16:00:00.000Z'),
                },
              ],
            }),
          ),
        },
        checkpointRecord: {
          findUnique: jest.fn((args: { where: { recordId: string } }) =>
            Promise.resolve(checkpointRecords.get(args.where.recordId) ?? null),
          ),
          findMany: jest.fn(() => Promise.resolve(Array.from(checkpointRecords.values()))),
        },
        invalidScanAttempt: {
          findUnique: jest.fn((args: { where: { recordId: string } }) =>
            Promise.resolve(invalidScanAttempts.get(args.where.recordId) ?? null),
          ),
        },
        shiftEvent: {
          findUnique: jest.fn((args: { where: { deviceEventId: string } }) =>
            Promise.resolve(shiftEvents.get(args.where.deviceEventId) ?? null),
          ),
          update: jest.fn(
            (args: {
              where: { deviceEventId: string };
              data: { response: Record<string, unknown> };
            }) => {
              const event = shiftEvents.get(args.where.deviceEventId);
              if (event) event.response = args.data.response;
              return Promise.resolve(event);
            },
          ),
        },
      },
    } as unknown as PrismaService;

    checkpointRecordsService = {
      processRecord: jest.fn(
        (payload: CheckpointRecordRequest, _user: AuthenticatedUser, _ctx?: unknown) => {
          const hash = computeRequestHash(payload);
          const record: CheckpointRecordMock = {
            recordId: payload.recordId,
            checkpointId: 'cp-1',
            occurredAtDevice: new Date(payload.occurredAtDevice),
            countedFor: [{ roundId: 'round-1', windowIndex: 0, late: false }],
            outOfWindow: false,
            requestHash: hash,
            shiftId: payload.shiftId,
          };
          checkpointRecords.set(payload.recordId, record);
          return Promise.resolve({
            result: 'recorded' as const,
            recordId: payload.recordId,
            checkpointId: 'cp-1',
            countedFor: [{ roundId: 'round-1', windowIndex: 0, late: false }],
            outOfWindow: false,
          });
        },
      ),
    } as unknown as CheckpointRecordsService;

    shiftExecutionService = {
      getShiftOfflineData: jest.fn(() =>
        Promise.resolve({ rounds: [], windows: [] } as unknown as ShiftOfflineData),
      ),
      close: jest.fn((_id: string, payload: { eventId: string; occurredAtDevice: string }) => {
        shiftEvents.set(payload.eventId, {
          shiftId: 'shift-1',
          deviceEventId: payload.eventId,
        });
        return Promise.resolve({
          status: 'closed' as const,
          closedAt: payload.occurredAtDevice,
          closedEarly: false,
        });
      }),
    } as unknown as ShiftExecutionService;

    updateSyncStateMock = jest.fn();
    syncStateService = {
      updateSyncState: updateSyncStateMock,
    } as unknown as ShiftSyncStateService;
    incidentsService = { receive: jest.fn() } as unknown as IncidentsService;

    service = new SyncBatchService(
      prisma,
      clock,
      checkpointRecordsService,
      shiftExecutionService,
      syncStateService,
      incidentsService,
    );
  });

  it('procesa exitosamente un lote con registros y cierre', async () => {
    updateSyncStateMock.mockImplementation(() => {
      // La evaluación no puede ver la marca nueva antes que los datos del lote.
      expect(checkpointRecords.size).toBe(1);
      expect(shiftEvents.size).toBe(1);
    });
    const input: SyncBatchRequest = {
      shiftId: 'shift-1',
      pendingCount: 0,
      syncedUntil: '2026-10-14T11:59:00.000Z',
      events: [
        {
          type: 'checkpoint_record',
          payload: {
            recordId: '11111111-1111-4111-8111-111111111111',
            shiftId: 'shift-1',
            method: 'qr',
            scannedValue: 'valid-qr',
            occurredAtDevice: '2026-10-14T10:00:00.000Z',
            location: {
              status: 'ok',
              latitude: -34.6,
              longitude: -58.4,
              accuracyMeters: 10,
              simulation: 'not_simulated',
              takenAt: '2026-10-14T10:00:00.000Z',
            },
            phoneNfc: 'on',
          },
        },
        {
          type: 'shift_close',
          payload: {
            eventId: '22222222-2222-4222-8222-222222222222',
            occurredAtDevice: '2026-10-14T11:59:00.000Z',
            location: {
              status: 'ok',
              latitude: -34.6,
              longitude: -58.4,
              accuracyMeters: 10,
              simulation: 'not_simulated',
              takenAt: '2026-10-14T11:59:00.000Z',
            },
          },
        },
      ],
    };

    const response = await service.processBatch(input, credential, guardUser);

    expect(response.receivedAt).toBe(fixedNow.toISOString());
    expect(response.results).toHaveLength(2);
    expect(response.results[0]).toEqual(
      expect.objectContaining({
        status: 'accepted',
        eventId: '11111111-1111-4111-8111-111111111111',
      }),
    );
    expect(response.results[1]).toEqual(
      expect.objectContaining({
        status: 'accepted',
        eventId: '22222222-2222-4222-8222-222222222222',
      }),
    );

    expect(syncBatches).toHaveLength(1);
    expect(updateSyncStateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        shiftId: 'shift-1',
        isBatch: true,
      }),
    );
  });

  it('reenvío del mismo lote devuelve duplicate para todo (CA3, BDD 3)', async () => {
    const input: SyncBatchRequest = {
      shiftId: 'shift-1',
      pendingCount: 0,
      syncedUntil: '2026-10-14T11:59:00.000Z',
      events: [
        {
          type: 'checkpoint_record',
          payload: {
            recordId: '11111111-1111-4111-8111-111111111111',
            shiftId: 'shift-1',
            method: 'qr',
            scannedValue: 'valid-qr',
            occurredAtDevice: '2026-10-14T10:00:00.000Z',
            location: {
              status: 'ok',
              latitude: -34.6,
              longitude: -58.4,
              accuracyMeters: 10,
              simulation: 'not_simulated',
              takenAt: '2026-10-14T10:00:00.000Z',
            },
            phoneNfc: 'on',
          },
        },
        {
          type: 'shift_close',
          payload: {
            eventId: '22222222-2222-4222-8222-222222222222',
            occurredAtDevice: '2026-10-14T11:59:00.000Z',
            location: {
              status: 'ok',
              latitude: -34.6,
              longitude: -58.4,
              accuracyMeters: 10,
              simulation: 'not_simulated',
              takenAt: '2026-10-14T11:59:00.000Z',
            },
          },
        },
      ],
    };

    // First delivery
    await service.processBatch(input, credential, guardUser);

    // Replay
    const replayResponse = await service.processBatch(input, credential, guardUser);

    expect(replayResponse.results).toHaveLength(2);
    expect(replayResponse.results[0]).toEqual({
      status: 'duplicate',
      eventId: '11111111-1111-4111-8111-111111111111',
    });
    expect(replayResponse.results[1]).toEqual({
      status: 'duplicate',
      eventId: '22222222-2222-4222-8222-222222222222',
    });
  });

  it('detecta conflicto si se reutiliza el eventId del cierre con otro contenido', async () => {
    const close = {
      type: 'shift_close' as const,
      payload: {
        eventId: '22222222-2222-4222-8222-222222222222',
        occurredAtDevice: '2026-10-14T11:59:00.000Z',
        location: {
          status: 'ok' as const,
          latitude: -34.6,
          longitude: -58.4,
          accuracyMeters: 10,
          simulation: 'not_simulated' as const,
          takenAt: '2026-10-14T11:59:00.000Z',
        },
      },
    };
    const input: SyncBatchRequest = {
      shiftId: 'shift-1',
      pendingCount: 0,
      syncedUntil: null,
      events: [close],
    };
    await service.processBatch(input, credential, guardUser);

    const conflict = await service.processBatch(
      {
        ...input,
        events: [
          { ...close, payload: { ...close.payload, occurredAtDevice: '2026-10-14T11:58:00.000Z' } },
        ],
      },
      credential,
      guardUser,
    );

    expect(conflict.results[0]).toMatchObject({
      status: 'rejected',
      eventId: close.payload.eventId,
      reason: 'event_id_conflict',
    });
  });

  it('un evento inválido y otro de otro turno son rechazados sin frenar al resto', async () => {
    (checkpointRecordsService.processRecord as jest.Mock).mockRejectedValueOnce(
      new UnprocessableEntityException('Datos corruptos'),
    );

    const input: SyncBatchRequest = {
      shiftId: 'shift-1',
      pendingCount: 1,
      syncedUntil: null,
      events: [
        {
          type: 'checkpoint_record',
          payload: {
            recordId: '11111111-1111-4111-8111-111111111111',
            shiftId: 'shift-1',
            method: 'qr',
            scannedValue: 'corrupt',
            occurredAtDevice: '2026-10-14T10:00:00.000Z',
            location: {
              status: 'ok',
              latitude: -34.6,
              longitude: -58.4,
              accuracyMeters: 10,
              simulation: 'not_simulated',
              takenAt: '2026-10-14T10:00:00.000Z',
            },
            phoneNfc: 'on',
          },
        },
        {
          type: 'checkpoint_record',
          payload: {
            recordId: '33333333-3333-4333-8333-333333333333',
            shiftId: 'other-shift',
            method: 'qr',
            scannedValue: 'valid-qr',
            occurredAtDevice: '2026-10-14T10:05:00.000Z',
            location: {
              status: 'ok',
              latitude: -34.6,
              longitude: -58.4,
              accuracyMeters: 10,
              simulation: 'not_simulated',
              takenAt: '2026-10-14T10:05:00.000Z',
            },
            phoneNfc: 'on',
          },
        },
        {
          type: 'shift_close',
          payload: {
            eventId: '22222222-2222-4222-8222-222222222222',
            occurredAtDevice: '2026-10-14T11:59:00.000Z',
            location: {
              status: 'ok',
              latitude: -34.6,
              longitude: -58.4,
              accuracyMeters: 10,
              simulation: 'not_simulated',
              takenAt: '2026-10-14T11:59:00.000Z',
            },
          },
        },
      ],
    };

    const response = await service.processBatch(input, credential, guardUser);

    expect(response.results).toHaveLength(3);
    expect(updateSyncStateMock).toHaveBeenCalledWith(
      expect.objectContaining({ syncedUntil: null }),
    );
    expect(response.results[0]).toEqual({
      status: 'rejected',
      eventId: '11111111-1111-4111-8111-111111111111',
      reason: 'invalid_data',
      message: 'Datos corruptos',
    });
    expect(response.results[1]).toEqual({
      status: 'rejected',
      eventId: '33333333-3333-4333-8333-333333333333',
      reason: 'not_in_credential_shift',
      message: 'El registro no pertenece al turno de la credencial',
    });
    expect(response.results[2]).toEqual(
      expect.objectContaining({
        status: 'accepted',
        eventId: '22222222-2222-4222-8222-222222222222',
      }),
    );
  });

  it('un error del servidor falla el lote para que el celular lo reintente', async () => {
    (checkpointRecordsService.processRecord as jest.Mock).mockRejectedValueOnce(
      new Error('Connection terminated unexpectedly'),
    );
    const input: SyncBatchRequest = {
      shiftId: 'shift-1',
      pendingCount: 0,
      syncedUntil: null,
      events: [
        {
          type: 'checkpoint_record',
          payload: {
            recordId: '44444444-4444-4444-8444-444444444444',
            shiftId: 'shift-1',
            method: 'qr',
            scannedValue: 'valid-qr',
            occurredAtDevice: '2026-10-14T10:00:00.000Z',
            location: {
              status: 'ok',
              latitude: -34.6,
              longitude: -58.4,
              accuracyMeters: 10,
              simulation: 'not_simulated',
              takenAt: '2026-10-14T10:00:00.000Z',
            },
            phoneNfc: 'on',
          },
        },
      ],
    };

    await expect(service.processBatch(input, credential, guardUser)).rejects.toThrow(
      'Connection terminated unexpectedly',
    );
    expect(updateSyncStateMock).not.toHaveBeenCalled();
  });

  it('rechaza con SHIFT_ID_MISMATCH si el turno del lote difiere de la credencial', async () => {
    const input: SyncBatchRequest = {
      shiftId: 'different-shift',
      pendingCount: 0,
      syncedUntil: null,
      events: [
        {
          type: 'shift_close',
          payload: {
            eventId: '22222222-2222-4222-8222-222222222222',
            occurredAtDevice: '2026-10-14T11:59:00.000Z',
            location: {
              status: 'ok',
              latitude: -34.6,
              longitude: -58.4,
              accuracyMeters: 10,
              simulation: 'not_simulated',
              takenAt: '2026-10-14T11:59:00.000Z',
            },
          },
        },
      ],
    };

    await expect(service.processBatch(input, credential, guardUser)).rejects.toThrow(
      ConflictException,
    );
  });
  it('replays an invalid attempt with its original rejection reason', async () => {
    const payload: CheckpointRecordRequest = {
      recordId: '11111111-1111-4111-8111-111111111111',
      shiftId: credential.shiftId,
      method: 'qr',
      scannedValue: 'old-qr',
      occurredAtDevice: '2026-10-14T10:00:00.000Z',
      location: {
        status: 'disabled',
        latitude: null,
        longitude: null,
        accuracyMeters: null,
        simulation: 'unavailable',
        takenAt: null,
      },
      phoneNfc: 'off',
    };
    invalidScanAttempts.set(payload.recordId, {
      recordId: payload.recordId,
      requestHash: computeRequestHash(payload),
      reason: 'outdated_version',
    });
    const result = await service.processBatch(
      {
        shiftId: credential.shiftId,
        events: [{ type: 'checkpoint_record', payload }],
        pendingCount: 0,
        syncedUntil: null,
      },
      credential,
      guardUser,
    );
    expect(result.results).toEqual([
      {
        status: 'accepted',
        eventId: payload.recordId,
        outcome: { result: 'rejected', recordId: payload.recordId, reason: 'outdated_version' },
      },
    ]);
    expect(prisma.tenantPrisma.shift.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        include: {
          events: {
            where: { assignmentId: 'assign-1', type: { in: ['admin_close', 'start'] } },
            orderBy: { occurredAt: 'desc' },
          },
          assignments: {
            where: { id: 'assign-1', guardId: 'guard-1' },
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
        },
      }),
    );
    expect(prisma.tenantPrisma.checkpointRecord.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { shiftId: 'shift-1', invalidatedAt: null } }),
    );
  });

  const registro = (recordId: string): CheckpointRecordRequest => ({
    recordId,
    shiftId: 'shift-1',
    method: 'qr',
    scannedValue: 'valid-qr',
    occurredAtDevice: '2026-10-14T10:00:00.000Z',
    location: {
      status: 'ok',
      latitude: -34.6,
      longitude: -58.4,
      accuracyMeters: 10,
      simulation: 'not_simulated',
      takenAt: '2026-10-14T10:00:00.000Z',
    },
    phoneNfc: 'on',
  });

  it('una precarga de contexto que falla no frena el lote y se registra sin error', async () => {
    const debug = jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    (
      prisma.tenantPrisma.checkpointRecord as unknown as { findMany: jest.Mock }
    ).findMany.mockRejectedValueOnce('sin datos');
    const recordId = '33333333-3333-4333-8333-333333333333';

    const result = await service.processBatch(
      {
        shiftId: 'shift-1',
        pendingCount: 0,
        syncedUntil: null,
        events: [{ type: 'checkpoint_record', payload: registro(recordId) }],
      },
      credential,
      guardUser,
    );

    expect(result.results[0]).toMatchObject({ status: 'accepted', eventId: recordId });
    const processRecord = (checkpointRecordsService as unknown as { processRecord: jest.Mock })
      .processRecord;
    // Sin contexto precargado, el registro se procesa solo con la asignación de la credencial.
    expect((processRecord.mock.calls as unknown[][])[0]?.[2]).toEqual({
      credentialAssignmentId: 'assign-1',
    });
    expect(debug).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'sync_batch.context_preload_failed', error: 'sin datos' }),
    );
  });

  it('el contexto precargado trae registros previos aunque su lista de rondas no sea un arreglo', async () => {
    checkpointRecords.set('previo', {
      recordId: 'previo',
      checkpointId: 'cp-0',
      occurredAtDevice: new Date('2026-10-14T09:00:00Z'),
      countedFor: null as unknown as CheckpointRecordMock['countedFor'],
      outOfWindow: false,
      requestHash: 'h',
    });

    await service.processBatch(
      {
        shiftId: 'shift-1',
        pendingCount: 0,
        syncedUntil: null,
        events: [
          {
            type: 'checkpoint_record',
            payload: registro('44444444-4444-4444-8444-444444444444'),
          },
        ],
      },
      credential,
      guardUser,
    );

    const processRecord = (checkpointRecordsService as unknown as { processRecord: jest.Mock })
      .processRecord;
    const context = (processRecord.mock.calls as unknown[][])[0]?.[2] as {
      previousRecords: { countedFor: unknown[] }[];
    };
    expect(context.previousRecords).toEqual([expect.objectContaining({ countedFor: [] })]);
  });

  it('un cierre cuyo evento guardado no tiene respuesta se rechaza como conflicto', async () => {
    const eventId = '55555555-5555-4555-8555-555555555555';
    shiftEvents.set(eventId, { shiftId: 'shift-1', deviceEventId: eventId });

    const result = await service.processBatch(
      {
        shiftId: 'shift-1',
        pendingCount: 0,
        syncedUntil: null,
        events: [
          {
            type: 'shift_close',
            payload: {
              eventId,
              occurredAtDevice: '2026-10-14T11:59:00.000Z',
              location: {
                status: 'ok',
                latitude: -34.6,
                longitude: -58.4,
                accuracyMeters: 10,
                simulation: 'not_simulated',
                takenAt: '2026-10-14T11:59:00.000Z',
              },
            },
          },
        ],
      },
      credential,
      guardUser,
    );

    expect(result.results[0]).toMatchObject({ status: 'rejected', reason: 'event_id_conflict' });
  });

  it('cada resultado del incidente en el lote se informa con su estado', async () => {
    const receive = (incidentsService as unknown as { receive: jest.Mock }).receive;
    receive
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ duplicate: true, same: false })
      .mockResolvedValueOnce({ duplicate: true, same: true })
      .mockResolvedValueOnce({
        duplicate: false,
        result: { incidentId: 'inc-4', classificationStatus: 'pending' },
      });
    const incident = (incidentId: string): { type: 'incident'; payload: IncidentReport } => ({
      type: 'incident',
      payload: {
        incidentId,
        shiftId: 'shift-1',
        type: 'intrusion',
        occurredAtDevice: '2026-10-14T10:00:00.000Z',
        location: {
          status: 'disabled',
          latitude: null,
          longitude: null,
          accuracyMeters: null,
          simulation: 'not_simulated',
          takenAt: null,
        },
        photoCount: 0,
      },
    });

    const result = await service.processBatch(
      {
        shiftId: 'shift-1',
        pendingCount: 0,
        syncedUntil: null,
        events: [incident('inc-1'), incident('inc-2'), incident('inc-3'), incident('inc-4')],
      },
      credential,
      guardUser,
    );

    expect(
      result.results.map((r) => [r.eventId, r.status, 'reason' in r ? r.reason : undefined]),
    ).toEqual([
      ['inc-1', 'rejected', 'not_in_credential_shift'],
      ['inc-2', 'rejected', 'event_id_conflict'],
      ['inc-3', 'duplicate', undefined],
      ['inc-4', 'accepted', undefined],
    ]);
    expect(result.results[3]).toMatchObject({
      outcome: { incidentId: 'inc-4', classificationStatus: 'pending' },
    });
  });
});
