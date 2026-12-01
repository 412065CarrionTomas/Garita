/** Mercado Pago's status_detail codes, in words the admin can act on. */
const PAYMENT_DETAIL: Record<string, string> = {
  accredited: 'Acreditado',
  cc_rejected_insufficient_amount: 'Fondos insuficientes',
  cc_rejected_bad_filled_security_code: 'Código de seguridad incorrecto',
  cc_rejected_bad_filled_date: 'Fecha de vencimiento incorrecta',
  cc_rejected_bad_filled_card_number: 'Número de tarjeta incorrecto',
  cc_rejected_bad_filled_other: 'Datos de la tarjeta incorrectos',
  cc_rejected_call_for_authorize: 'El banco pide autorizar el pago',
  cc_rejected_card_disabled: 'Tarjeta deshabilitada',
  cc_rejected_duplicated_payment: 'Pago duplicado',
  cc_rejected_high_risk: 'Rechazado por prevención de fraude',
  cc_rejected_max_attempts: 'Demasiados intentos con esta tarjeta',
  cc_rejected_other_reason: 'El banco rechazó el pago',
  cc_rejected_blacklist: 'Mercado Pago no pudo procesar la tarjeta',
  cc_rejected_invalid_installments: 'La tarjeta no acepta ese pago',
  cc_amount_rate_limit_exceeded: 'Superó el límite de la tarjeta',
  pending_waiting_payment: 'Esperando el pago',
  pending_waiting_transfer: 'Esperando la transferencia',
  pending_contingency: 'Mercado Pago lo está procesando',
  pending_review_manual: 'Mercado Pago lo está revisando',
  pending_challenge: 'Falta confirmar el pago con el banco',
  expired: 'Venció sin pagarse',
  cancelled: 'Cancelado',
  refunded: 'Devuelto',
  rejected: 'El pago fue rechazado',
  settled: 'Acreditado',
};
/**
 * Un código que no conocemos nunca se muestra crudo; lo que ya viene escrito se deja igual.
 * Los códigos llegan de Mercado Pago (minúsculas); los motivos escritos por la API tienen mayúsculas o espacios.
 */
export function paymentDetail(code: string | null): string {
  if (!code) return '—';
  if (Object.hasOwn(PAYMENT_DETAIL, code)) return PAYMENT_DETAIL[code] ?? code;
  if (!/^[a-z0-9]+(_[a-z0-9]+)*$/.test(code)) return code;
  if (code.startsWith('pending')) return 'En proceso';
  return code.includes('rejected') ? 'El pago fue rechazado' : 'Sin más detalle de Mercado Pago';
}
