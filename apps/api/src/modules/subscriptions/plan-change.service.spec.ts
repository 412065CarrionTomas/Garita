import { BadRequestException, ConflictException, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import type { MercadoPagoClient } from './mercadopago.client';
import type { GuardSelectionService } from './guard-selection';
import { PlanChangeService } from './plan-change.service';

const NOW = new Date('2026-11-15T12:00:00.000Z');
const DAY = 86_400_000;
const TZ = 'America/Argentina/Buenos_Aires';
const basic = {
  id: 'basic',
  name: 'Básico',
  monthlyPrice: new Prisma.Decimal('100.00'),
  maxGuards: 5,
  active: true,
};
const premium = {
  id: 'premium',
  name: 'Premium',
  monthlyPrice: new Prisma.Decimal('200.00'),
  maxGuards: 10,
  active: true,
};
const cheap = {
  id: 'cheap',
  name: 'Mínimo',
  monthlyPrice: new Prisma.Decimal('50.00'),
  maxGuards: 2,
  active: true,
};
const plans: Record<string, typeof basic> = { basic, premium, cheap };

type Row = Record<string, unknown>;

function subscriptionRow(overrides: Row = {}): Row {
  return {
    id: 'sub-1',
    companyId: 'co-1',
    planId: 'basic',
    plan: basic,
    pendingPlanId: null,
    pendingPlan: null,
    pendingPlanAt: null,
    pendingPlanAdminId: null,
    pendingGuardSelection: null,
    status: 'authorized',
    cancelAt: null,
    mpPreapprovalId: 'mp-1',
    nextChargeAt: new Date(NOW.getTime() + 10 * DAY),
    startsAt: new Date('2026-10-01T00:00:00.000Z'),
    guardSelection: null,
    company: { accountStatus: 'active', timezone: TZ },
    ...overrides,
  };
}

function makeTenantDb(options: { current?: Row | null; charge?: Row | null; pending?: number }) {
  const db = {
    plan: {
      findFirst: jest.fn(({ where }: { where: { id: string } }) =>
        Promise.resolve(plans[where.id] ?? null),
      ),
      findUniqueOrThrow: jest.fn(({ where }: { where: { id: string } }) =>
        Promise.resolve(plans[where.id]),
      ),
    },
    subscription: {
      findFirst: jest
        .fn()
        .mockResolvedValue(options.current === undefined ? subscriptionRow() : options.current),
      update: jest.fn().mockResolvedValue({}),
    },
    subscriptionCharge: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          options.charge === undefined
            ? { chargedAt: new Date(NOW.getTime() - 5 * DAY) }
            : options.charge,
        ),
    },
    planChangePayment: {
      count: jest.fn().mockResolvedValue(options.pending ?? 0),
      create: jest.fn().mockResolvedValue({
        id: 'pay-1',
        amount: new Prisma.Decimal('40.00'),
        expiresAt: new Date(NOW.getTime() + DAY),
      }),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    subscriptionChange: {
      create: jest.fn().mockResolvedValue({}),
      findMany: jest.fn().mockResolvedValue([]),
    },
    company: { update: jest.fn().mockResolvedValue({}) },
    $transaction: jest.fn(),
  };
  db.$transaction.mockImplementation((run: (tx: typeof db) => Promise<unknown>) => run(db));
  return db;
}

function makeSystemDb() {
  const db = {
    planChangePayment: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ id: 'pay-1', companyId: 'co-1', subscriptionId: 'sub-1' }),
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        id: 'pay-1',
        companyId: 'co-1',
        subscriptionId: 'sub-1',
        status: 'pending',
        amount: new Prisma.Decimal('40.00'),
        previousPlanId: 'basic',
        newPlanId: 'premium',
        adminId: 'admin-1',
        createdAt: NOW,
      }),
      count: jest.fn().mockResolvedValue(0),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    subscription: {
      findUnique: jest.fn().mockResolvedValue(null),
      findUniqueOrThrow: jest.fn().mockResolvedValue(subscriptionRow()),
      update: jest.fn().mockResolvedValue({}),
    },
    subscriptionChange: { create: jest.fn().mockResolvedValue({}) },
    company: { update: jest.fn().mockResolvedValue({}) },
    $transaction: jest.fn(),
  };
  db.$transaction.mockImplementation((run: (tx: typeof db) => Promise<unknown>) => run(db));
  return db;
}

function setup(options: { current?: Row | null; charge?: Row | null; pending?: number } = {}) {
  const tenantDb = makeTenantDb(options);
  const systemDb = makeSystemDb();
  const mercadoPago = {
    updatePreapprovalAmount: jest.fn().mockResolvedValue(undefined),
    createPreference: jest.fn().mockResolvedValue({ id: 'pref-1', initPoint: 'https://mp/pref' }),
    getPreapproval: jest.fn().mockResolvedValue({ auto_recurring: { transaction_amount: 100 } }),
  };
  const selection = {
    validate: jest.fn().mockResolvedValue(null),
    apply: jest.fn().mockResolvedValue(undefined),
  };
  const config = { get: jest.fn().mockReturnValue('http://web') };
  const service = new PlanChangeService(
    { tenantPrisma: tenantDb, systemPrisma: systemDb } as unknown as PrismaService,
    mercadoPago as unknown as MercadoPagoClient,
    selection as unknown as GuardSelectionService,
    config as never,
    { now: () => NOW },
  );
  return { service, tenantDb, systemDb, mercadoPago, selection };
}

describe('PlanChangeService ramas de cotización', () => {
  it('no cotiza un plan inexistente o inactivo', async () => {
    const { service } = setup();

    await expect(service.simulate('co-1', 'admin-1', 'fantasma')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('no permite subir de plan mientras hay una baja pendiente', async () => {
    const { service } = setup({
      current: subscriptionRow({ pendingPlanId: 'cheap', pendingPlan: cheap }),
    });

    await expect(service.simulate('co-1', 'admin-1', 'premium')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('no cotiza un cambio sin ciclo pagado vigente', async () => {
    const { service } = setup({ charge: null });

    await expect(service.simulate('co-1', 'admin-1', 'premium')).rejects.toThrow(
      'No hay un ciclo pagado vigente',
    );
  });

  it('no cotiza un cambio cuando el próximo cobro ya no es futuro', async () => {
    const { service } = setup({
      current: subscriptionRow({ nextChargeAt: new Date(NOW.getTime() - DAY) }),
    });

    await expect(service.simulate('co-1', 'admin-1', 'premium')).rejects.toThrow(
      'No hay un ciclo pagado vigente',
    );
  });

  it('en prueba la cotización no cobra diferencia y no usa días de ciclo', async () => {
    const { service } = setup({
      current: subscriptionRow({
        company: { accountStatus: 'trial', timezone: TZ },
        startsAt: new Date(NOW.getTime() + 5 * DAY),
        nextChargeAt: null,
      }),
    });

    const quote = await service.simulate('co-1', 'admin-1', 'premium');

    expect(quote).toMatchObject({ type: 'upgrade', cycleDays: 1, remainingDays: 0 });
    expect(quote.amount).toBe('0.00');
    expect(quote.effectiveAt).toBe(NOW.toISOString());
  });

  it('una baja pide el ajuste de guardias y lo informa sin fallar', async () => {
    const { service, selection } = setup();

    const quote = await service.simulate('co-1', 'admin-1', 'cheap');

    expect(quote.type).toBe('downgrade');
    expect(quote.guardSelectionRequired).toBeNull();
    expect(selection.validate).toHaveBeenCalledWith(2, undefined, 'admin-1');
  });

  it('una baja que no pasa la validación de guardias devuelve lo que hay que elegir', async () => {
    const { service, selection } = setup();
    selection.validate.mockRejectedValueOnce(
      new ConflictException({
        code: 'guard_selection_required',
        maxGuards: 2,
        guards: [{ id: 'g1', name: 'Ana', futureShiftCount: 1 }],
      }),
    );

    const quote = await service.simulate('co-1', 'admin-1', 'cheap');

    expect(quote.guardSelectionRequired).toMatchObject({
      code: 'guard_selection_required',
      maxGuards: 2,
    });
  });

  it('cualquier otra falla de validación de guardias se propaga', async () => {
    const { service, selection } = setup();
    selection.validate.mockRejectedValueOnce(new BadRequestException('mal formato'));

    await expect(service.simulate('co-1', 'admin-1', 'cheap')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});

describe('PlanChangeService ramas de cambio de plan', () => {
  it('una baja fuera de prueba se programa sin cambiar el plan vigente y sin guardias elegidas', async () => {
    const { service, tenantDb, mercadoPago } = setup();

    const result = await service.change('co-1', 'admin-1', { planId: 'cheap' });

    expect(result.initPoint).toBeNull();
    expect(mercadoPago.updatePreapprovalAmount).toHaveBeenCalledWith('mp-1', '50.00');
    expect(tenantDb.subscription.update).toHaveBeenCalledWith({
      where: { id: 'sub-1' },
      data: expect.objectContaining({
        pendingPlanId: 'cheap',
        pendingGuardSelection: Prisma.DbNull,
      }) as unknown,
    });
    expect(tenantDb.subscriptionChange.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'downgrade_scheduled' }) as unknown,
    });
  });

  it('una baja en prueba se aplica de inmediato como baja aplicada', async () => {
    const { service, tenantDb } = setup({
      current: subscriptionRow({
        company: { accountStatus: 'trial', timezone: TZ },
        startsAt: new Date(NOW.getTime() + 5 * DAY),
        nextChargeAt: null,
      }),
    });

    await service.change('co-1', 'admin-1', { planId: 'cheap' });

    expect(tenantDb.subscription.update).toHaveBeenCalledWith({
      where: { id: 'sub-1' },
      data: expect.objectContaining({ planId: 'cheap' }) as unknown,
    });
    expect(tenantDb.subscriptionChange.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'downgrade_applied' }) as unknown,
    });
  });

  it('si Mercado Pago no crea el enlace del cobro de diferencia, marca el pago como rechazado y relanza', async () => {
    const { service, tenantDb, mercadoPago } = setup();
    mercadoPago.createPreference.mockRejectedValueOnce(new Error('MP caído'));

    await expect(service.change('co-1', 'admin-1', { planId: 'premium' })).rejects.toThrow(
      'MP caído',
    );
    expect(tenantDb.planChangePayment.updateMany).toHaveBeenCalledWith({
      where: { id: 'pay-1', status: 'pending' },
      data: { status: 'rejected', rejectionReason: 'No se pudo crear el enlace de pago.' },
    });
  });
});

describe('PlanChangeService ramas del cobro de diferencia', () => {
  const payment = (overrides: Record<string, unknown> = {}) => ({
    id: '900',
    external_reference: 'plan-change:pay-1',
    status: 'approved',
    status_detail: 'accredited',
    transaction_amount: 40,
    ...overrides,
  });

  it('ignora un pago sin referencia de cambio de plan', async () => {
    const { service, systemDb } = setup();

    await service.onPayment(payment({ external_reference: undefined }));

    expect(systemDb.planChangePayment.findUnique).not.toHaveBeenCalled();
  });

  it('un cambio de plan desconocido responde 404', async () => {
    const { service, systemDb } = setup();
    systemDb.planChangePayment.findUnique.mockResolvedValueOnce(null);

    await expect(service.onPayment(payment() as never)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('un importe que no coincide con la diferencia no aplica el cambio', async () => {
    const { service, systemDb } = setup();

    await expect(service.onPayment(payment({ transaction_amount: 60 }) as never)).rejects.toThrow(
      'no coincide',
    );
    expect(systemDb.subscription.update).not.toHaveBeenCalled();
  });

  it('un estado intermedio del pago no cambia nada todavía', async () => {
    const { service, systemDb } = setup();

    await service.onPayment(payment({ status: 'in_process' }));

    expect(systemDb.planChangePayment.update).not.toHaveBeenCalled();
  });

  it('un pago rechazado sin detalle se registra con el motivo genérico', async () => {
    const { service, systemDb } = setup();

    await service.onPayment(payment({ status: 'rejected', status_detail: undefined }));

    expect(systemDb.planChangePayment.update).toHaveBeenCalledWith({
      where: { id: 'pay-1' },
      data: { status: 'rejected', mpPaymentId: '900', rejectionReason: 'Pago rechazado' },
    });
  });

  it('si la suscripción cambió desde la simulación, el pago queda para reintegro', async () => {
    const { service, systemDb } = setup();
    systemDb.subscription.findUniqueOrThrow.mockResolvedValueOnce(
      subscriptionRow({ planId: 'cheap' }),
    );

    await service.onPayment(payment());

    expect(systemDb.planChangePayment.update).toHaveBeenCalledWith({
      where: { id: 'pay-1' },
      data: expect.objectContaining({
        mpPaymentId: '900',
        rejectionReason: 'La suscripción cambió desde la simulación: reintegrar el pago.',
      }) as unknown,
    });
    expect(systemDb.subscription.update).not.toHaveBeenCalled();
  });

  it('un pago aprobado tarde, con otro cambio ya en curso, queda para reintegro', async () => {
    const { service, systemDb } = setup();
    systemDb.planChangePayment.findUniqueOrThrow.mockResolvedValueOnce({
      id: 'pay-1',
      companyId: 'co-1',
      subscriptionId: 'sub-1',
      status: 'rejected',
      amount: new Prisma.Decimal('40.00'),
      previousPlanId: 'basic',
      newPlanId: 'premium',
      adminId: 'admin-1',
      createdAt: NOW,
    });
    systemDb.planChangePayment.count.mockResolvedValueOnce(1);

    await service.onPayment(payment());

    expect(systemDb.planChangePayment.update).toHaveBeenCalledWith({
      where: { id: 'pay-1' },
      data: expect.objectContaining({
        rejectionReason: 'Pago tardío con otro cambio en curso: reintegrar el pago.',
      }) as unknown,
    });
    expect(systemDb.subscription.update).not.toHaveBeenCalled();
  });

  it('un pago aprobado cambia el plan y la diferencia se repara después', async () => {
    const { service, systemDb, mercadoPago } = setup();
    // repairAmount relee la suscripción: primero la del pago (basic), luego ya con premium.
    systemDb.subscription.findUnique.mockResolvedValueOnce(subscriptionRow());
    systemDb.subscription.findUniqueOrThrow
      .mockResolvedValueOnce(subscriptionRow())
      .mockResolvedValueOnce(subscriptionRow({ planId: 'premium', plan: premium }));
    systemDb.planChangePayment.count
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(0);

    await service.onPayment(payment());

    expect(systemDb.subscription.update).toHaveBeenCalledWith({
      where: { id: 'sub-1' },
      data: { planId: 'premium' },
    });
    expect(systemDb.planChangePayment.update).toHaveBeenCalledWith({
      where: { id: 'pay-1' },
      data: expect.objectContaining({ status: 'approved', amountUpdatePending: true }) as unknown,
    });
    expect(systemDb.subscriptionChange.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'upgrade', planId: 'premium' }) as unknown,
    });
    expect(mercadoPago.updatePreapprovalAmount).toHaveBeenCalledWith('mp-1', '200.00');
  });
});

describe('PlanChangeService ramas de reparación del importe', () => {
  const sub = (overrides: Row = {}) =>
    subscriptionRow({ id: 'sub-1', companyId: 'co-1', ...overrides });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('sin id de Mercado Pago o con la suscripción cancelada no hace nada', async () => {
    const { service, systemDb, mercadoPago } = setup();
    systemDb.subscription.findUnique.mockResolvedValueOnce(sub({ mpPreapprovalId: null }));
    await service.repairAmount('sub-1', false);
    systemDb.subscription.findUnique.mockResolvedValueOnce(sub({ status: 'cancelled' }));
    await service.repairAmount('sub-1', true);

    expect(mercadoPago.getPreapproval).not.toHaveBeenCalled();
    expect(mercadoPago.updatePreapprovalAmount).not.toHaveBeenCalled();
  });

  it('sin importe remoto disponible deja aviso y no corrige', async () => {
    const { service, systemDb, mercadoPago } = setup();
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    systemDb.subscription.findUnique.mockResolvedValueOnce(sub());
    systemDb.planChangePayment.count.mockResolvedValueOnce(0);
    mercadoPago.getPreapproval.mockResolvedValueOnce({ auto_recurring: {} });

    await service.repairAmount('sub-1', true);

    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'subscription.amount_unavailable' }),
    );
    expect(mercadoPago.updatePreapprovalAmount).not.toHaveBeenCalled();
  });

  it('si el importe remoto ya coincide con el plan no corrige', async () => {
    const { service, systemDb, mercadoPago } = setup();
    systemDb.subscription.findUnique.mockResolvedValueOnce(sub());
    systemDb.planChangePayment.count.mockResolvedValueOnce(0);
    mercadoPago.getPreapproval.mockResolvedValueOnce({
      auto_recurring: { transaction_amount: 100 },
    });

    await service.repairAmount('sub-1', true);

    expect(mercadoPago.updatePreapprovalAmount).not.toHaveBeenCalled();
  });

  it('si el plan cambió mientras se leía el importe remoto, no corrige con datos viejos', async () => {
    const { service, systemDb, mercadoPago } = setup();
    systemDb.subscription.findUnique.mockResolvedValueOnce(sub());
    systemDb.subscription.findUniqueOrThrow.mockResolvedValueOnce(
      sub({ plan: { ...basic, monthlyPrice: new Prisma.Decimal('90.00') } }),
    );
    systemDb.planChangePayment.count.mockResolvedValueOnce(0);
    mercadoPago.getPreapproval.mockResolvedValueOnce({
      auto_recurring: { transaction_amount: 90 },
    });

    await service.repairAmount('sub-1', true);

    expect(mercadoPago.updatePreapprovalAmount).not.toHaveBeenCalled();
  });

  it('dentro de la transacción no repara si hay un cobro pendiente o la suscripción ya se canceló', async () => {
    const { service, systemDb, mercadoPago } = setup();
    systemDb.subscription.findUnique.mockResolvedValueOnce(sub());
    systemDb.planChangePayment.count.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    mercadoPago.getPreapproval.mockResolvedValueOnce({
      auto_recurring: { transaction_amount: 90 },
    });

    await service.repairAmount('sub-1', true);
    expect(mercadoPago.updatePreapprovalAmount).not.toHaveBeenCalled();

    systemDb.subscription.findUnique.mockResolvedValueOnce(sub());
    systemDb.planChangePayment.count.mockResolvedValueOnce(0);
    systemDb.subscription.findUniqueOrThrow.mockResolvedValueOnce(sub({ status: 'cancelled' }));
    mercadoPago.getPreapproval.mockResolvedValueOnce({
      auto_recurring: { transaction_amount: 90 },
    });

    await service.repairAmount('sub-1', true);
    expect(mercadoPago.updatePreapprovalAmount).not.toHaveBeenCalled();
  });

  it('con diferencia detectada, corrige el importe remoto y deja el registro de diferencia', async () => {
    const { service, systemDb, mercadoPago } = setup();
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    systemDb.subscription.findUnique.mockResolvedValueOnce(sub());
    systemDb.planChangePayment.count.mockResolvedValueOnce(0);
    mercadoPago.getPreapproval.mockResolvedValueOnce({
      auto_recurring: { transaction_amount: 90 },
    });

    await service.repairAmount('sub-1', true);

    expect(mercadoPago.updatePreapprovalAmount).toHaveBeenCalledWith('mp-1', '100.00');
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'subscription.amount_diff',
        before: '90',
        corrected: '100.00',
      }),
    );
    expect(systemDb.planChangePayment.updateMany).toHaveBeenCalledWith({
      where: { subscriptionId: 'sub-1', amountUpdatePending: true },
      data: { amountUpdatePending: false },
    });
  });

  it('sin comparar, repara solo los cambios que quedaron con el importe pendiente', async () => {
    const { service, systemDb, mercadoPago } = setup();
    systemDb.subscription.findUnique.mockResolvedValueOnce(sub());
    systemDb.planChangePayment.count
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(0);

    await service.repairAmount('sub-1', false);

    expect(mercadoPago.updatePreapprovalAmount).toHaveBeenCalledWith('mp-1', '100.00');
    expect(mercadoPago.getPreapproval).not.toHaveBeenCalled();
  });
});

describe('PlanChangeService ramas de baja programada e historial', () => {
  const due = (overrides: Row = {}) =>
    subscriptionRow({
      pendingPlanId: 'cheap',
      pendingPlanAt: new Date(NOW.getTime() - DAY),
      pendingPlanAdminId: 'admin-1',
      ...overrides,
    });

  it('la baja vencida se aplica y el selector de guardias recibe la selección guardada', async () => {
    const { service, systemDb, selection } = setup();
    systemDb.subscription.findUnique.mockResolvedValueOnce(due());
    systemDb.subscription.findUniqueOrThrow.mockResolvedValueOnce(due());

    await service.applyDowngrade('sub-1');

    expect(systemDb.subscription.update).toHaveBeenCalledWith({
      where: { id: 'sub-1' },
      data: expect.objectContaining({ planId: 'cheap', pendingPlanId: null }) as unknown,
    });
    expect(selection.apply).toHaveBeenCalledWith('sub-1', 'co-1', null);
  });

  it('si la baja ya no está vencida dentro de la transacción, no se aplica', async () => {
    const { service, systemDb, selection } = setup();
    systemDb.subscription.findUnique.mockResolvedValueOnce(due());
    systemDb.subscription.findUniqueOrThrow.mockResolvedValueOnce(
      due({ pendingPlanAt: new Date(NOW.getTime() + DAY) }),
    );

    await service.applyDowngrade('sub-1');

    expect(systemDb.subscription.update).not.toHaveBeenCalled();
    expect(selection.apply).not.toHaveBeenCalled();
  });

  it('una baja vencida sin administrador que la programó no se aplica', async () => {
    const { service, systemDb } = setup();
    systemDb.subscription.findUnique.mockResolvedValueOnce(due());
    systemDb.subscription.findUniqueOrThrow.mockResolvedValueOnce(
      due({ pendingPlanAdminId: null }),
    );

    await expect(service.applyDowngrade('sub-1')).rejects.toThrow('Falta el administrador');
  });

  it('el historial muestra la baja pendiente cuando existe', async () => {
    const { service, tenantDb } = setup({ current: due() });
    tenantDb.subscription.findFirst.mockResolvedValueOnce({
      ...due(),
      pendingPlan: cheap,
    });

    const history = await service.history();

    expect(history.pendingPlan).toEqual({
      id: 'cheap',
      name: 'Mínimo',
      maxGuards: 2,
      monthlyPrice: '50.00',
    });
    expect(history.pendingEffectiveAt).toBe(new Date(NOW.getTime() - DAY).toISOString());
  });

  it('quitar la baja programada sin id de Mercado Pago falla, y con id actualiza el importe y limpia la baja', async () => {
    const { service, tenantDb, mercadoPago } = setup();

    await expect(
      service.clearDowngrade(due({ mpPreapprovalId: null }) as never),
    ).rejects.toBeInstanceOf(ConflictException);

    await service.clearDowngrade(due() as never);

    expect(mercadoPago.updatePreapprovalAmount).toHaveBeenCalledWith('mp-1', '100.00');
    expect(tenantDb.subscription.update).toHaveBeenCalledWith({
      where: { id: 'sub-1' },
      data: expect.objectContaining({ pendingPlanId: null }) as unknown,
    });
  });

  it('sin baja programada, quitarla no hace nada', async () => {
    const { service, mercadoPago } = setup();

    await service.clearDowngrade(subscriptionRow() as never);

    expect(mercadoPago.updatePreapprovalAmount).not.toHaveBeenCalled();
  });
});
