import { paymentDetail } from './payment-detail';

it.each([
  [null, '—'],
  ['accredited', 'Acreditado'],
  ['pending_waiting_payment', 'Esperando el pago'],
  ['pending_something_new', 'En proceso'],
  ['cc_rejected_something_new', 'El pago fue rechazado'],
  ['some_unknown_code', 'Sin más detalle de Mercado Pago'],
  ['Fondos insuficientes', 'Fondos insuficientes'],
])('%s se lee "%s"', (code, text) => {
  expect(paymentDetail(code)).toBe(text);
});
