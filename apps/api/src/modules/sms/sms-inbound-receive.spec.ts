import { ConflictException, Logger } from '@nestjs/common';
import { SmsInboundService, smsTriggeredAt } from './sms-inbound.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { PanicService } from '../panic/panic.service';

const NOW = new Date('2030-06-10T13:31:00Z');
const TZ = 'America/Argentina/Buenos_Aires';
const GUARD_PHONE = '+5493515200104';
const SMS_TEXT = 'GARITA PANICO 1A2B3C4D T:ABC123 10:30 -31.4,-64.2';

const shiftRow = (overrides: Record<string, unknown> = {}) => ({
  id: 'shift-1',
  companyId: 'c1',
  panicSmsCode: 'ABC123',
  company: { timezone: TZ },
  assignments: [
    {
      id: 'asg-1',
      guardId: 'g1',
      guard: { phone: GUARD_PHONE },
    },
  ],
  ...overrides,
});

const inboundRow = (overrides: Record<string, unknown> = {}) => ({
  id: 'inb-1',
  processedAt: null,
  alertId: null,
  text: SMS_TEXT,
  fromOriginal: GUARD_PHONE,
  gatewayReceivedAt: NOW,
  receivedAt: NOW,
  ...overrides,
});

function setup(
  options: { row?: Record<string, unknown>; shifts?: unknown[]; guards?: unknown[] } = {},
) {
  const db = {
    smsInbound: {
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest.fn().mockResolvedValue(inboundRow(options.row)),
      update: jest.fn().mockResolvedValue({}),
    },
    shift: { findMany: jest.fn().mockResolvedValue(options.shifts ?? [shiftRow()]) },
    user: { findMany: jest.fn().mockResolvedValue(options.guards ?? []) },
  };
  const panic = {
    create: jest.fn().mockResolvedValue({ id: 'alert-1' }),
    repairSmsDelivery: jest.fn().mockResolvedValue(undefined),
  };
  const service = new SmsInboundService(
    { systemPrisma: db } as unknown as PrismaService,
    panic as unknown as PanicService,
    { now: () => NOW },
  );
  const input = { id: 'msg-1', from: GUARD_PHONE, text: SMS_TEXT, receivedAt: NOW.toISOString() };
  return { db, panic, service, input };
}

describe('SmsInboundService.receive', () => {
  let loggerLog: jest.SpyInstance;
  let loggerWarn: jest.SpyInstance;
  let loggerError: jest.SpyInstance;

  beforeEach(() => {
    loggerLog = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    loggerWarn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    loggerError = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('un mensaje ya procesado sin alerta no vuelve a buscar turnos', async () => {
    const { db, panic, service, input } = setup({ row: { processedAt: NOW } });

    await service.receive(input);

    expect(db.shift.findMany).not.toHaveBeenCalled();
    expect(db.smsInbound.update).not.toHaveBeenCalled();
    expect(panic.create).not.toHaveBeenCalled();
  });

  it('un mensaje que ya generó alerta repara la entrega sin crear otra', async () => {
    const { db, panic, service, input } = setup({ row: { alertId: 'alert-1', processedAt: NOW } });

    await service.receive(input);

    expect(panic.repairSmsDelivery).toHaveBeenCalledWith('alert-1');
    expect(db.shift.findMany).not.toHaveBeenCalled();
    expect(panic.create).not.toHaveBeenCalled();
  });

  it('un código válido con ubicación crea la alerta con coordenadas y hora del SMS', async () => {
    const { db, panic, service, input } = setup();

    await service.receive(input);

    const [alert, , meta] = panic.create.mock.calls[0] as [
      { occurredAtDevice: string; location: unknown },
      unknown,
      unknown,
    ];
    expect(alert.location).toEqual({
      status: 'ok',
      latitude: -31.4,
      longitude: -64.2,
      accuracyMeters: null,
      simulation: 'unavailable',
      takenAt: null,
    });
    // 10:30 local del día de recepción (13:30 UTC), no 13:31 (recepción).
    expect(alert.occurredAtDevice).toBe('2030-06-10T13:30:00.000Z');
    expect(meta).toEqual({
      inboundId: 'inb-1',
      shortId: '1A2B3C4D',
      unverified: false,
      phoneMismatch: false,
      receivedAt: NOW,
    });
    expect(db.smsInbound.update).toHaveBeenCalledWith({
      where: { id: 'inb-1' },
      data: { result: 'valid', companyId: 'c1', shiftId: 'shift-1' },
    });
    expect(loggerWarn).not.toHaveBeenCalled();
  });

  it('un código válido sin ubicación registra la alerta como sin ubicación verificable', async () => {
    const { panic, service, input } = setup({
      row: { text: 'GARITA PANICO 1A2B3C4D T:ABC123 10:30 SIN-UBICACION' },
    });

    await service.receive({
      ...input,
      text: 'GARITA PANICO 1A2B3C4D T:ABC123 10:30 SIN-UBICACION',
    });

    const [alert] = panic.create.mock.calls[0] as [
      { location: { status: string; latitude: unknown } },
    ];
    expect(alert.location).toMatchObject({ status: 'unverifiable', latitude: null });
  });

  it('un SMS sin hora usa la recepción como instante del pánico', async () => {
    const text = 'GARITA PANICO 1A2B3C4D T:ABC123';
    const { db, panic, service, input } = setup({ row: { text } });

    await service.receive({ ...input, text });

    const [alert, , meta] = panic.create.mock.calls[0] as [
      { occurredAtDevice: string },
      unknown,
      { unverified: boolean },
    ];
    expect(alert.occurredAtDevice).toBe(NOW.toISOString());
    // Sin hora el texto no cumple el patrón de pánico: entra por el teléfono como no verificado.
    expect(meta).toMatchObject({ unverified: true });
    expect(db.smsInbound.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ result: 'unverified' }) as unknown,
      }),
    );
  });

  it('un teléfono que coincide con un único vigilador sin código queda no verificado y avisa', async () => {
    const text = 'auxilio por favor';
    const { db, panic, service, input } = setup({ row: { text } });

    await service.receive({ ...input, text });

    const [, , meta] = panic.create.mock.calls[0] as [
      unknown,
      unknown,
      { unverified: boolean; shortId: unknown },
    ];
    expect(meta).toMatchObject({ unverified: true, shortId: null });
    expect(db.smsInbound.update).toHaveBeenCalledWith({
      where: { id: 'inb-1' },
      data: { result: 'unverified', companyId: 'c1', shiftId: 'shift-1' },
    });
    expect(loggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'sms.authentication', result: 'unverified' }),
    );
  });

  it('sin código ni teléfono conocido se guarda como desconocido y, si un único cliente tiene ese teléfono, se asocia', async () => {
    const text = 'hola';
    const { db, panic, service, input } = setup({
      row: { text, fromOriginal: '+5493515999999' },
      shifts: [],
      guards: [
        { phone: null, companyId: 'c-otro' },
        { phone: '+5493515999999', companyId: 'c9' },
      ],
    });

    await service.receive({ ...input, from: '+5493515999999', text });

    expect(panic.create).not.toHaveBeenCalled();
    expect(db.smsInbound.update).toHaveBeenCalledWith({
      where: { id: 'inb-1' },
      data: { result: 'unknown', companyId: 'c9', shiftId: null, processedAt: NOW },
    });
    expect(loggerError).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'sms.authentication', result: 'unknown' }),
    );
  });

  it('si el teléfono pertenece a empresas distintas no asocia la empresa', async () => {
    const text = 'hola';
    const { db, service, input } = setup({
      row: { text, fromOriginal: '+5493515999999' },
      shifts: [],
      guards: [
        { phone: '+5493515999999', companyId: 'c1' },
        { phone: '+5493515999999', companyId: 'c2' },
      ],
    });

    await service.receive({ ...input, from: '+5493515999999', text });

    expect(db.smsInbound.update).toHaveBeenCalledWith({
      where: { id: 'inb-1' },
      data: { result: 'unknown', companyId: null, shiftId: null, processedAt: NOW },
    });
  });

  it('si los turnos ya identifican la empresa, no consulta vigiladores', async () => {
    // Dos asignaciones con el mismo teléfono en turnos de una misma empresa: ambiguo, pero de una sola empresa.
    const text = 'hola';
    const shifts = [
      shiftRow({
        id: 'shift-a',
        assignments: [{ id: 'a', guardId: 'g1', guard: { phone: GUARD_PHONE } }],
      }),
      shiftRow({
        id: 'shift-b',
        assignments: [{ id: 'b', guardId: 'g2', guard: { phone: GUARD_PHONE } }],
      }),
    ];
    const { db, service, input } = setup({ row: { text }, shifts });

    await service.receive({ ...input, text });

    expect(db.user.findMany).not.toHaveBeenCalled();
    expect(db.smsInbound.update).toHaveBeenCalledWith({
      where: { id: 'inb-1' },
      data: { result: 'unknown', companyId: 'c1', shiftId: null, processedAt: NOW },
    });
  });

  it('un turno sin vigilador asignado no genera candidatos y el turno usa la zona por defecto', async () => {
    const shifts = [
      shiftRow({
        company: { timezone: null },
        assignments: [
          { id: 'vacia', guardId: null, guard: null },
          { id: 'sin-guard', guardId: 'g1', guard: null },
          { id: 'ok', guardId: 'g1', guard: { phone: GUARD_PHONE } },
        ],
      }),
    ];
    const { panic, service, input } = setup({ shifts });

    await service.receive(input);

    const [alert, credential] = panic.create.mock.calls[0] as [
      { occurredAtDevice: string },
      { assignmentId: string },
    ];
    expect(credential.assignmentId).toBe('ok');
    // Sin zona del predio, se interpreta en Buenos Aires.
    expect(alert.occurredAtDevice).toBe('2030-06-10T13:30:00.000Z');
  });

  it('si el turno cerró entre la lectura y la alerta, se marca procesado y no se reintenta', async () => {
    const { db, panic, service, input } = setup();
    panic.create.mockRejectedValueOnce(new ConflictException('El turno no está en curso'));

    await expect(service.receive(input)).resolves.toBeUndefined();

    expect(db.smsInbound.update).toHaveBeenLastCalledWith({
      where: { id: 'inb-1' },
      data: { processedAt: NOW },
    });
    expect(loggerWarn).toHaveBeenCalledWith(expect.objectContaining({ event: 'sms.shift_closed' }));
    expect(loggerLog).not.toHaveBeenCalledWith(expect.objectContaining({ event: 'sms.processed' }));
  });

  it('un error distinto de conflicto se propaga para reintentar', async () => {
    const { panic, service, input } = setup();
    panic.create.mockRejectedValueOnce(new Error('base caída'));

    await expect(service.receive(input)).rejects.toThrow('base caída');
  });

  it('registra el procesamiento de un SMS válido', async () => {
    const { service, input } = setup();

    await service.receive(input);

    expect(loggerLog).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'sms.processed', inboundId: 'inb-1', result: 'valid' }),
    );
  });
});

describe('smsTriggeredAt', () => {
  const received = new Date('2030-06-10T13:31:00Z');

  it('sin hora devuelve la recepción', () => {
    expect(smsTriggeredAt(undefined, received, TZ)).toBe(received);
  });

  it('elige el día local más cercano a la recepción', () => {
    // 23:50 local del 9 (02:50Z del 10) queda cerca de la recepción de las 00:05 local del 10.
    const lateNight = new Date('2030-06-10T03:05:00Z');
    expect(smsTriggeredAt('23:50', lateNight, TZ).toISOString()).toBe('2030-06-10T02:50:00.000Z');
  });

  it('una hora sin minutos toma los minutos en cero', () => {
    expect(smsTriggeredAt('12', received, TZ).toISOString()).toBe('2030-06-10T15:00:00.000Z');
  });
});
