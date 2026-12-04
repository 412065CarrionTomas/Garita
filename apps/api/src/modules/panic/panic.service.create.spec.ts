import { ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import type { CreatePanicAlertRequest } from '@garita/shared';
import type { PrismaService } from '../prisma/prisma.service';
import type { ShiftCredentialPayload } from '../sync/shift-credential.service';
import { PanicService, type SmsPanicOrigin } from './panic.service';

const now = new Date('2035-01-01T12:00:00Z');
const alertId = 'a1234567-0000-4000-8000-000000000001';
const request = {
  alertId,
  shiftId: 'shift',
  occurredAtDevice: '2035-01-01T11:59:00.000Z',
  location: {
    status: 'ok',
    latitude: -31,
    longitude: -64,
    accuracyMeters: 10,
    simulation: 'unavailable',
    takenAt: now.toISOString(),
  },
} as CreatePanicAlertRequest;
const credential = {
  companyId: 'company',
  shiftId: 'shift',
  assignmentId: 'assignment',
  userId: 'guard',
} as ShiftCredentialPayload;
const sms: SmsPanicOrigin = {
  inboundId: 'inbound-1',
  shortId: 'B7654321',
  unverified: false,
  phoneMismatch: false,
  receivedAt: now,
};

const storedAlert = (overrides: Record<string, unknown> = {}) => ({
  id: 'existing-alert',
  status: 'active',
  receivedAt: now,
  confirmedAt: null,
  siteId: 'site',
  shortId: 'B7654321',
  unverified: false,
  phoneMismatch: false,
  companyId: 'company',
  shiftId: 'shift',
  assignmentId: 'assignment',
  guardId: 'guard',
  activationCount: 1,
  ...overrides,
});

function setupCreate(
  options: {
    linked?: { alertId: string | null };
    existingBySms?: Record<string, unknown> | null;
    smsTwin?: Record<string, unknown> | null;
    duplicate?: Record<string, unknown> | null;
    repeated?: { alert: Record<string, unknown> } | null;
    shift?: { assignments: unknown[]; status?: string } | null;
    active?: Record<string, unknown> | null;
    notifyFails?: boolean;
  } = {},
) {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    smsInbound: {
      findUniqueOrThrow: jest
        .fn()
        .mockResolvedValue({ id: 'inbound-1', alertId: null, ...options.linked }),
      update: jest.fn().mockResolvedValue({}),
    },
    panicAlert: {
      // Cada findFirst tiene una forma propia: OR (SMS repetido), channel (gemelo SMS)
      // y status (alerta activa del turno). Sin discriminar, el gemelo devolvía la activa.
      findFirst: jest.fn((args: { where: Record<string, unknown> }) => {
        if ('OR' in args.where) return Promise.resolve(options.existingBySms ?? null);
        if ('channel' in args.where) return Promise.resolve(options.smsTwin ?? null);
        return Promise.resolve(options.active ?? null);
      }),
      findUnique: jest.fn().mockResolvedValue(options.duplicate ?? null),
      findUniqueOrThrow: jest.fn().mockResolvedValue(storedAlert({ id: 'linked-alert' })),
      create: jest.fn().mockResolvedValue(storedAlert({ id: alertId })),
      update: jest.fn().mockResolvedValue(storedAlert({ id: alertId, activationCount: 2 })),
    },
    panicAlertEvent: { findUnique: jest.fn().mockResolvedValue(options.repeated ?? null) },
    shift: {
      findFirst: jest.fn().mockResolvedValue(
        options.shift === undefined
          ? {
              id: 'shift',
              status: 'in_progress',
              siteId: 'site',
              site: { name: 'Predio Norte' },
              assignments: [{ id: 'assignment' }],
            }
          : options.shift,
      ),
    },
  };
  const prisma = {
    systemPrisma: {
      $transaction: async (work: (client: typeof tx) => Promise<unknown>) => work(tx),
    },
  } as unknown as PrismaService;
  const notifications = {
    notifySiteStaff: options.notifyFails
      ? jest.fn().mockRejectedValue(new Error('push caído'))
      : jest.fn().mockResolvedValue(undefined),
  };
  const realtime = { emitToSite: jest.fn() };
  const jobs = { schedule: jest.fn().mockResolvedValue(undefined) };
  const service = new PanicService(
    prisma,
    { now: () => now },
    notifications as never,
    realtime as never,
    jobs as never,
  );
  return { service, tx, notifications, realtime, jobs };
}

describe('PanicService.create, ramas de alta y verificación', () => {
  afterEach(() => jest.restoreAllMocks());

  it('un SMS ya enlazado a una alerta devuelve esa alerta sin crear otra', async () => {
    const { service, tx } = setupCreate({ linked: { alertId: 'linked-alert' } });

    const result = await service.create(request, credential, sms);

    expect(result).toMatchObject({ alertId: 'linked-alert' });
    expect(tx.panicAlert.create).not.toHaveBeenCalled();
  });

  it('un SMS que repite una alerta existente la enlaza y marca el teléfono distinto', async () => {
    const existing = storedAlert({ phoneMismatch: false });
    const { service, tx } = setupCreate({ existingBySms: existing });

    await service.create(request, credential, { ...sms, phoneMismatch: true });

    expect(tx.panicAlert.update).toHaveBeenCalledWith({
      where: { id: 'existing-alert' },
      data: { phoneMismatch: true },
    });
    expect(tx.smsInbound.update).toHaveBeenCalledWith({
      where: { id: 'inbound-1' },
      data: { alertId: 'existing-alert', processedAt: now },
    });
    expect(tx.panicAlert.create).not.toHaveBeenCalled();
  });

  it('un SMS repetido de una alerta que ya tenía el teléfono distinto no lo vuelve a escribir', async () => {
    const existing = storedAlert({ phoneMismatch: true });
    const { service, tx } = setupCreate({ existingBySms: existing });

    await service.create(request, credential, { ...sms, phoneMismatch: true });

    expect(tx.panicAlert.update).not.toHaveBeenCalled();
  });

  it('una alerta duplicada de otro vigilador no se devuelve', async () => {
    const { service } = setupCreate({ duplicate: storedAlert({ guardId: 'otro' }) });

    await expect(service.create(request, credential)).rejects.toThrow(NotFoundException);
  });

  it('una alerta duplicada del mismo vigilador se devuelve sin duplicar', async () => {
    const { service, tx } = setupCreate({ duplicate: storedAlert({ id: alertId }) });

    await expect(service.create(request, credential)).resolves.toMatchObject({ alertId });
    expect(tx.panicAlert.create).not.toHaveBeenCalled();
  });

  it('una activación repetida de otro turno no se devuelve', async () => {
    const { service } = setupCreate({
      repeated: { alert: storedAlert({ shiftId: 'otro-turno' }) },
    });

    await expect(service.create(request, credential)).rejects.toThrow(NotFoundException);
  });

  it('una activación repetida del mismo vigilador se devuelve sin duplicar', async () => {
    const { service, tx } = setupCreate({ repeated: { alert: storedAlert() } });

    await service.create(request, credential);

    expect(tx.panicAlert.create).not.toHaveBeenCalled();
  });

  it('un turno sin asignación vigente del vigilador no genera alerta', async () => {
    const { service, tx } = setupCreate({ shift: { assignments: [] } });

    await expect(service.create(request, credential)).rejects.toThrow(ForbiddenException);
    expect(tx.panicAlert.create).not.toHaveBeenCalled();
  });

  it('un SMS que verifica una alerta manual le agrega el código y la marca verificada', async () => {
    const manual = storedAlert({ unverified: true, shortId: null });
    const { service, tx } = setupCreate({ active: manual });

    await service.create(request, credential, { ...sms, phoneMismatch: true });

    expect(tx.panicAlert.update).toHaveBeenCalledWith({
      where: { id: 'existing-alert' },
      data: { shortId: 'B7654321', unverified: false, phoneMismatch: true },
    });
  });

  it('un SMS sin código ni mismatch sobre una alerta activa solo la enlaza', async () => {
    const { service, tx } = setupCreate({ active: storedAlert() });

    await service.create(request, credential, { ...sms, shortId: null });

    expect(tx.panicAlert.update).not.toHaveBeenCalled();
    expect(tx.smsInbound.update).toHaveBeenCalledWith({
      where: { id: 'inbound-1' },
      data: { alertId: 'existing-alert', processedAt: now },
    });
  });

  it('una activación por internet sobre una alerta activa suma la activación', async () => {
    const { service, tx, notifications } = setupCreate({ active: storedAlert() });

    await service.create(request, credential);

    expect(tx.panicAlert.update).toHaveBeenCalledWith({
      where: { id: 'existing-alert' },
      data: expect.objectContaining({
        activationCount: { increment: 1 },
        events: { create: expect.objectContaining({ type: 'activation' }) as unknown },
      }) as unknown,
    });
    expect(notifications.notifySiteStaff).toHaveBeenCalledTimes(1);
  });

  it('una alerta nueva usa la hora confiable del reloj cuando la hay', async () => {
    const { service, tx } = setupCreate();

    await service.create(
      {
        ...request,
        clock: {
          elapsedMs: 5000,
          bootId: 'boot-1',
          deviceTime: '2035-01-01T12:00:05.000Z',
          trustedAt: '2035-01-01T12:00:05.000Z',
          timeStatus: 'verified',
          referenceOffsetMs: 0,
        },
      },
      credential,
    );

    const data = (tx.panicAlert.create.mock.calls[0] as [{ data: { triggeredAt: Date } }])[0].data;
    expect(data.triggeredAt).toEqual(new Date('2035-01-01T12:00:05.000Z'));
  });

  it('si la entrega de la notificación falla, se registra sin cortar la alerta', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { service, jobs } = setupCreate({ notifyFails: true });

    await expect(service.create(request, credential)).resolves.toMatchObject({ alertId });

    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ event: 'panic.delivery_failed' }));
    expect(jobs.schedule).toHaveBeenCalledTimes(1);
  });
});
