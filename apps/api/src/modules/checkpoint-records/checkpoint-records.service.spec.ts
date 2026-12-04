import { Prisma } from '../../generated/prisma/client';
import { ConflictException, Logger, NotFoundException } from '@nestjs/common';
import {
  CHECKPOINT_RECORD_ERROR_CODES,
  type CheckpointRecordRequest,
  type ShiftOfflineData,
} from '@garita/shared';
import {
  CheckpointRecordsService,
  computeRequestHash,
  type CheckpointRecordBatchContext,
} from './checkpoint-records.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { QrService } from '../checkpoints/qr.service';
import type { ShiftExecutionService } from '../shift-execution/shift-execution.service';
import type { MarcasService } from '../marcas/marcas.service';

const now = new Date('2026-10-13T10:00:00.000Z');

function createSampleRequest(
  overrides: Partial<CheckpointRecordRequest> = {},
): CheckpointRecordRequest {
  return {
    recordId: '11111111-1111-4111-8111-111111111111',
    shiftId: 'shift-1',
    method: 'qr',
    scannedValue: 'GQR1.cp-1.1.valid-sig',
    occurredAtDevice: '2026-10-13T09:30:00.000Z',
    location: {
      status: 'ok',
      latitude: -34.6037,
      longitude: -58.3816,
      accuracyMeters: 5,
      simulation: 'not_simulated',
      takenAt: '2026-10-13T09:30:00.000Z',
    },
    phoneNfc: 'on',
    ...overrides,
  };
}

describe('CheckpointRecordsService', () => {
  const checkpointRecordFindUnique = jest.fn();
  const checkpointRecordFindMany = jest.fn();
  const checkpointRecordCreate = jest.fn();
  const invalidScanAttemptFindUnique = jest.fn();
  const invalidScanAttemptCreate = jest.fn();
  const shiftFindFirst = jest.fn();
  const nfcTagFindFirst = jest.fn();

  const tenantPrisma = {
    checkpointRecord: {
      findUnique: checkpointRecordFindUnique,
      findMany: checkpointRecordFindMany,
      create: checkpointRecordCreate,
    },
    invalidScanAttempt: {
      findUnique: invalidScanAttemptFindUnique,
      create: invalidScanAttemptCreate,
    },
    shift: {
      findFirst: shiftFindFirst,
    },
    nfcTag: {
      findFirst: nfcTagFindFirst,
    },
  };

  const prisma = {
    tenantPrisma,
    systemPrisma: {},
  } as unknown as PrismaService;

  const verifyQrPayload = jest.fn();
  const qrService = { verifyQrPayload } as unknown as QrService;

  const getShiftOfflineData = jest.fn();
  const shiftExecution = { getShiftOfflineData } as unknown as ShiftExecutionService;

  const evaluateRecord = jest.fn().mockResolvedValue(undefined);
  const marcasService = { evaluateRecord } as unknown as MarcasService;

  let service: CheckpointRecordsService;

  beforeEach(() => {
    evaluateRecord.mockReset().mockResolvedValue(undefined);
    checkpointRecordFindUnique.mockReset().mockResolvedValue(null);
    checkpointRecordFindMany.mockReset().mockResolvedValue([]);
    checkpointRecordCreate
      .mockReset()
      .mockImplementation((args: { data: Record<string, unknown> }) =>
        Promise.resolve({ id: 'rec-1', ...args.data }),
      );
    invalidScanAttemptFindUnique.mockReset().mockResolvedValue(null);
    invalidScanAttemptCreate
      .mockReset()
      .mockImplementation((args: { data: Record<string, unknown> }) =>
        Promise.resolve({ id: 'att-1', ...args.data }),
      );
    shiftFindFirst.mockReset().mockResolvedValue({
      id: 'shift-1',
      companyId: 'company-1',
      siteId: 'site-1',
      status: 'in_progress',
      closedBy: null,
      closedAt: null,
      assignments: [
        {
          id: 'assign-1',
          guardId: 'guard-1',
          startsAt: new Date('2026-10-13T08:00:00.000Z'),
          endsAt: new Date('2026-10-13T16:00:00.000Z'),
        },
      ],
    });
    nfcTagFindFirst.mockReset().mockResolvedValue(null);

    verifyQrPayload.mockReset().mockResolvedValue({
      valid: true,
      checkpoint: { id: 'cp-1', siteId: 'site-1', qrVersion: 1 },
    });

    getShiftOfflineData.mockReset().mockResolvedValue({
      shift: { id: 'shift-1' },
      rounds: [
        {
          roundId: 'round-1',
          name: 'Ronda Principal',
          checkpointIds: ['cp-1'],
          frequencyMinutes: 120,
          graceMinutes: 15,
        },
      ],
      windows: [
        {
          roundId: 'round-1',
          index: 0,
          startUtc: '2026-10-13T08:00:00.000Z',
          endUtc: '2026-10-13T10:00:00.000Z',
          label: '05:00 - 07:00',
        },
      ],
      checkpoints: [{ id: 'cp-1', name: 'Punto 1', qrVersion: 1 }],
    });

    service = new CheckpointRecordsService(
      prisma,
      { now: () => now },
      qrService,
      shiftExecution,
      marcasService,
    );
  });

  const guardUser = {
    userId: 'guard-1',
    companyId: 'company-1',
    role: 'guard' as const,
    status: 'active' as const,
  };

  describe('Idempotencia y conflictos', () => {
    it('devuelve la respuesta existente cuando el recordId ya existe con el mismo payload', async () => {
      const request = createSampleRequest();
      const hash = computeRequestHash(request);

      checkpointRecordFindUnique.mockResolvedValue({
        recordId: request.recordId,
        checkpointId: 'cp-1',
        countedFor: [{ roundId: 'round-1', windowIndex: 0, late: false }],
        outOfWindow: false,
        requestHash: hash,
      });

      const result = await service.processRecord(request, guardUser);

      expect(result).toEqual({
        result: 'recorded',
        recordId: request.recordId,
        checkpointId: 'cp-1',
        countedFor: [{ roundId: 'round-1', windowIndex: 0, late: false }],
        outOfWindow: false,
      });
      expect(checkpointRecordCreate).not.toHaveBeenCalled();
    });

    it('devuelve el intento rechazado cuando el recordId ya existe en InvalidScanAttempt con el mismo payload', async () => {
      const request = createSampleRequest();
      const hash = computeRequestHash(request);

      invalidScanAttemptFindUnique.mockResolvedValue({
        recordId: request.recordId,
        reason: 'signature',
        requestHash: hash,
      });

      const result = await service.processRecord(request, guardUser);

      expect(result).toEqual({
        result: 'rejected',
        recordId: request.recordId,
        reason: 'signature',
      });
      expect(invalidScanAttemptCreate).not.toHaveBeenCalled();
    });

    it('lanza 409 RECORD_ID_CONFLICT si el recordId ya existe pero con distinto contenido', async () => {
      const request = createSampleRequest();

      checkpointRecordFindUnique.mockResolvedValue({
        recordId: request.recordId,
        checkpointId: 'cp-1',
        countedFor: [],
        outOfWindow: false,
        requestHash: 'different-hash',
      });

      await expect(service.processRecord(request, guardUser)).rejects.toThrow(ConflictException);
      await expect(service.processRecord(request, guardUser)).rejects.toMatchObject({
        response: { code: CHECKPOINT_RECORD_ERROR_CODES.recordIdConflict },
      });
    });

    it('lanza 409 RECORD_ID_CONFLICT si el intento ya existe pero con distinto contenido', async () => {
      const request = createSampleRequest();

      invalidScanAttemptFindUnique.mockResolvedValue({
        recordId: request.recordId,
        reason: 'malformed',
        requestHash: 'different-hash',
      });

      await expect(service.processRecord(request, guardUser)).rejects.toThrow(ConflictException);
    });
  });

  describe('Validación de turno y asignación', () => {
    it('lanza 404 si el turno no existe', async () => {
      shiftFindFirst.mockResolvedValue(null);
      const request = createSampleRequest();

      await expect(service.processRecord(request, guardUser)).rejects.toThrow(NotFoundException);
    });

    it('lanza 409 SHIFT_NOT_IN_PROGRESS si el turno no está en progreso ni cerrado por admin', async () => {
      shiftFindFirst.mockResolvedValue({
        id: 'shift-1',
        status: 'scheduled',
        assignments: [{ guardId: 'guard-1' }],
      });
      const request = createSampleRequest();

      await expect(service.processRecord(request, guardUser)).rejects.toThrow(ConflictException);
      await expect(service.processRecord(request, guardUser)).rejects.toMatchObject({
        response: { code: CHECKPOINT_RECORD_ERROR_CODES.shiftNotInProgress },
      });
    });

    it('acepta registros si el turno fue cerrado automáticamente (CA9)', async () => {
      shiftFindFirst.mockResolvedValue({
        id: 'shift-1',
        companyId: 'company-1',
        siteId: 'site-1',
        status: 'auto_closed',
        closedBy: 'system',
        closedAt: new Date('2026-10-13T12:00:00.000Z'),
        assignments: [
          {
            id: 'assign-1',
            guardId: 'guard-1',
            startsAt: new Date('2026-10-13T08:00:00.000Z'),
            endsAt: new Date('2026-10-13T12:00:00.000Z'),
          },
        ],
      });
      verifyQrPayload.mockResolvedValue({
        valid: true,
        checkpoint: { id: 'cp-1', siteId: 'site-1', qrVersion: 1 },
      });
      getShiftOfflineData.mockResolvedValue({
        rounds: [{ roundId: 'round-1', checkpointIds: ['cp-1'] }],
        windows: [
          {
            roundId: 'round-1',
            index: 0,
            startUtc: '2026-10-13T08:00:00.000Z',
            endUtc: '2026-10-13T12:00:00.000Z',
            label: '08:00 - 12:00',
          },
        ],
      });

      const request = createSampleRequest({
        occurredAtDevice: '2026-10-13T10:00:00.000Z',
      });
      const result = await service.processRecord(request, guardUser);
      expect(result.result).toBe('recorded');
      const [call] = checkpointRecordCreate.mock.calls[0] as [{ data: Record<string, unknown> }];
      expect(call.data.countsForCompliance).toBe(true);
    });

    it('lanza 409 SHIFT_NOT_IN_PROGRESS si la asignación vigente es de otro vigilador', async () => {
      shiftFindFirst.mockResolvedValue({
        id: 'shift-1',
        status: 'in_progress',
        assignments: [{ guardId: 'other-guard' }],
      });
      const request = createSampleRequest();

      await expect(service.processRecord(request, guardUser)).rejects.toThrow(ConflictException);
      await expect(service.processRecord(request, guardUser)).rejects.toMatchObject({
        response: { code: CHECKPOINT_RECORD_ERROR_CODES.shiftNotInProgress },
      });
    });

    it('guarda con countsForCompliance = false si el evento es posterior a un cierre por administrador', async () => {
      shiftFindFirst.mockResolvedValue({
        id: 'shift-1',
        companyId: 'company-1',
        siteId: 'site-1',
        status: 'closed',
        closedBy: 'admin',
        closedAt: new Date('2026-10-13T09:00:00.000Z'),
        assignments: [
          {
            id: 'assign-1',
            guardId: 'guard-1',
            startsAt: new Date('2026-10-13T08:00:00.000Z'),
            endsAt: new Date('2026-10-13T16:00:00.000Z'),
          },
        ],
      });
      const request = createSampleRequest({ occurredAtDevice: '2026-10-13T09:30:00.000Z' });

      await service.processRecord(request, guardUser);

      expect(checkpointRecordCreate).toHaveBeenCalledTimes(1);
      const callData = (
        checkpointRecordCreate.mock.calls[0] as [{ data: Record<string, unknown> }]
      )[0].data;
      expect(callData).toMatchObject({ countsForCompliance: false });
    });

    it('guarda con countsForCompliance = true si el evento es anterior al cierre por administrador', async () => {
      shiftFindFirst.mockResolvedValue({
        id: 'shift-1',
        companyId: 'company-1',
        siteId: 'site-1',
        status: 'closed',
        closedBy: 'admin',
        closedAt: new Date('2026-10-13T09:50:00.000Z'),
        assignments: [
          {
            id: 'assign-1',
            guardId: 'guard-1',
            startsAt: new Date('2026-10-13T08:00:00.000Z'),
            endsAt: new Date('2026-10-13T16:00:00.000Z'),
          },
        ],
      });
      const request = createSampleRequest({ occurredAtDevice: '2026-10-13T09:30:00.000Z' });

      await service.processRecord(request, guardUser);

      expect(checkpointRecordCreate).toHaveBeenCalledTimes(1);
      const callData = (
        checkpointRecordCreate.mock.calls[0] as [{ data: Record<string, unknown> }]
      )[0].data;
      expect(callData).toMatchObject({ countsForCompliance: true });
    });
  });

  describe('Verificación de QR e intentos inválidos', () => {
    it('guarda intento rechazado y devuelve rejected para QR mal formado', async () => {
      verifyQrPayload.mockResolvedValue({ valid: false, reason: 'malformed' });
      const request = createSampleRequest();

      const result = await service.processRecord(request, guardUser);

      expect(result).toEqual({
        result: 'rejected',
        recordId: request.recordId,
        reason: 'malformed',
      });
      expect(invalidScanAttemptCreate).toHaveBeenCalledTimes(1);
      const callData = (
        invalidScanAttemptCreate.mock.calls[0] as [{ data: Record<string, unknown> }]
      )[0].data;
      expect(callData).toMatchObject({ reason: 'malformed', highlighted: false });
    });

    it('guarda intento rechazado y devuelve rejected para firma inválida', async () => {
      verifyQrPayload.mockResolvedValue({ valid: false, reason: 'signature' });
      const request = createSampleRequest();

      const result = await service.processRecord(request, guardUser);

      expect(result).toEqual({
        result: 'rejected',
        recordId: request.recordId,
        reason: 'signature',
      });
      expect(invalidScanAttemptCreate).toHaveBeenCalledTimes(1);
      const callData = (
        invalidScanAttemptCreate.mock.calls[0] as [{ data: Record<string, unknown> }]
      )[0].data;
      expect(callData).toMatchObject({ reason: 'signature', highlighted: false });
    });

    it('destaca (highlighted=true) intentos de versión regenerada', async () => {
      verifyQrPayload.mockResolvedValue({ valid: false, reason: 'outdated' });
      const request = createSampleRequest();

      const result = await service.processRecord(request, guardUser);

      expect(result).toEqual({
        result: 'rejected',
        recordId: request.recordId,
        reason: 'outdated_version',
      });
      expect(invalidScanAttemptCreate).toHaveBeenCalledTimes(1);
      const callData = (
        invalidScanAttemptCreate.mock.calls[0] as [{ data: Record<string, unknown> }]
      )[0].data;
      expect(callData).toMatchObject({ reason: 'outdated_version', highlighted: true });
    });

    it('guarda intento rechazado para QR de otro predio', async () => {
      verifyQrPayload.mockResolvedValue({
        valid: true,
        checkpoint: { id: 'cp-other', siteId: 'other-site-id', qrVersion: 1 },
      });
      const request = createSampleRequest();

      const result = await service.processRecord(request, guardUser);

      expect(result).toEqual({
        result: 'rejected',
        recordId: request.recordId,
        reason: 'other_site',
      });
      expect(invalidScanAttemptCreate).toHaveBeenCalledTimes(1);
      const callData = (
        invalidScanAttemptCreate.mock.calls[0] as [{ data: Record<string, unknown> }]
      )[0].data;
      expect(callData).toMatchObject({ reason: 'other_site', highlighted: false });
    });
  });

  describe('Soporte de NFC', () => {
    it('rechaza con tag_not_associated si el uid NFC no existe', async () => {
      nfcTagFindFirst.mockResolvedValue(null);
      const request = createSampleRequest({ method: 'nfc', scannedValue: '04:A1:B2:C3:D4:E5:F6' });

      const result = await service.processRecord(request, guardUser);

      expect(result).toEqual({
        result: 'rejected',
        recordId: request.recordId,
        reason: 'tag_not_associated',
      });
    });

    it('rechaza con tag_replaced si la etiqueta fue reemplazada', async () => {
      nfcTagFindFirst.mockResolvedValue({
        status: 'replaced',
        checkpoint: { siteId: 'site-1', status: 'active' },
      });
      const request = createSampleRequest({ method: 'nfc', scannedValue: '04:A1:B2:C3:D4:E5:F6' });

      const result = await service.processRecord(request, guardUser);

      expect(result).toEqual({
        result: 'rejected',
        recordId: request.recordId,
        reason: 'tag_replaced',
      });
    });

    it('rechaza con tag_not_associated si la etiqueta NFC pertenece a un punto de otro predio', async () => {
      nfcTagFindFirst.mockResolvedValue({
        status: 'active',
        checkpoint: { siteId: 'other-site', status: 'active' },
      });
      const request = createSampleRequest({ method: 'nfc', scannedValue: '04:A1:B2:C3:D4:E5:F6' });

      const result = await service.processRecord(request, guardUser);

      expect(result).toEqual({
        result: 'rejected',
        recordId: request.recordId,
        reason: 'tag_not_associated',
      });
    });

    it('guarda un UID malformado como intento en lugar de lanzar un error', async () => {
      const result = await service.processRecord(
        createSampleRequest({ method: 'nfc', scannedValue: 'invalid' }),
        guardUser,
      );
      expect(result).toMatchObject({ result: 'rejected', reason: 'tag_not_associated' });
      expect(invalidScanAttemptCreate).toHaveBeenCalledTimes(1);
      expect(checkpointRecordCreate).not.toHaveBeenCalled();
    });

    it('normaliza UID válido y aplica imputación y marcas como QR', async () => {
      nfcTagFindFirst.mockResolvedValue({
        status: 'active',
        checkpoint: { id: 'cp-1', siteId: 'site-1', status: 'active' },
      });
      const result = await service.processRecord(
        createSampleRequest({ method: 'nfc', scannedValue: '04:aa:bb:cc' }),
        guardUser,
      );
      expect(nfcTagFindFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { uid: '04AABBCC' } }),
      );
      expect(result).toMatchObject({ result: 'recorded', checkpointId: 'cp-1' });
      expect(evaluateRecord).toHaveBeenCalledWith(expect.objectContaining({ method: 'nfc' }));
    });
  });

  describe('Imputación a ventanas y resultados', () => {
    it('guarda CheckpointRecord y devuelve recorded cuando cuenta para una ventana', async () => {
      const request = createSampleRequest({ occurredAtDevice: '2026-10-13T08:30:00.000Z' });

      const result = await service.processRecord(request, guardUser);

      expect(result).toEqual({
        result: 'recorded',
        recordId: request.recordId,
        checkpointId: 'cp-1',
        countedFor: [{ roundId: 'round-1', windowIndex: 0, late: false }],
        outOfWindow: false,
      });
      expect(checkpointRecordCreate).toHaveBeenCalledTimes(1);
      const callData = (
        checkpointRecordCreate.mock.calls[0] as [{ data: Record<string, unknown> }]
      )[0].data;
      expect(callData).toMatchObject({ recordId: request.recordId, outOfWindow: false });
    });

    it('guarda con outOfWindow = true y countedFor vacío cuando cae fuera de toda ventana y gracia', async () => {
      const request = createSampleRequest({ occurredAtDevice: '2026-10-13T07:00:00.000Z' });

      const result = await service.processRecord(request, guardUser);

      expect(result).toEqual({
        result: 'recorded',
        recordId: request.recordId,
        checkpointId: 'cp-1',
        countedFor: [],
        outOfWindow: true,
      });
      expect(checkpointRecordCreate).toHaveBeenCalledTimes(1);
      const callData = (
        checkpointRecordCreate.mock.calls[0] as [{ data: Record<string, unknown> }]
      )[0].data;
      expect(callData).toMatchObject({ outOfWindow: true, countedFor: [] });
    });

    it('no genera registro y devuelve not_generated already_recorded si ya fue registrado en la ventana', async () => {
      checkpointRecordFindMany.mockResolvedValue([
        {
          checkpointId: 'cp-1',
          occurredAtDevice: new Date('2026-10-13T08:15:00.000Z'),
          countedFor: [{ roundId: 'round-1', windowIndex: 0 }],
        },
      ]);
      const request = createSampleRequest({ occurredAtDevice: '2026-10-13T09:30:00.000Z' });

      const result = await service.processRecord(request, guardUser);

      expect(result).toEqual({
        result: 'not_generated',
        recordId: request.recordId,
        cause: 'already_recorded',
        retryAfterUtc: null,
      });
      expect(checkpointRecordCreate).not.toHaveBeenCalled();
    });

    it('no genera registro y devuelve too_soon con retryAfterUtc si se escanea antes del tiempo mínimo', async () => {
      getShiftOfflineData.mockResolvedValue({
        shift: { id: 'shift-1' },
        rounds: [
          {
            roundId: 'round-1',
            name: 'Ronda Principal',
            checkpointIds: ['cp-1'],
            frequencyMinutes: 120,
            graceMinutes: 15,
          },
        ],
        windows: [
          {
            roundId: 'round-1',
            index: 0,
            startUtc: '2026-10-13T06:00:00.000Z',
            endUtc: '2026-10-13T08:00:00.000Z',
            label: '03:00 - 05:00',
          },
          {
            roundId: 'round-1',
            index: 1,
            startUtc: '2026-10-13T08:00:00.000Z',
            endUtc: '2026-10-13T10:00:00.000Z',
            label: '05:00 - 07:00',
          },
        ],
        checkpoints: [{ id: 'cp-1', name: 'Punto 1', qrVersion: 1 }],
      });

      checkpointRecordFindMany.mockResolvedValue([
        {
          checkpointId: 'cp-1',
          occurredAtDevice: new Date('2026-10-13T08:10:00.000Z'),
          countedFor: [{ roundId: 'round-1', windowIndex: 0, late: true }],
        },
      ]);

      const request = createSampleRequest({ occurredAtDevice: '2026-10-13T08:12:00.000Z' });

      const result = await service.processRecord(request, guardUser);

      expect(result).toEqual({
        result: 'not_generated',
        recordId: request.recordId,
        cause: 'too_soon',
        retryAfterUtc: '2026-10-13T09:10:00.000Z',
      });
      expect(checkpointRecordCreate).not.toHaveBeenCalled();
    });
  });

  describe('Gancho de evaluación de marcas (HU-15)', () => {
    it('llama al evaluador de marcas al guardar un registro válido', async () => {
      const request = createSampleRequest();
      const result = await service.processRecord(request, guardUser);

      expect(result.result).toBe('recorded');
      expect(checkpointRecordCreate).toHaveBeenCalled();
      expect(evaluateRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          recordId: request.recordId,
          shiftId: request.shiftId,
        }),
      );
    });

    it('si el evaluador de marcas lanza un error, el registro se guarda igual sin fallar (CA5)', async () => {
      evaluateRecord.mockRejectedValue(new Error('Fallo simulado en evaluador'));
      const request = createSampleRequest();

      const result = await service.processRecord(request, guardUser);

      expect(result.result).toBe('recorded');
      expect(checkpointRecordCreate).toHaveBeenCalled();
    });
  });
  it('excludes invalidated records from imputation history', async () => {
    await service.processRecord(createSampleRequest(), guardUser);
    expect(checkpointRecordFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { shiftId: 'shift-1', invalidatedAt: null },
      }),
    );
  });

  it('does not pollute batch history when persistence fails', async () => {
    const previousRecords: {
      checkpointId: string;
      occurredAtUtc: string;
      countedFor: { roundId: string; windowIndex: number }[];
    }[] = [];
    checkpointRecordCreate.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(
      service.processRecord(createSampleRequest(), guardUser, { previousRecords }),
    ).rejects.toThrow('database unavailable');
    expect(previousRecords).toEqual([]);
  });

  it.each([
    ['2026-10-13T09:30:00.000Z', true],
    ['2026-10-13T10:30:00.000Z', false],
  ])(
    'accepts the outgoing credential assignment at %s after administrative coverage',
    async (occurredAtDevice, countsForCompliance) => {
      shiftFindFirst.mockResolvedValue({
        id: 'shift-1',
        companyId: 'company-1',
        siteId: 'site-1',
        status: 'scheduled',
        closedBy: null,
        closedAt: null,
        events: [{ type: 'admin_close', occurredAt: new Date('2026-10-13T10:00:00.000Z') }],
        assignments: [
          {
            id: 'old-assignment',
            guardId: 'guard-1',
            startsAt: new Date('2026-10-13T08:00:00Z'),
            endsAt: new Date('2026-10-13T16:00:00Z'),
          },
        ],
      });
      const result = await service.processRecord(
        createSampleRequest({ occurredAtDevice }),
        guardUser,
        { credentialAssignmentId: 'old-assignment' },
      );
      expect(result.result).toBe('recorded');
      expect((checkpointRecordCreate.mock.calls as unknown[][])[0]?.[0]).toMatchObject({
        data: { assignmentId: 'old-assignment', countsForCompliance },
      });
      expect((shiftFindFirst.mock.calls as unknown[][])[0]?.[0]).toMatchObject({
        include: { assignments: { where: { id: 'old-assignment', guardId: 'guard-1' } } },
      });
    },
  );
  it.each(['2026-10-13T07:59:59.000Z', '2026-10-13T16:00:01.000Z'])(
    'rejects a credential record outside its assignment at %s',
    async (occurredAtDevice) => {
      await expect(
        service.processRecord(createSampleRequest({ occurredAtDevice }), guardUser, {
          credentialAssignmentId: 'assign-1',
        }),
      ).rejects.toThrow(ConflictException);
      expect(checkpointRecordCreate).not.toHaveBeenCalled();
    },
  );

  it('imputes against the original assignment start snapshot after a replacement starts', async () => {
    const original = (await getShiftOfflineData()) as ShiftOfflineData;
    original.shift = {
      id: 'shift-1',
      siteId: 'site-1',
      siteName: 'Predio',
      startsAt: '2026-10-13T08:00:00.000Z',
      endsAt: '2026-10-13T16:00:00.000Z',
      timezone: 'UTC',
      assignmentId: 'assign-1',
    };
    original.serverTime = { serverNowUtc: '2026-10-13T08:00:00.000Z' };
    original.rounds = [
      {
        roundId: 'round-1',
        roundVersionId: 'old-version',
        name: 'Ronda',
        checkpointIds: ['cp-1'],
        frequencyMinutes: 120,
        graceMinutes: 15,
        windowStartLocal: '08:00',
        windowEndLocal: '16:00',
      },
    ];
    original.checkpoints = [
      { id: 'cp-1', name: 'Punto 1', qrVersion: 1, nfcUid: null, isIndoor: false },
    ];
    const shift = (await shiftFindFirst()) as NonNullable<CheckpointRecordBatchContext['shift']>;
    shift.events = [
      { type: 'start', occurredAt: new Date('2026-10-13T08:00:00Z'), response: { data: original } },
    ];
    getShiftOfflineData.mockResolvedValue({ ...original, windows: [] });
    expect(
      await service.processRecord(createSampleRequest(), guardUser, {
        credentialAssignmentId: 'assign-1',
        shift,
      }),
    ).toMatchObject({
      result: 'recorded',
      countedFor: [{ roundId: 'round-1', windowIndex: 0, late: false }],
    });
  });

  describe('ramas de cierre administrativo, NFC y carreras de persistencia', () => {
    const duplicateError = () =>
      new Prisma.PrismaClientKnownRequestError('duplicado', {
        code: 'P2002',
        clientVersion: '7.0.0',
      });
    const storedRecord = (requestHash: string) => ({
      recordId: '11111111-1111-4111-8111-111111111111',
      checkpointId: 'cp-1',
      countedFor: [{ roundId: 'round-1', windowIndex: 0, late: false }],
      outOfWindow: false,
      requestHash,
    });
    const secureTag = {
      status: 'active',
      kind: 'secure',
      checkpoint: { id: 'cp-1', siteId: 'site-1', status: 'active' },
    };
    const nfcRequest = (overrides: Partial<CheckpointRecordRequest> = {}) =>
      createSampleRequest({ method: 'nfc', scannedValue: '04:A1:B2:C3:D4:E5:F6', ...overrides });
    const outOfWindowNfcRequest = () =>
      nfcRequest({ occurredAtDevice: '2026-10-13T07:00:00.000Z' });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('cierre administrativo sin fecha guardada: un evento anterior a la recepción cuenta para cumplimiento', async () => {
      const base = (await shiftFindFirst()) as Record<string, unknown>;
      shiftFindFirst.mockResolvedValueOnce({
        ...base,
        status: 'closed',
        closedBy: 'admin',
        closedAt: null,
      });

      const result = await service.processRecord(createSampleRequest(), guardUser);

      expect(result).toMatchObject({ result: 'recorded', checkpointId: 'cp-1' });
      const [call] = checkpointRecordCreate.mock.calls[0] as [{ data: Record<string, unknown> }];
      expect(call).toMatchObject({
        data: expect.objectContaining({ countsForCompliance: true }) as unknown,
      });
    });

    it('cierre administrativo sin evento ni fecha registra fuera de cumplimiento un evento posterior a la recepción', async () => {
      const base = (await shiftFindFirst()) as Record<string, unknown>;
      shiftFindFirst.mockResolvedValueOnce({
        ...base,
        status: 'closed',
        closedBy: 'admin',
        closedAt: null,
      });
      const request = createSampleRequest({ occurredAtDevice: '2026-10-13T11:00:00.000Z' });

      await service.processRecord(request, guardUser);

      const [call] = checkpointRecordCreate.mock.calls[0] as [{ data: Record<string, unknown> }];
      expect(call).toMatchObject({
        data: expect.objectContaining({ countsForCompliance: false }) as unknown,
      });
    });

    it('rechaza con motivo unknown_checkpoint cuando el QR no encuentra el punto', async () => {
      verifyQrPayload.mockResolvedValueOnce({ valid: false, reason: 'not_found' });

      const result = await service.processRecord(createSampleRequest(), guardUser);

      expect(result).toEqual({
        result: 'rejected',
        recordId: '11111111-1111-4111-8111-111111111111',
        reason: 'unknown_checkpoint',
      });
    });

    it.each([
      [
        'removed',
        {
          status: 'removed',
          kind: 'basic',
          checkpoint: { id: 'cp-1', siteId: 'site-1', status: 'active' },
        },
      ],
      [
        'checkpoint inactivo',
        {
          status: 'active',
          kind: 'basic',
          checkpoint: { id: 'cp-1', siteId: 'site-1', status: 'inactive' },
        },
      ],
    ])('rechaza con tag_not_associated si la etiqueta NFC está %s', async (_label, tag) => {
      nfcTagFindFirst.mockResolvedValueOnce(tag);

      const result = await service.processRecord(nfcRequest(), guardUser);

      expect(result).toMatchObject({ result: 'rejected', reason: 'tag_not_associated' });
    });

    it('cuenta como lectura normal una etiqueta NFC segura dentro de ventana', async () => {
      nfcTagFindFirst.mockResolvedValueOnce(secureTag);

      const result = await service.processRecord(nfcRequest(), guardUser);

      expect(result).toMatchObject({
        result: 'recorded',
        checkpointId: 'cp-1',
        outOfWindow: false,
      });
    });

    it('registra fuera de ventana una etiqueta NFC segura fuera de horario', async () => {
      nfcTagFindFirst.mockResolvedValueOnce(secureTag);

      const result = await service.processRecord(
        nfcRequest({ occurredAtDevice: '2026-10-13T07:00:00.000Z' }),
        guardUser,
      );

      expect(result).toEqual({
        result: 'recorded',
        recordId: '11111111-1111-4111-8111-111111111111',
        checkpointId: 'cp-1',
        countedFor: [],
        outOfWindow: true,
      });
    });

    it('un escaneo NFC seguro ya contado en la ventana se guarda igual como fuera de ventana', async () => {
      nfcTagFindFirst.mockResolvedValueOnce(secureTag);
      checkpointRecordFindMany.mockResolvedValueOnce([
        {
          checkpointId: 'cp-1',
          occurredAtDevice: new Date('2026-10-13T08:15:00.000Z'),
          trustedAt: null,
          countedFor: [{ roundId: 'round-1', windowIndex: 0 }],
        },
      ]);

      const result = await service.processRecord(nfcRequest(), guardUser);

      expect(result).toEqual({
        result: 'recorded',
        recordId: '11111111-1111-4111-8111-111111111111',
        checkpointId: 'cp-1',
        countedFor: [],
        outOfWindow: true,
      });
      const [call] = checkpointRecordCreate.mock.calls[0] as [{ data: Record<string, unknown> }];
      expect(call).toMatchObject({
        data: expect.objectContaining({ outOfWindow: true, countedFor: [] }) as unknown,
      });
    });

    it('tolera una fila previa sin countedFor válido al imputar desde la base', async () => {
      checkpointRecordFindMany.mockResolvedValueOnce([
        {
          checkpointId: 'cp-1',
          occurredAtDevice: new Date('2026-10-13T08:30:00.000Z'),
          trustedAt: null,
          countedFor: null,
        },
      ]);

      const result = await service.processRecord(createSampleRequest(), guardUser);

      expect(result).toMatchObject({ result: 'recorded' });
    });

    it('registra el fallo de marcas aunque el error no sea una instancia de Error', async () => {
      const logError = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      evaluateRecord.mockRejectedValueOnce('motor caído');

      const result = await service.processRecord(createSampleRequest(), guardUser);

      expect(result).toMatchObject({ result: 'recorded' });
      expect(evaluateRecord).toHaveBeenCalledTimes(1);
      expect(logError).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'checkpoint_record.marcas_evaluation_failed',
          error: 'motor caído',
        }),
      );
    });

    it('registra el fallo de marcas en un registro fuera de ventana aunque el error no sea Error', async () => {
      const logError = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      nfcTagFindFirst.mockResolvedValueOnce(secureTag);
      evaluateRecord.mockRejectedValueOnce({ code: 'X' });

      const result = await service.processRecord(outOfWindowNfcRequest(), guardUser);

      expect(result).toMatchObject({ result: 'recorded', outOfWindow: true });
      expect(logError).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'checkpoint_record.marcas_evaluation_failed',
          error: '[object Object]',
        }),
      );
    });

    const sampleRecordId = '11111111-1111-4111-8111-111111111111';

    it.each([
      {
        label: 'intento inválido',
        arrange: () => {
          const request = createSampleRequest();
          verifyQrPayload.mockResolvedValueOnce({ valid: false, reason: 'signature' });
          invalidScanAttemptFindUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({
            recordId: request.recordId,
            reason: 'signature',
            requestHash: computeRequestHash(request),
          });
          invalidScanAttemptCreate.mockRejectedValueOnce(duplicateError());
          return request;
        },
        expected: { result: 'rejected', recordId: sampleRecordId, reason: 'signature' },
      },
      {
        label: 'registro contado',
        arrange: () => {
          const request = createSampleRequest();
          checkpointRecordFindUnique
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(storedRecord(computeRequestHash(request)));
          checkpointRecordCreate.mockRejectedValueOnce(duplicateError());
          return request;
        },
        expected: {
          result: 'recorded',
          recordId: sampleRecordId,
          checkpointId: 'cp-1',
          countedFor: [{ roundId: 'round-1', windowIndex: 0, late: false }],
          outOfWindow: false,
        },
      },
      {
        label: 'registro fuera de ventana',
        arrange: () => {
          const request = createSampleRequest({ occurredAtDevice: '2026-10-13T07:00:00.000Z' });
          checkpointRecordFindUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({
            ...storedRecord(computeRequestHash(request)),
            outOfWindow: true,
            countedFor: [],
          });
          checkpointRecordCreate.mockRejectedValueOnce(duplicateError());
          return request;
        },
        expected: {
          result: 'recorded',
          recordId: sampleRecordId,
          checkpointId: 'cp-1',
          countedFor: [],
          outOfWindow: true,
        },
      },
    ])(
      'si un $label ya fue guardado con el mismo payload por otra solicitud, devuelve esa respuesta',
      async ({ arrange, expected }) => {
        const request = arrange();

        await expect(service.processRecord(request, guardUser)).resolves.toEqual(expected);
      },
    );

    it.each([
      {
        label: 'intento inválido con otro payload',
        arrange: () => {
          verifyQrPayload.mockResolvedValueOnce({ valid: false, reason: 'signature' });
          invalidScanAttemptFindUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({
            recordId: 'x',
            reason: 'signature',
            requestHash: 'otro-hash',
          });
          invalidScanAttemptCreate.mockRejectedValueOnce(duplicateError());
          return createSampleRequest();
        },
      },
      {
        label: 'intento inválido que ya no existe al releerlo',
        arrange: () => {
          verifyQrPayload.mockResolvedValueOnce({ valid: false, reason: 'signature' });
          invalidScanAttemptFindUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
          invalidScanAttemptCreate.mockRejectedValueOnce(duplicateError());
          return createSampleRequest();
        },
      },
      {
        label: 'registro contado con otro payload',
        arrange: () => {
          checkpointRecordFindUnique
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(storedRecord('otro-hash'));
          checkpointRecordCreate.mockRejectedValueOnce(duplicateError());
          return createSampleRequest();
        },
      },
      {
        label: 'registro fuera de ventana con otro payload',
        arrange: () => {
          nfcTagFindFirst.mockResolvedValueOnce(secureTag);
          checkpointRecordFindUnique
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(storedRecord('otro-hash'));
          checkpointRecordCreate.mockRejectedValueOnce(duplicateError());
          return outOfWindowNfcRequest();
        },
      },
      {
        label: 'registro fuera de ventana que ya no existe al releerlo',
        arrange: () => {
          nfcTagFindFirst.mockResolvedValueOnce(secureTag);
          checkpointRecordFindUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
          checkpointRecordCreate.mockRejectedValueOnce(duplicateError());
          return outOfWindowNfcRequest();
        },
      },
    ])('si el duplicado de un $label responde conflicto', async ({ arrange }) => {
      const request = arrange();

      await expect(service.processRecord(request, guardUser)).rejects.toMatchObject({
        response: { code: CHECKPOINT_RECORD_ERROR_CODES.recordIdConflict },
      });
    });

    it.each([
      {
        label: 'intento inválido',
        arrange: () => {
          verifyQrPayload.mockResolvedValueOnce({ valid: false, reason: 'malformed' });
          invalidScanAttemptCreate.mockRejectedValueOnce(new Error('disco lleno'));
          return createSampleRequest();
        },
        message: 'disco lleno',
      },
      {
        label: 'registro contado',
        arrange: () => {
          checkpointRecordCreate.mockRejectedValueOnce(new Error('sin conexión'));
          return createSampleRequest();
        },
        message: 'sin conexión',
      },
      {
        label: 'registro fuera de ventana',
        arrange: () => {
          nfcTagFindFirst.mockResolvedValueOnce(secureTag);
          checkpointRecordCreate.mockRejectedValueOnce(new Error('tabla bloqueada'));
          return outOfWindowNfcRequest();
        },
        message: 'tabla bloqueada',
      },
    ])('propaga errores ajenos al duplicado al guardar un $label', async ({ arrange, message }) => {
      const request = arrange();

      await expect(service.processRecord(request, guardUser)).rejects.toThrow(message);
    });
  });
});
