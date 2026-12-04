import {
  cancelSubscriptionRequestSchema,
  createSubscriptionRequestSchema,
  createSubscriptionResponseSchema,
  guardSelectionRequiredSchema,
  guardSelectionSchema,
  guardShiftDecisionSchema,
  OPEN_SUBSCRIPTION_STATUSES,
  planResponseSchema,
  plansResponseSchema,
  SUBSCRIPTION_CHARGE_STATUSES,
  SUBSCRIPTION_STATUSES,
  subscriptionChargeResponseSchema,
  subscriptionResponseSchema,
} from './subscriptions';

const plan = { id: 'plan-basic', name: 'Básico', monthlyPrice: '15000.00', maxGuards: 10 };

const charge = {
  id: 'cobro-1',
  amount: '15000.00',
  status: 'approved',
  statusDetail: null,
  chargedAt: '2026-11-01T03:00:00.000Z',
};

const subscription = {
  id: 'preapproval-1',
  status: 'authorized',
  plan,
  payerEmail: 'pagos@ejemplo.com',
  startsAt: '2026-10-01T03:00:00.000Z',
  nextChargeAt: '2026-12-01T03:00:00.000Z',
  lastFailureReason: null,
  cancelAt: null,
  charges: [charge],
};

describe('estados de la suscripción', () => {
  it('usa los estados de Mercado Pago y marca como abiertos los que bloquean otra suscripción', () => {
    expect(SUBSCRIPTION_STATUSES).toEqual(['pending', 'authorized', 'paused', 'cancelled']);
    expect(OPEN_SUBSCRIPTION_STATUSES).toEqual(['pending', 'authorized', 'paused']);
    expect(SUBSCRIPTION_CHARGE_STATUSES).toEqual(['pending', 'approved', 'rejected']);
  });
});

describe('decisiones sobre vigiladores al cambiar de plan', () => {
  it('acepta derivar un turno a otro usuario o desasignarlo confirmando la cantidad', () => {
    expect(
      guardShiftDecisionSchema.safeParse({
        guardId: 'g1',
        shiftAction: 'derive',
        deriveToUserId: 'g2',
      }).success,
    ).toBe(true);
    expect(
      guardShiftDecisionSchema.safeParse({
        guardId: 'g1',
        shiftAction: 'unassign',
        confirmUnassignedCount: 0,
      }).success,
    ).toBe(true);
  });

  it('rechaza una acción desconocida, un destino vacío o una cantidad negativa', () => {
    expect(
      guardShiftDecisionSchema.safeParse({ guardId: 'g1', shiftAction: 'borrar' }).success,
    ).toBe(false);
    expect(
      guardShiftDecisionSchema.safeParse({
        guardId: 'g1',
        shiftAction: 'derive',
        deriveToUserId: '',
      }).success,
    ).toBe(false);
    expect(
      guardShiftDecisionSchema.safeParse({
        guardId: 'g1',
        shiftAction: 'unassign',
        confirmUnassignedCount: -2,
      }).success,
    ).toBe(false);
  });

  it('no deja pasar claves de más en una decisión, sea cual sea su acción', () => {
    const parsed = guardShiftDecisionSchema.safeParse({
      guardId: 'g1',
      shiftAction: 'unassign',
      confirmUnassignedCount: 1,
      deriveToUserId: 'g2',
    });
    expect(parsed.success).toBe(false);
  });

  it('acepta la selección de vigiladores que se quedan y sus decisiones', () => {
    expect(
      guardSelectionSchema.safeParse({
        guardsToKeep: ['g1', 'g2'],
        shiftDecisions: [{ guardId: 'g3', shiftAction: 'unassign', confirmUnassignedCount: 2 }],
      }).success,
    ).toBe(true);
    expect(
      guardSelectionSchema.safeParse({ guardsToKeep: ['g1', ''], shiftDecisions: [] }).success,
    ).toBe(false);
    expect(guardSelectionSchema.safeParse({ guardsToKeep: [] }).success).toBe(false);
    expect(
      guardSelectionSchema.safeParse({ guardsToKeep: [], shiftDecisions: [], extra: true }).success,
    ).toBe(false);
  });

  it('describe a los vigiladores que hay que elegir antes de cambiar de plan', () => {
    const required = {
      code: 'guard_selection_required',
      maxGuards: 5,
      guards: [{ id: 'g1', name: 'Ana', futureShiftCount: 3 }],
    };
    expect(guardSelectionRequiredSchema.safeParse(required).success).toBe(true);
    expect(
      guardSelectionRequiredSchema.safeParse({ ...required, code: 'otro_codigo' }).success,
    ).toBe(false);
    expect(
      guardSelectionRequiredSchema.safeParse({
        ...required,
        guards: [{ id: 'g1', name: 'Ana', futureShiftCount: -1 }],
      }).success,
    ).toBe(false);
  });
});

describe('alta de la suscripción', () => {
  const base = { planId: 'plan-basic', payerEmail: 'pagos@ejemplo.com' };

  it('usa la prueba gratuita sin posponer el primer cobro por defecto', () => {
    const parsed = createSubscriptionRequestSchema.parse(base);
    expect(parsed.keepTrial).toBe(false);
    expect(parsed.guardSelection).toBeUndefined();
  });

  it('acepta posponer el cobro y una selección de vigiladores', () => {
    const parsed = createSubscriptionRequestSchema.parse({
      ...base,
      keepTrial: true,
      guardSelection: { guardsToKeep: ['g1'], shiftDecisions: [] },
    });
    expect(parsed.keepTrial).toBe(true);
    expect(parsed.guardSelection?.guardsToKeep).toEqual(['g1']);
  });

  it('exige un correo de pago válido y un plan', () => {
    const invalidEmail = createSubscriptionRequestSchema.safeParse({
      ...base,
      payerEmail: 'no-es-correo',
    });
    expect(invalidEmail.success).toBe(false);
    expect(invalidEmail.error?.issues[0]?.path).toEqual(['payerEmail']);
    expect(createSubscriptionRequestSchema.safeParse({ payerEmail: base.payerEmail }).success).toBe(
      false,
    );
    expect(createSubscriptionRequestSchema.safeParse({ ...base, planId: '' }).success).toBe(false);
  });

  it('no admite campos de más', () => {
    expect(createSubscriptionRequestSchema.safeParse({ ...base, precio: 1 }).success).toBe(false);
  });

  it('valida el motivo de cancelación, recortado y de hasta 500 caracteres', () => {
    expect(cancelSubscriptionRequestSchema.safeParse({}).success).toBe(true);
    expect(cancelSubscriptionRequestSchema.parse({ reason: '  cambio de empresa  ' })).toEqual({
      reason: 'cambio de empresa',
    });
    expect(cancelSubscriptionRequestSchema.safeParse({ reason: 'x'.repeat(501) }).success).toBe(
      false,
    );
    expect(cancelSubscriptionRequestSchema.safeParse({ motivo: 'x' }).success).toBe(false);
  });

  it('responde con la página de Mercado Pago como URL', () => {
    expect(
      createSubscriptionResponseSchema.safeParse({ initPoint: 'https://www.mercadopago.com.ar/x' })
        .success,
    ).toBe(true);
    expect(createSubscriptionResponseSchema.safeParse({ initPoint: 'no es url' }).success).toBe(
      false,
    );
  });
});

describe('planes y cobros', () => {
  it('describe un plan con precio en texto y límite entero de vigiladores', () => {
    expect(planResponseSchema.safeParse(plan).success).toBe(true);
    expect(planResponseSchema.safeParse({ ...plan, maxGuards: 2.5 }).success).toBe(false);
    expect(plansResponseSchema.safeParse([plan, { ...plan, id: 'plan-pro' }]).success).toBe(true);
    expect(plansResponseSchema.safeParse([{ id: 'x' }]).success).toBe(false);
  });

  it('acepta un cobro pendiente sin fecha de cobro y uno aprobado con ella', () => {
    expect(
      subscriptionChargeResponseSchema.safeParse({
        ...charge,
        status: 'pending',
        chargedAt: null,
        createdAt: '2026-12-01T00:00:00.000Z',
      }).success,
    ).toBe(true);
    expect(subscriptionChargeResponseSchema.safeParse(charge).success).toBe(true);
    expect(subscriptionChargeResponseSchema.safeParse({ ...charge, status: 'paid' }).success).toBe(
      false,
    );
  });
});

describe('estado de la suscripción del panel', () => {
  it('acepta una suscripción activa con cobros y una empresa sin suscripción', () => {
    expect(
      subscriptionResponseSchema.safeParse({
        trialEndsAt: null,
        subscription: { ...subscription, hasApprovedCharge: true },
      }).success,
    ).toBe(true);
    expect(
      subscriptionResponseSchema.safeParse({
        trialEndsAt: '2026-11-15T02:59:00.000Z',
        subscription: null,
      }).success,
    ).toBe(true);
  });

  it('rechaza un estado fuera de Mercado Pago o un plan incompleto', () => {
    expect(
      subscriptionResponseSchema.safeParse({
        trialEndsAt: null,
        subscription: { ...subscription, status: 'vencida' },
      }).success,
    ).toBe(false);
    expect(
      subscriptionResponseSchema.safeParse({
        trialEndsAt: null,
        subscription: { ...subscription, plan: { id: 'plan-basic' } },
      }).success,
    ).toBe(false);
  });
});
