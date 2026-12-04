import {
  planChangeHistorySchema,
  planChangeQuerySchema,
  planChangeRequestSchema,
  planChangeResponseSchema,
  planChangeSimulationSchema,
  SUBSCRIPTION_CHANGE_TYPES,
} from './plan-change';

const plan = { id: 'plan-pro', name: 'Profesional', monthlyPrice: '30000.00', maxGuards: 25 };

const simulation = {
  type: 'upgrade',
  amount: '12500.00',
  effectiveAt: '2026-12-02T03:00:00.000Z',
  remainingDays: 12,
  cycleDays: 30,
  guardSelectionRequired: null,
};

describe('pedido de cambio de plan', () => {
  it('acepta el plan elegido y una selección opcional de vigiladores', () => {
    expect(planChangeRequestSchema.safeParse({ planId: 'plan-pro' }).success).toBe(true);
    expect(
      planChangeRequestSchema.safeParse({
        planId: 'plan-basic',
        guardSelection: { guardsToKeep: ['g1'], shiftDecisions: [] },
      }).success,
    ).toBe(true);
  });

  it('rechaza un plan vacío o campos de más', () => {
    expect(planChangeRequestSchema.safeParse({ planId: '' }).success).toBe(false);
    expect(planChangeRequestSchema.safeParse({ planId: 'plan-pro', precio: 1 }).success).toBe(
      false,
    );
  });

  it('exige el plan en la consulta de simulación', () => {
    expect(planChangeQuerySchema.safeParse({ plan: 'plan-pro' }).success).toBe(true);
    expect(planChangeQuerySchema.safeParse({}).success).toBe(false);
    expect(planChangeQuerySchema.safeParse({ plan: '' }).success).toBe(false);
    expect(planChangeQuerySchema.safeParse({ plan: 'x', otro: 'y' }).success).toBe(false);
  });
});

describe('simulación del cambio de plan', () => {
  it('describe el tipo de cambio, el monto y los días del ciclo', () => {
    expect(planChangeSimulationSchema.safeParse(simulation).success).toBe(true);
    expect(
      planChangeSimulationSchema.safeParse({ ...simulation, type: 'downgrade', remainingDays: 0 })
        .success,
    ).toBe(true);
  });

  it('rechaza un tipo desconocido, días negativos o un ciclo sin días', () => {
    expect(
      planChangeSimulationSchema.safeParse({ ...simulation, type: 'renovacion' }).success,
    ).toBe(false);
    expect(planChangeSimulationSchema.safeParse({ ...simulation, remainingDays: -1 }).success).toBe(
      false,
    );
    expect(planChangeSimulationSchema.safeParse({ ...simulation, cycleDays: 0 }).success).toBe(
      false,
    );
  });

  it('pide elegir vigiladores solo con la lista de lo que hay que decidir', () => {
    const required = {
      code: 'guard_selection_required',
      maxGuards: 10,
      guards: [{ id: 'g1', name: 'Ana', futureShiftCount: 4 }],
    };
    expect(
      planChangeSimulationSchema.safeParse({ ...simulation, guardSelectionRequired: required })
        .success,
    ).toBe(true);
    expect(
      planChangeSimulationSchema.safeParse({
        ...simulation,
        guardSelectionRequired: { ...required, code: 'otro' },
      }).success,
    ).toBe(false);
  });

  it('responde con la página de pago (o null) y la fecha de vigencia', () => {
    const effectiveAt = '2026-12-02T03:00:00.000Z';
    expect(planChangeResponseSchema.safeParse({ initPoint: null, effectiveAt }).success).toBe(true);
    expect(
      planChangeResponseSchema.safeParse({
        initPoint: 'https://www.mercadopago.com.ar/checkout',
        effectiveAt,
      }).success,
    ).toBe(true);
    expect(planChangeResponseSchema.safeParse({ initPoint: 'no-url', effectiveAt }).success).toBe(
      false,
    );
  });
});

describe('historial de cambios', () => {
  it('lista los tipos de cambio que se registran', () => {
    expect(SUBSCRIPTION_CHANGE_TYPES).toEqual([
      'upgrade',
      'downgrade_scheduled',
      'downgrade_applied',
      'cancellation',
      'cancellation_reverted',
    ]);
  });

  const history = {
    pendingPlan: null,
    pendingEffectiveAt: null,
    payments: [],
    changes: [],
  };

  it('acepta un historial vacío y uno con un downgrade programado', () => {
    expect(planChangeHistorySchema.safeParse(history).success).toBe(true);
    expect(
      planChangeHistorySchema.safeParse({
        pendingPlan: plan,
        pendingEffectiveAt: '2027-01-01T03:00:00.000Z',
        payments: [
          {
            id: 'pago-1',
            amount: '30000.00',
            status: 'rejected',
            rejectionReason: 'fondos insuficientes',
            expiresAt: '2026-12-10T03:00:00.000Z',
            amountUpdatePending: false,
          },
        ],
        changes: [
          {
            id: 'cambio-1',
            type: 'downgrade_scheduled',
            planName: 'Profesional',
            effectiveAt: '2027-01-01T03:00:00.000Z',
            createdAt: '2026-12-01T10:00:00.000Z',
            adminName: 'Laura',
            reason: null,
          },
        ],
      }).success,
    ).toBe(true);
  });

  it('rechaza un pago con estado desconocido o sin la marca de monto pendiente', () => {
    const payment = {
      id: 'pago-1',
      amount: '1.00',
      status: 'approved',
      rejectionReason: null,
      expiresAt: '2026-12-10T03:00:00.000Z',
      amountUpdatePending: false,
    };
    expect(
      planChangeHistorySchema.safeParse({
        ...history,
        payments: [{ ...payment, status: 'vencido' }],
      }).success,
    ).toBe(false);
    const { amountUpdatePending: _omitted, ...withoutFlag } = payment;
    expect(planChangeHistorySchema.safeParse({ ...history, payments: [withoutFlag] }).success).toBe(
      false,
    );
  });

  it('rechaza un cambio de tipo no registrado', () => {
    expect(
      planChangeHistorySchema.safeParse({
        ...history,
        changes: [
          {
            id: 'cambio-2',
            type: 'reembolso',
            planName: 'Básico',
            effectiveAt: '2026-12-01T03:00:00.000Z',
            createdAt: '2026-12-01T03:00:00.000Z',
            adminName: 'Laura',
            reason: 'error',
          },
        ],
      }).success,
    ).toBe(false);
  });
});
