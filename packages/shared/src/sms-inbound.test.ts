import {
  normalizeArPhone,
  sameArPhone,
  SMS_INBOUND_AUTH_RESULTS,
  smsInboundAuthResultSchema,
  smsInboundListSchema,
  smsInboundQuerySchema,
  smsWebhookBodySchema,
} from './sms-inbound';

describe('normalizeArPhone', () => {
  it.each([
    ['+54 9 351 123-4567', '3511234567'],
    ['+543511234567', '3511234567'],
    ['0351 15 1234567', '3511234567'],
    ['3511234567', '3511234567'],
    ['+54 9 11 1234-5678', '1112345678'],
    ['011 15 1234 5678', '1112345678'],
    ['0054 9 2966 123456', '2966123456'],
  ])('%s -> %s', (raw, expected) => {
    expect(normalizeArPhone(raw)).toBe(expected);
  });

  it('recognizes the number loaded with the 9 and reported without it (HU-37)', () => {
    expect(sameArPhone('+54 9 351 1234567', '+543511234567')).toBe(true);
    expect(sameArPhone('+54 9 351 1234567', '+54 9 351 7654321')).toBe(false);
  });

  it('a number without digits is never the same as another one without digits', () => {
    expect(sameArPhone('-------', '()  ()  ()')).toBe(false);
    expect(
      smsWebhookBodySchema.safeParse({
        id: 'm1',
        from: '-------',
        text: 'x',
        receivedAt: '2035-01-01T12:00:00Z',
      }).success,
    ).toBe(false);
  });
});

describe('resultado de autenticación y filtros del listado', () => {
  it('distingue el SMS válido, sin verificar y desconocido', () => {
    expect(SMS_INBOUND_AUTH_RESULTS).toEqual(['valid', 'unverified', 'unknown']);
    expect(smsInboundAuthResultSchema.safeParse('unverified').success).toBe(true);
    expect(smsInboundAuthResultSchema.safeParse('spam').success).toBe(false);
  });

  it('ordena por recepción, más nuevo primero, y pagina de a 10 por defecto', () => {
    expect(smsInboundQuerySchema.parse({})).toEqual({
      orden: 'recibido',
      sentido: 'desc',
      pagina: 1,
      porPagina: 10,
    });
    expect(
      smsInboundQuerySchema.parse({ estado: 'valid', buscar: '  351 ', porPagina: '20' }),
    ).toMatchObject({
      estado: 'valid',
      buscar: '351',
      porPagina: 20,
    });
  });

  it('rechaza ordenes, estados o tamaños de página fuera del contrato', () => {
    expect(smsInboundQuerySchema.safeParse({ orden: 'texto' }).success).toBe(false);
    expect(smsInboundQuerySchema.safeParse({ estado: 'todos' }).success).toBe(false);
    expect(smsInboundQuerySchema.safeParse({ porPagina: 15 }).success).toBe(false);
    expect(smsInboundQuerySchema.safeParse({ sentido: 'up' }).success).toBe(false);
    expect(smsInboundQuerySchema.safeParse({ organizacion: 'x' }).success).toBe(false);
  });

  const message = {
    id: 'msg-1',
    provider: 'gateway',
    messageId: 'm-1',
    fromOriginal: '+54 9 351 1234567',
    fromNormalized: '3511234567',
    text: 'GARITA 483920',
    receivedAt: '2026-11-01T10:00:00-03:00',
    gatewayReceivedAt: '2026-11-01T13:00:00Z',
    result: 'valid',
    alertId: null,
    shiftId: 'turno-1',
    sender: { guardName: 'Ana Paz', siteName: 'Depósito' },
  };
  const list = {
    items: [message],
    total: 1,
    page: 1,
    pageSize: 10,
    resumen: { valid: 1, unverified: 0, unknown: 0 },
  };

  it('acepta el listado con remitentes conocidos o no identificados', () => {
    expect(smsInboundListSchema.safeParse(list).success).toBe(true);
    expect(
      smsInboundListSchema.safeParse({
        ...list,
        items: [
          {
            ...message,
            result: 'unknown',
            shiftId: null,
            sender: null,
            alertId: '3f2c1d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f',
          },
        ],
      }).success,
    ).toBe(true);
  });

  it('rechaza un mensaje sin fecha con offset o un resumen incompleto', () => {
    expect(
      smsInboundListSchema.safeParse({
        ...list,
        items: [{ ...message, receivedAt: '2026-11-01T10:00:00' }],
      }).success,
    ).toBe(false);
    expect(
      smsInboundListSchema.safeParse({ ...list, resumen: { valid: 1, unknown: 0 } }).success,
    ).toBe(false);
  });
});
