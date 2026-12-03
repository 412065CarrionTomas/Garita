import {
  accountSuspendedResponseSchema,
  payOverdueRequestSchema,
  SUSPENSION_MESSAGES,
} from './suspension';

describe('pago de la cuenta suspendida', () => {
  it('acepta pagar sin elegir plan o con plan y selección de vigiladores', () => {
    expect(payOverdueRequestSchema.safeParse({}).success).toBe(true);
    expect(payOverdueRequestSchema.safeParse({ planId: 'plan-basic' }).success).toBe(true);
    expect(
      payOverdueRequestSchema.safeParse({
        planId: 'plan-basic',
        guardSelection: { guardsToKeep: ['g1'], shiftDecisions: [] },
      }).success,
    ).toBe(true);
  });

  it('exige un plan cuando se manda la selección de vigiladores', () => {
    const parsed = payOverdueRequestSchema.safeParse({
      guardSelection: { guardsToKeep: [], shiftDecisions: [] },
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.message).toBe('La elección de vigiladores requiere un plan.');
  });

  it('no admite campos de más', () => {
    expect(payOverdueRequestSchema.safeParse({ monto: 1 }).success).toBe(false);
  });
});

describe('mensajes de suspensión por rol', () => {
  it('tiene un mensaje para cada rol, con el que corresponde a cada uno', () => {
    expect(Object.keys(SUSPENSION_MESSAGES).sort()).toEqual(
      ['admin', 'client', 'guard', 'supervisor'].sort(),
    );
    expect(SUSPENSION_MESSAGES.admin).toContain('Regularizá tu suscripción');
    expect(SUSPENSION_MESSAGES.client).toContain('no está disponible temporalmente');
  });

  it('valida la respuesta 402 de cuenta suspendida', () => {
    const body = { code: 'ACCOUNT_SUSPENDED', accountStatus: 'suspended', message: 'Suspendida' };
    expect(accountSuspendedResponseSchema.safeParse(body).success).toBe(true);
    expect(
      accountSuspendedResponseSchema.safeParse({ ...body, accountStatus: 'active' }).success,
    ).toBe(false);
    expect(accountSuspendedResponseSchema.safeParse({ ...body, code: 'OTRO' }).success).toBe(false);
  });
});
