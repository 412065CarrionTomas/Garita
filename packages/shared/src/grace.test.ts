import {
  gracePaymentMethodResponseSchema,
  graceRetryRequestSchema,
  graceRetryResponseSchema,
} from './grace';

describe('reintento del cobro vencido (periodo de gracia)', () => {
  it('acepta el link de pago con su vencimiento en ISO', () => {
    expect(
      graceRetryResponseSchema.safeParse({
        initPoint: 'https://www.mercadopago.com.ar/checkout',
        expiresAt: '2026-12-08T03:00:00.000Z',
      }).success,
    ).toBe(true);
  });

  it('rechaza un link que no es URL, una fecha sin formato ISO o campos de más', () => {
    const valid = {
      initPoint: 'https://www.mercadopago.com.ar/checkout',
      expiresAt: '2026-12-08T03:00:00.000Z',
    };
    expect(graceRetryResponseSchema.safeParse({ ...valid, initPoint: 'no-url' }).success).toBe(
      false,
    );
    expect(graceRetryResponseSchema.safeParse({ ...valid, expiresAt: '08/12/2026' }).success).toBe(
      false,
    );
    expect(graceRetryResponseSchema.safeParse({ ...valid, extra: 1 }).success).toBe(false);
  });

  it('pide solo la URL para cambiar el medio de pago', () => {
    expect(
      gracePaymentMethodResponseSchema.safeParse({ url: 'https://www.mercadopago.com.ar/x' })
        .success,
    ).toBe(true);
    expect(gracePaymentMethodResponseSchema.safeParse({ url: 'x' }).success).toBe(false);
    expect(
      gracePaymentMethodResponseSchema.safeParse({
        url: 'https://www.mercadopago.com.ar/x',
        otro: 1,
      }).success,
    ).toBe(false);
  });

  it('no recibe ningún dato al reintentar el cobro', () => {
    expect(graceRetryRequestSchema.safeParse({}).success).toBe(true);
    expect(graceRetryRequestSchema.safeParse({ monto: 1 }).success).toBe(false);
  });
});
