import {
  buildShiftNotification,
  DEVICE_KINDS,
  DEVICE_PLATFORMS,
  deviceKindSchema,
  devicePlatformSchema,
  deviceSchema,
  NOTIFICATION_KINDS,
  notificationKindSchema,
  notificationPayloadSchema,
  registerDeviceRequestSchema,
} from './notifications';

describe('payload de notificación', () => {
  it('acepta el contenido mínimo', () => {
    expect(
      notificationPayloadSchema.parse({
        kind: 'incident_new',
        siteName: 'Predio Norte',
        link: '/incidentes/1',
      }),
    ).toEqual({ kind: 'incident_new', siteName: 'Predio Norte', link: '/incidentes/1' });
  });

  it('rechaza campos extra como nombres o direcciones', () => {
    expect(
      notificationPayloadSchema.safeParse({
        kind: 'shift_assigned',
        link: '/turnos',
        guardName: 'Ana',
      }).success,
    ).toBe(false);
  });
});

describe('registro de dispositivo', () => {
  it('rechaza token vacío y tipo desconocido', () => {
    expect(
      registerDeviceRequestSchema.safeParse({ token: '', kind: 'web', platform: 'web' }).success,
    ).toBe(false);
    expect(
      registerDeviceRequestSchema.safeParse({ token: 't', kind: 'sms', platform: 'web' }).success,
    ).toBe(false);
  });
});

const startsAt = new Date('2030-10-05T21:00:00.000Z');
const timezone = 'UTC';

describe('buildShiftNotification', () => {
  it('keeps site and guard details out of every shift payload', () => {
    for (const kind of [
      'shift_assigned',
      'shift_changed',
      'shift_reassigned_to_you',
      'shift_reassigned_from_you',
      'shift_removed',
      'shift_cancelled',
      'shift_closed_site_removed',
    ] as const) {
      const notification = buildShiftNotification({ kind, shiftId: 'shift-1', startsAt, timezone });
      expect(notificationPayloadSchema.parse(notification.payload)).toEqual(notification.payload);
      expect(JSON.stringify(notification)).not.toMatch(/Predio A|Calle 123|Pedro/);
      expect(notification.body).toContain('21:00');
    }
  });

  it('marks an imminent reassignment high priority', () => {
    const notification = buildShiftNotification({
      kind: 'shift_reassigned_to_you',
      shiftId: 'shift-1',
      startsAt,
      timezone,
      now: new Date('2030-10-05T20:20:00.000Z'),
    });
    expect(notification.priority).toBe('high');
    expect(notification.body).toContain('Te asignaron un turno');
  });

  it('summarizes twenty programmed shifts in one message', () => {
    const notification = buildShiftNotification({
      kind: 'shift_schedule_summary',
      count: 20,
      from: startsAt,
      to: new Date('2030-10-30T21:00:00.000Z'),
      timezone,
    });
    expect(notification.body).toBe('Te programaron 20 turnos del 5 al 30 de octubre');
    expect(notification.payload.link).toBe('/mis-turnos');
  });
});

describe('dispositivos registrados para push', () => {
  it('publica los tipos de dispositivo y plataformas', () => {
    expect(DEVICE_KINDS).toEqual(['web', 'app']);
    expect(DEVICE_PLATFORMS).toEqual(['android', 'ios', 'web']);
    expect(NOTIFICATION_KINDS).toContain('panic');
    expect(NOTIFICATION_KINDS).toContain('shift_schedule_summary');
  });

  it('acepta solo tipos y plataformas conocidos', () => {
    expect(deviceKindSchema.safeParse('app').success).toBe(true);
    expect(deviceKindSchema.safeParse('tablet').success).toBe(false);
    expect(devicePlatformSchema.safeParse('ios').success).toBe(true);
    expect(devicePlatformSchema.safeParse('windows').success).toBe(false);
    expect(notificationKindSchema.safeParse('panic').success).toBe(true);
    expect(notificationKindSchema.safeParse('sms').success).toBe(false);
  });

  it('exige token, tipo y plataforma al registrar, y limita la etiqueta a 80 caracteres', () => {
    const body = { token: 'tok-1', kind: 'app', platform: 'android' };
    expect(registerDeviceRequestSchema.safeParse(body).success).toBe(true);
    expect(registerDeviceRequestSchema.safeParse({ ...body, token: '' }).success).toBe(false);
    expect(registerDeviceRequestSchema.safeParse({ ...body, label: 'x'.repeat(81) }).success).toBe(
      false,
    );
    expect(registerDeviceRequestSchema.safeParse({ token: 'tok-1', kind: 'app' }).success).toBe(
      false,
    );
  });

  it('devuelve el dispositivo con su etiqueta opcional y fechas ISO', () => {
    const device = {
      id: 'd1',
      kind: 'web',
      platform: 'web',
      label: null,
      createdAt: '2026-11-01T10:00:00.000Z',
      lastSeenAt: '2026-11-02T10:00:00.000Z',
    };
    expect(deviceSchema.safeParse(device).success).toBe(true);
    expect(deviceSchema.safeParse({ ...device, lastSeenAt: 'hoy' }).success).toBe(false);
  });
});
