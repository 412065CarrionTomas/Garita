import { gracePaymentMethodResponseSchema, graceRetryResponseSchema } from './grace';
import { planChangeResponseSchema } from './plan-change';
import { createSubscriptionResponseSchema } from './subscriptions';

const expiresAt = '2030-12-02T15:00:00Z';

const parsers = {
  'reintento de gracia': (initPoint: string | null) =>
    graceRetryResponseSchema.safeParse({ initPoint, expiresAt }),
  'alta de suscripción': (initPoint: string | null) =>
    createSubscriptionResponseSchema.safeParse({ initPoint }),
  'medio de pago': (url: string | null) => gracePaymentMethodResponseSchema.safeParse({ url }),
  'cambio de plan': (initPoint: string | null) =>
    planChangeResponseSchema.safeParse({ initPoint, effectiveAt: expiresAt }),
};

describe.each(Object.entries(parsers))('URL de checkout de %s', (_name, parse) => {
  it('acepta una URL https de Mercado Pago', () => {
    expect(parse('https://www.mercadopago.test/checkout/pay').success).toBe(true);
  });

  it.each(['http://www.mercadopago.test/checkout/pay', 'javascript:alert(1)', 'ftp://mp.test/x'])(
    'rechaza %s',
    (initPoint) => {
      expect(parse(initPoint).success).toBe(false);
    },
  );
});

it('el cambio de plan sin cobro sigue aceptando initPoint nulo', () => {
  expect(parsers['cambio de plan'](null).success).toBe(true);
});
