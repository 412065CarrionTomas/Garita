import { Logger } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { SuspensionService } from './suspension.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { MercadoPagoClient } from './mercadopago.client';
import type { GraceService } from './grace.service';
import type { GuardSelectionService } from './guard-selection';

function fixture(suspended = true) {
  const company = {
    id: 'company',
    accountStatus: suspended ? 'suspended' : 'active',
    suspensionReason: suspended ? 'grace_expired' : null,
    suspensionEffectsPending: true,
    suspendedAt: new Date('2030-12-08T23:59:00Z') as Date | null,
  };
  const subscription = {
    id: 'sub',
    companyId: 'company',
    mpPreapprovalId: 'mp',
    status: suspended ? 'authorized' : 'paused',
    suspensionPausedAt: suspended ? null : new Date('2030-12-08T23:59:00Z'),
    suspensionPlanId: null as string | null,
    nextChargeAt: new Date('2031-01-01T12:00:00Z') as Date | null,
    guardSelection: null,
  };
  const db = {
    company: {
      findUniqueOrThrow: jest.fn().mockResolvedValue(company),
      findMany: jest.fn().mockResolvedValue([{ id: 'company' }]),
      update: jest
        .fn()
        .mockImplementation(({ data }: { data: object }) =>
          Promise.resolve(Object.assign(company, data)),
        ),
    },
    subscription: {
      findFirst: jest.fn().mockResolvedValue(subscription),
      update: jest
        .fn()
        .mockImplementation(({ data }: { data: object }) =>
          Promise.resolve(Object.assign(subscription, data)),
        ),
    },
    shift: { updateMany: jest.fn() },
    shiftAssignment: { updateMany: jest.fn() },
    plan: {
      findUniqueOrThrow: jest
        .fn()
        .mockResolvedValue({ id: 'premium', monthlyPrice: new Prisma.Decimal('200') }),
    },
  };
  const remote = {
    id: 'mp',
    status: suspended ? 'authorized' : 'paused',
    next_payment_date: '2031-01-01T12:00:00Z',
  };
  const mp = {
    getPreapproval: jest.fn().mockImplementation(() => Promise.resolve({ ...remote })),
    setPreapprovalStatus: jest.fn().mockImplementation((_id: string, status: string) => {
      remote.status = status;
      return Promise.resolve({ ...remote });
    }),
    updatePreapprovalAmount: jest.fn().mockResolvedValue(undefined),
  };
  const selection = { apply: jest.fn().mockResolvedValue(null) };
  const systemPrisma = {
    ...db,
    $transaction: async (run: (tx: typeof db) => Promise<unknown>) => run(db),
  };
  const service = new SuspensionService(
    { systemPrisma } as unknown as PrismaService,
    mp as unknown as MercadoPagoClient,
    {} as GraceService,
    selection as unknown as GuardSelectionService,
    { now: () => new Date('2030-12-20T12:00:00Z') },
  );
  return { service, company, subscription, db, mp, remote, selection, systemPrisma };
}

describe('HU-43 suspension effects', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('pauses once and cancels only unstarted due shifts', async () => {
    const f = fixture();
    await f.service.reconcile('company');
    await f.service.reconcile('company');
    expect(f.mp.setPreapprovalStatus).toHaveBeenCalledTimes(1);
    expect(f.mp.setPreapprovalStatus).toHaveBeenCalledWith('mp', 'paused');
    expect(f.db.shift.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          companyId: 'company',
          startsAt: { lte: new Date('2030-12-20T12:00:00Z') },
          endsAt: { gt: new Date('2030-12-08T23:59:00Z') },
          startedAt: null,
          status: { in: ['scheduled', 'unassigned'] },
        },
      }),
    );
  });
  it('does not touch a cancellation already paused by HU-42', async () => {
    const f = fixture();
    f.company.suspensionReason = 'cancelled';
    await f.service.reconcile('company');
    expect(f.mp.setPreapprovalStatus).not.toHaveBeenCalled();
  });
  it('resumes and leaves our expected charge date untouched', async () => {
    const f = fixture(false);
    const expected = f.subscription.nextChargeAt;
    await f.service.reconcile('company');
    await f.service.reconcile('company');
    expect(f.mp.setPreapprovalStatus).toHaveBeenCalledTimes(1);
    expect(f.mp.setPreapprovalStatus).toHaveBeenCalledWith('mp', 'authorized');
    expect(f.subscription.nextChargeAt).toEqual(expected);
    expect(f.subscription.status).toBe('authorized');
  });
  it('logs both dates on mismatch without correcting Mercado Pago or disabling the account', async () => {
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const f = fixture(false);
    f.remote.next_payment_date = '2031-01-20T12:00:00Z';
    await f.service.reconcile('company');
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'subscription.next_payment_date_diff',
        expected: '2031-01-01T12:00:00.000Z',
        actual: '2031-01-20T12:00:00Z',
      }),
    );
    expect(f.company.accountStatus).toBe('active');
    // V9 H1: después de comparar, la fecha visible es la que informa Mercado Pago.
    expect(f.subscription.nextChargeAt?.toISOString()).toBe('2031-01-20T12:00:00.000Z');
  });
  it('keeps the durable marker on failure and retries the pause', async () => {
    const f = fixture();
    f.mp.setPreapprovalStatus.mockRejectedValueOnce(new Error('timeout'));
    await expect(f.service.reconcile('company')).rejects.toThrow('timeout');
    expect(f.company.suspensionEffectsPending).toBe(true);
    await f.service.reconcile('company');
    expect(f.subscription.status).toBe('paused');
  });
});

describe('HU-43 ramas de regularización, reanudación y barrido', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('regulariza sin cambiar de plan y sin guardias elegidas', async () => {
    const f = fixture();
    const retry = jest.fn().mockResolvedValue({ ok: true });
    const tenantDb = {
      company: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          accountStatus: 'suspended',
          suspensionReason: 'grace_expired',
          graceChargeId: 'gc-1',
        }),
      },
      subscription: {
        findFirstOrThrow: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      plan: { findFirstOrThrow: jest.fn() },
    };
    const service = new SuspensionService(
      { tenantPrisma: tenantDb, systemPrisma: f.systemPrisma } as unknown as PrismaService,
      {} as MercadoPagoClient,
      { retry } as unknown as GraceService,
      { validate: jest.fn() } as unknown as GuardSelectionService,
      { now: () => new Date('2030-12-20T12:00:00Z') },
    );

    await expect(service.pay({}, { companyId: 'company', userId: 'u' } as never)).resolves.toEqual({
      ok: true,
    });
    expect(tenantDb.plan.findFirstOrThrow).not.toHaveBeenCalled();
    expect(retry).toHaveBeenCalledWith('company');
  });

  describe('con plan elegido al regularizar', () => {
    const build = (validateResult: unknown, updateCount = 1) => {
      const f = fixture();
      const retry = jest.fn().mockResolvedValue({ ok: true });
      const validate = jest.fn().mockResolvedValue(validateResult);
      const tenantDb = {
        company: {
          findUniqueOrThrow: jest.fn().mockResolvedValue({
            accountStatus: 'suspended',
            suspensionReason: 'grace_expired',
            graceChargeId: 'gc-1',
          }),
        },
        subscription: {
          findFirstOrThrow: jest
            .fn()
            .mockResolvedValue({ id: 'sub', plan: { monthlyPrice: new Prisma.Decimal('100') } }),
          updateMany: jest.fn().mockResolvedValue({ count: updateCount }),
        },
        plan: {
          findFirstOrThrow: jest
            .fn()
            .mockImplementation(({ where }: { where: { id: string } }) =>
              Promise.resolve(
                where.id === 'premium'
                  ? { id: 'premium', monthlyPrice: new Prisma.Decimal('200'), maxGuards: 10 }
                  : { id: 'cheap', monthlyPrice: new Prisma.Decimal('50'), maxGuards: 2 },
              ),
            ),
        },
      };
      const service = new SuspensionService(
        { tenantPrisma: tenantDb, systemPrisma: f.db } as unknown as PrismaService,
        {} as MercadoPagoClient,
        { retry } as unknown as GraceService,
        { validate } as unknown as GuardSelectionService,
        { now: () => new Date('2030-12-20T12:00:00Z') },
      );
      return { service, tenantDb, retry, validate };
    };
    const user = { companyId: 'company', userId: 'user-1' } as never;

    it('rechaza elegir un plan más caro que el vigente', async () => {
      const { service, tenantDb } = build(null);

      await expect(service.pay({ planId: 'premium' }, user)).rejects.toThrow(
        'Para regularizar elegí tu plan actual o uno menor.',
      );
      expect(tenantDb.subscription.updateMany).not.toHaveBeenCalled();
    });

    it('guarda el plan elegido sin selección de guardias cuando no hace falta', async () => {
      const { service, tenantDb, retry } = build(null);

      await service.pay({ planId: 'cheap' }, user);

      expect(tenantDb.subscription.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { suspensionPlanId: 'cheap', guardSelection: Prisma.DbNull },
        }),
      );
      expect(retry).toHaveBeenCalledWith('company');
    });

    it('guarda la selección de guardias validada junto al plan elegido', async () => {
      const selection = { guards: ['g1'] };
      const { service, tenantDb } = build(selection);

      await service.pay({ planId: 'cheap', guardSelection: { guards: ['g1'] } } as never, user);

      expect(tenantDb.subscription.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: { suspensionPlanId: 'cheap', guardSelection: selection } }),
      );
    });

    it('si la cuenta cambió de estado mientras tanto, pide actualizar la suscripción', async () => {
      const { service } = build(null, 0);

      await expect(service.pay({ planId: 'cheap' }, user)).rejects.toThrow(
        'La cuenta ya cambió de estado',
      );
    });
  });

  it('el barrido reporta los fallos que no son Error sin cortar a las demás empresas', async () => {
    const f = fixture();
    f.db.company.findMany.mockResolvedValueOnce([{ id: 'company-1' }, { id: 'company-2' }]);
    f.mp.getPreapproval.mockRejectedValueOnce('MP caído');
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    await expect(f.service.sweep()).rejects.toThrow('No se pudieron aplicar todos los efectos');
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'subscription.suspension.failed', error: 'unknown' }),
    );
    // La segunda empresa se procesa igual: recién ahí se pausa la suscripción.
    expect(f.mp.getPreapproval).toHaveBeenCalledTimes(2);
    expect(f.mp.setPreapprovalStatus).toHaveBeenCalledTimes(1);
  });

  it('el barrido sin fallos termina sin error', async () => {
    const f = fixture();

    await expect(f.service.sweep()).resolves.toBeUndefined();
  });

  it('sin fecha de fin de suspensión usa el momento actual para cancelar los turnos sin iniciar', async () => {
    const f = fixture();
    f.company.suspendedAt = null;

    await f.service.reconcile('company');

    expect(f.db.shift.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          endsAt: { gt: new Date('2030-12-20T12:00:00Z') },
        }) as unknown,
      }),
    );
  });

  it('si Mercado Pago ya informa la suscripción pausada, no vuelve a pausarla', async () => {
    const f = fixture();
    f.mp.getPreapproval.mockResolvedValueOnce({ id: 'mp', status: 'paused' });

    await f.service.reconcile('company');

    expect(f.mp.setPreapprovalStatus).not.toHaveBeenCalled();
    expect(f.db.subscription.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'paused' }) as unknown }),
    );
  });

  it('al reanudar un plan elegido al regularizar, cambia el importe y el plan', async () => {
    const f = fixture(false);
    f.subscription.suspensionPlanId = 'premium';
    f.mp.getPreapproval.mockResolvedValueOnce({
      id: 'mp',
      status: 'authorized',
      next_payment_date: '2031-01-01T12:00:00Z',
    });

    await f.service.reconcile('company');

    expect(f.mp.updatePreapprovalAmount).toHaveBeenCalledWith('mp', '200.00');
    expect(f.db.subscription.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ planId: 'premium' }) as unknown }),
    );
    expect(f.mp.setPreapprovalStatus).not.toHaveBeenCalled();
  });

  it('al reanudar sin fecha de próximo cobro informada registra la diferencia y no cambia la fecha local', async () => {
    const f = fixture(false);
    f.mp.getPreapproval.mockResolvedValueOnce({ id: 'mp', status: 'authorized' });
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    await f.service.reconcile('company');

    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'subscription.next_payment_date_diff',
        expected: '2031-01-01T12:00:00.000Z',
        actual: null,
      }),
    );
    expect(f.subscription.nextChargeAt).toEqual(new Date('2031-01-01T12:00:00Z'));
  });

  it('una suscripción ya pendiente de efectos con selección de guardias se entrega al selector sin reanudar', async () => {
    const f = fixture(false);
    f.company.suspensionEffectsPending = true;
    f.subscription.status = 'authorized';
    f.subscription.suspensionPausedAt = null;
    f.subscription.guardSelection = { guards: ['g1'] } as never;

    await f.service.reconcile('company');

    expect(f.selection.apply).toHaveBeenCalledWith('sub', 'company', { guards: ['g1'] });
    expect(f.db.company.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { suspensionEffectsPending: false } }),
    );
  });
});
