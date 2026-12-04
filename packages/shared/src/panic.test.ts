import {
  buildPanicSms,
  createPanicAlertRequestSchema,
  PANIC_CHANNELS,
  PANIC_ESCALATION_SECONDS,
  PANIC_OUTCOMES,
  PANIC_SMS_FALLBACK_SECONDS,
  PANIC_SMS_STATES,
  PANIC_STATUSES,
  panicAlertDetailSchema,
  panicAlertStateResponseSchema,
  panicAlertSummarySchema,
  panicAlertsQuerySchema,
  panicShortId,
  parsePanicSms,
  resolvePanicAlertRequestSchema,
  updatePanicLocationRequestSchema,
} from './panic';

const alertId = 'a7c2e91f-3b4d-4e5f-8a6b-7c8d9e0f1a2b';

describe('SMS de pánico', () => {
  it('arma el formato de la plataforma en un solo SMS', () => {
    const sms = buildPanicSms({
      alertId,
      shiftCode: '483920',
      time: '03:10',
      latitude: -31.420134,
      longitude: -64.188771,
    });
    expect(sms).toBe('GARITA PANICO A7C2E91F T:483920 03:10 -31.42013,-64.18877');
  });

  it('con el destino de respaldo suma el predio sin tildes, hasta 30 caracteres, y el mapa', () => {
    const sms = buildPanicSms({
      alertId,
      shiftCode: '483920',
      time: '03:10',
      latitude: -31.420134,
      longitude: -64.188771,
      backup: { siteName: 'Depósito Ruta 9 — Nave Logística Córdoba Norte' },
    });
    expect(sms).toContain(' Deposito Ruta 9 Nave Logistica ');
    expect(sms).toMatch(/maps\.google\.com\/\?q=-31\.42013,-64\.18877$/);
    expect(sms.length).toBeLessThanOrEqual(160);
    expect(sms).toMatch(/^[\x20-\x7e]+$/);
  });

  it('sin ubicación lo indica y se vuelve a leer', () => {
    const sms = buildPanicSms({
      alertId,
      shiftCode: '483920',
      time: '03:10',
      latitude: null,
      longitude: null,
    });
    expect(parsePanicSms(sms)).toEqual({
      shortId: panicShortId(alertId),
      shiftCode: '483920',
      time: '03:10',
      latitude: null,
      longitude: null,
    });
  });

  it('lee las coordenadas y rechaza textos ajenos', () => {
    expect(parsePanicSms('GARITA PANICO A7C2E91F T:483920 03:10 -31.42013,-64.18877')).toEqual({
      shortId: 'A7C2E91F',
      shiftCode: '483920',
      time: '03:10',
      latitude: -31.42013,
      longitude: -64.18877,
    });
    expect(parsePanicSms('Hola, todo bien?')).toBeNull();
  });
});

describe('filtros de la bandeja de pánico', () => {
  it('rechaza un rango con "desde" posterior a "hasta" y acepta el de un solo día', () => {
    expect(
      panicAlertsQuerySchema.safeParse({ desde: '2026-05-10', hasta: '2026-05-01' }).success,
    ).toBe(false);
    expect(
      panicAlertsQuerySchema.safeParse({ desde: '2026-05-10', hasta: '2026-05-10' }).success,
    ).toBe(true);
  });
});

describe('constantes del pánico', () => {
  it('publica estados, canales, desenlaces y tiempos del contrato', () => {
    expect(PANIC_STATUSES).toEqual(['active', 'confirmed', 'resolved']);
    expect(PANIC_CHANNELS).toEqual(['internet', 'sms']);
    expect(PANIC_OUTCOMES).toEqual(['real_emergency', 'false_alarm', 'test']);
    expect(PANIC_SMS_STATES).toEqual(['sent', 'delivered', 'prepared', 'failed']);
    expect(PANIC_SMS_FALLBACK_SECONDS).toBe(8);
    expect(PANIC_ESCALATION_SECONDS).toBe(120);
  });
});

describe('alta y ubicación del pánico', () => {
  const location = {
    status: 'ok',
    latitude: -31.420134,
    longitude: -64.188771,
    accuracyMeters: 5,
    simulation: 'not_simulated',
    takenAt: null,
  };
  const body = {
    alertId,
    shiftId: 'turno-1',
    occurredAtDevice: '2026-11-01T10:00:00-03:00',
    location,
  };

  it('acepta el alta con ubicación y sin reloj del dispositivo', () => {
    expect(createPanicAlertRequestSchema.safeParse(body).success).toBe(true);
  });

  it('rechaza un id generado que no es UUID, coordenadas fuera de rango o precisión negativa', () => {
    expect(createPanicAlertRequestSchema.safeParse({ ...body, alertId: 'x' }).success).toBe(false);
    expect(
      createPanicAlertRequestSchema.safeParse({ ...body, location: { ...location, latitude: 95 } })
        .success,
    ).toBe(false);
    expect(
      createPanicAlertRequestSchema.safeParse({
        ...body,
        location: { ...location, accuracyMeters: -1 },
      }).success,
    ).toBe(false);
  });

  it('actualiza la ubicación de una alerta con una lectura nueva', () => {
    expect(updatePanicLocationRequestSchema.safeParse({ location }).success).toBe(true);
    expect(updatePanicLocationRequestSchema.safeParse({}).success).toBe(false);
  });
});

describe('bandeja y resolución del pánico', () => {
  it('pagina la bandeja con 10 filas por defecto y acepta el estado abierto', () => {
    expect(panicAlertsQuerySchema.parse({})).toMatchObject({ pagina: 1, porPagina: 10 });
    expect(panicAlertsQuerySchema.safeParse({ estado: 'open' }).success).toBe(true);
    expect(panicAlertsQuerySchema.safeParse({ estado: 'cerrada' }).success).toBe(false);
    expect(panicAlertsQuerySchema.safeParse({ porPagina: 15 }).success).toBe(false);
    expect(panicAlertsQuerySchema.safeParse({ extra: 1 }).success).toBe(false);
  });

  it('no admite un período que termina antes de empezar, pero sí uno de un día', () => {
    const inverted = panicAlertsQuerySchema.safeParse({ desde: '2026-11-05', hasta: '2026-11-01' });
    expect(inverted.success).toBe(false);
    expect(inverted.error?.issues[0]?.message).toBe(
      'La fecha inicial debe ser anterior o igual a la final',
    );
    expect(
      panicAlertsQuerySchema.safeParse({ desde: '2026-11-01', hasta: '2026-11-01' }).success,
    ).toBe(true);
  });

  it('resuelve la alerta con un desenlace y un comentario de al menos 5 caracteres', () => {
    expect(
      resolvePanicAlertRequestSchema.safeParse({
        outcome: 'false_alarm',
        comment: 'Era el vigilador',
      }).success,
    ).toBe(true);
    expect(
      resolvePanicAlertRequestSchema.safeParse({ outcome: 'test', comment: '  abcd  ' }).success,
    ).toBe(false);
    expect(
      resolvePanicAlertRequestSchema.safeParse({ outcome: 'otro', comment: 'comentario' }).success,
    ).toBe(false);
  });
});

describe('respuestas del pánico', () => {
  const summary = {
    id: alertId,
    status: 'confirmed',
    channel: 'sms',
    triggeredAt: '2026-11-01T10:00:00-03:00',
    receivedAt: '2026-11-01T10:00:02-03:00',
    site: { id: 's1', name: 'Depósito' },
    guard: { name: 'Ana Paz', phone: null },
    confirmedAt: '2026-11-01T10:00:10-03:00',
    escalatedAt: null,
  };

  it('aplica los valores por defecto del resumen cuando el backend no los manda', () => {
    const parsed = panicAlertSummarySchema.parse(summary);
    expect(parsed).toMatchObject({
      authenticated: true,
      phoneMismatch: false,
      confirmedBy: null,
      resolvedAt: null,
      outcome: null,
    });
  });

  it('rechaza un canal o una fecha que no cumplen el contrato', () => {
    expect(panicAlertSummarySchema.safeParse({ ...summary, channel: 'radio' }).success).toBe(false);
    expect(panicAlertSummarySchema.safeParse({ ...summary, triggeredAt: '10:00' }).success).toBe(
      false,
    );
  });

  it('agrega al detalle la zona horaria, la ubicación y los envíos de SMS', () => {
    const detail = {
      ...panicAlertSummarySchema.parse(summary),
      timezone: 'America/Argentina/Cordoba',
      authenticated: false,
      latitude: null,
      longitude: null,
      accuracyMeters: null,
      resolvedBy: null,
      resolutionComment: null,
      smsDeliveries: [
        {
          id: 'sms-1',
          userId: 'u1',
          reason: 'initial',
          status: 'accepted',
          createdAt: '2026-11-01T10:00:03-03:00',
        },
      ],
    };
    expect(panicAlertDetailSchema.safeParse(detail).success).toBe(true);
    expect(
      panicAlertDetailSchema.safeParse({
        ...detail,
        smsDeliveries: [{ ...detail.smsDeliveries[0], reason: 'manual' }],
      }).success,
    ).toBe(false);
  });

  it('devuelve el estado de la alerta a la app con su confirmación', () => {
    expect(
      panicAlertStateResponseSchema.safeParse({
        alertId,
        status: 'active',
        receivedAt: '2026-11-01T10:00:02-03:00',
        confirmedAt: null,
      }).success,
    ).toBe(true);
    expect(
      panicAlertStateResponseSchema.safeParse({
        alertId: 'no-uuid',
        status: 'active',
        receivedAt: '2026-11-01T10:00:02-03:00',
        confirmedAt: null,
      }).success,
    ).toBe(false);
  });
});

describe('SMS de pánico sin ubicación o con destino de respaldo', () => {
  it('avisa sin ubicación y sin enlace al mapa cuando el GPS no dio coordenadas', () => {
    const sms = buildPanicSms({
      alertId,
      shiftCode: '483920',
      time: '03:10',
      latitude: null,
      longitude: null,
      backup: { siteName: 'Depósito Norte' },
    });
    expect(sms).toBe('GARITA PANICO A7C2E91F T:483920 03:10 SIN-UBICACION Deposito Norte');
  });

  it('suma el enlace al mapa en el SMS de respaldo cuando hay ubicación', () => {
    const sms = buildPanicSms({
      alertId,
      shiftCode: '483920',
      time: '03:10',
      latitude: -31.420134,
      longitude: -64.188771,
      backup: { siteName: 'Depósito' },
    });
    expect(sms).toContain(' maps.google.com/?q=-31.42013,-64.18877');
  });

  it('lee una alerta sin ubicación y rechaza hora, latitud o longitud fuera de rango', () => {
    expect(parsePanicSms('GARITA PANICO A7C2E91F T:483920 03:10 SIN-UBICACION')).toEqual({
      shortId: 'A7C2E91F',
      shiftCode: '483920',
      time: '03:10',
      latitude: null,
      longitude: null,
    });
    expect(parsePanicSms('GARITA PANICO A7C2E91F T:483920 25:10 -31.42013,-64.18877')).toBeNull();
    expect(parsePanicSms('GARITA PANICO A7C2E91F T:483920 03:10 91.00000,-64.18877')).toBeNull();
    expect(parsePanicSms('GARITA PANICO A7C2E91F T:483920 03:10 -31.42013,181.00000')).toBeNull();
  });
});
