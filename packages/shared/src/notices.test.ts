import {
  closeWithoutDataRequestSchema,
  MUTABLE_NOTICE_KINDS,
  markNoticesSeenRequestSchema,
  markNoticesSeenResponseSchema,
  noticeKey,
  noticeSchema,
  noticesListResponseSchema,
  noticesQuerySchema,
  NOTICE_KINDS,
  NOTICE_RESOLUTIONS,
  NOTICE_STATUSES,
  notificationPreferencesSchema,
  SHIFT_NOT_STARTED_TOLERANCE_MINUTES,
  SHIFT_WITHOUT_GUARD_LEAD_MINUTES,
} from './notices';

const notice = {
  id: 'n1',
  companyId: 'c1',
  siteId: 's1',
  shiftId: 'sh1',
  kind: 'shift_not_started',
  subjectId: 'a1',
  key: 'shift_not_started:a1',
  status: 'open',
  resolution: null,
  details: { minutesLate: 20 },
  createdAt: '2026-11-01T10:00:00.000Z',
  resolvedAt: null,
  seenAt: null,
  site: { name: 'Puesto Norte' },
  shift: { startsAt: '2026-11-01T08:00:00.000Z', endsAt: '2026-11-01T16:00:00.000Z' },
};

describe('catálogos de avisos', () => {
  it('lista los tipos, estados y causas de cierre del contrato', () => {
    expect(NOTICE_KINDS).toEqual([
      'round_missed',
      'shift_unsynced',
      'shift_not_started',
      'shift_closed_early',
      'shift_without_guard',
    ]);
    expect(NOTICE_STATUSES).toEqual(['open', 'resolved']);
    expect(NOTICE_RESOLUTIONS).toEqual([
      'data_arrived',
      'late_start',
      'reassigned',
      'covered',
      'guard_assigned',
      'closed_without_data',
    ]);
  });

  it('solo el aviso de turno no iniciado se puede silenciar, con sus tolerancias', () => {
    expect(MUTABLE_NOTICE_KINDS).toEqual(['shift_not_started']);
    expect(SHIFT_NOT_STARTED_TOLERANCE_MINUTES).toBe(15);
    expect(SHIFT_WITHOUT_GUARD_LEAD_MINUTES).toBe(120);
  });

  it('arma la clave de idempotencia con el tipo y el sujeto', () => {
    expect(noticeKey('round_missed', 'ventana-7')).toBe('round_missed:ventana-7');
    expect(noticeKey('shift_unsynced', 'turno-1')).toBe('shift_unsynced:turno-1');
  });
});

describe('preferencias de notificación', () => {
  it('acepta el silencio del aviso de turno no iniciado como booleano', () => {
    expect(notificationPreferencesSchema.safeParse({ shift_not_started: false }).success).toBe(
      true,
    );
  });

  it('rechaza una preferencia que no es mutable, un valor no booleano o una clave faltante', () => {
    // La clave extra debe fallar por ser de más (strict), no por la falta de shift_not_started.
    const extraKey = notificationPreferencesSchema.safeParse({
      shift_not_started: true,
      round_missed: true,
    });
    expect(extraKey.success).toBe(false);
    expect(extraKey.error?.issues[0]?.code).toBe('unrecognized_keys');
    expect(notificationPreferencesSchema.safeParse({ shift_not_started: 'no' }).success).toBe(
      false,
    );
    expect(notificationPreferencesSchema.safeParse({}).success).toBe(false);
  });
});

describe('cierre de turno sin datos', () => {
  it('recorta el motivo y exige entre 5 y 500 caracteres', () => {
    const parsed = closeWithoutDataRequestSchema.parse({ reason: '   vigilador sin señal   ' });
    expect(parsed.reason).toBe('vigilador sin señal');
    expect(closeWithoutDataRequestSchema.safeParse({ reason: '  abc  ' }).success).toBe(false);
    expect(closeWithoutDataRequestSchema.safeParse({ reason: 'x'.repeat(500) }).success).toBe(true);
    expect(closeWithoutDataRequestSchema.safeParse({ reason: 'x'.repeat(501) }).success).toBe(
      false,
    );
    expect(closeWithoutDataRequestSchema.safeParse({}).success).toBe(false);
  });
});

describe('consulta del panel de avisos', () => {
  it('usa la página 1 y deja el tamaño de página sin valor cuando no se pide', () => {
    const parsed = noticesQuerySchema.parse({});
    expect(parsed.page).toBe(1);
    expect(parsed.pageSize).toBeUndefined();
    expect(parsed.status).toBeUndefined();
  });

  it('convierte la página y el tamaño desde texto de la URL', () => {
    const parsed = noticesQuerySchema.parse({ page: '3', pageSize: '20', seen: 'no' });
    expect(parsed).toMatchObject({ page: 3, pageSize: 20, seen: 'no' });
  });

  it('acepta solo los filtros del contrato', () => {
    expect(noticesQuerySchema.safeParse({ status: 'open', kind: 'round_missed' }).success).toBe(
      true,
    );
    expect(noticesQuerySchema.safeParse({ status: 'cerrado' }).success).toBe(false);
    expect(noticesQuerySchema.safeParse({ kind: 'desconocido' }).success).toBe(false);
    expect(noticesQuerySchema.safeParse({ seen: 'si' }).success).toBe(false);
    expect(noticesQuerySchema.safeParse({ siteId: '' }).success).toBe(false);
    expect(noticesQuerySchema.safeParse({ shiftId: 'x'.repeat(101) }).success).toBe(false);
  });

  it('acota la página a un rango válido y el tamaño a los valores ofrecidos', () => {
    expect(noticesQuerySchema.safeParse({ page: 0 }).success).toBe(false);
    expect(noticesQuerySchema.safeParse({ page: 100001 }).success).toBe(false);
    expect(noticesQuerySchema.safeParse({ page: 100000 }).success).toBe(true);
    expect(noticesQuerySchema.safeParse({ pageSize: 15 }).success).toBe(false);
    expect(noticesQuerySchema.safeParse({ pageSize: 50 }).success).toBe(true);
  });
});

describe('marcar avisos como vistos', () => {
  it('acepta filtros opcionales y rechaza claves de más', () => {
    expect(markNoticesSeenRequestSchema.safeParse({}).success).toBe(true);
    expect(
      markNoticesSeenRequestSchema.safeParse({ kind: 'shift_unsynced', siteId: 's1' }).success,
    ).toBe(true);
    expect(markNoticesSeenRequestSchema.safeParse({ kind: 'otro' }).success).toBe(false);
    expect(markNoticesSeenRequestSchema.safeParse({ shiftId: 'sh1' }).success).toBe(false);
    expect(markNoticesSeenRequestSchema.safeParse({ siteId: 'x'.repeat(101) }).success).toBe(false);
  });

  it('responde con una cantidad entera no negativa', () => {
    expect(markNoticesSeenResponseSchema.safeParse({ count: 0 }).success).toBe(true);
    expect(markNoticesSeenResponseSchema.safeParse({ count: -1 }).success).toBe(false);
    expect(markNoticesSeenResponseSchema.safeParse({ count: 1.5 }).success).toBe(false);
  });
});

describe('forma de un aviso', () => {
  it('acepta un aviso abierto con sus fechas en ISO', () => {
    expect(noticeSchema.safeParse(notice).success).toBe(true);
  });

  it('acepta un aviso resuelto con su causa y minutos para señalar', () => {
    const resolved = {
      ...notice,
      status: 'resolved',
      resolution: 'late_start',
      resolvedAt: '2026-11-01T10:30:00.000Z',
      seenAt: '2026-11-01T10:05:00.000Z',
      site: { name: 'Puesto Norte', minutesToSignal: 15 },
    };
    expect(noticeSchema.safeParse(resolved).success).toBe(true);
  });

  it('rechaza un estado, una causa o una fecha fuera del contrato', () => {
    expect(noticeSchema.safeParse({ ...notice, status: 'pendiente' }).success).toBe(false);
    expect(noticeSchema.safeParse({ ...notice, resolution: 'otra' }).success).toBe(false);
    expect(noticeSchema.safeParse({ ...notice, createdAt: '01/11/2026' }).success).toBe(false);
    expect(noticeSchema.safeParse({ ...notice, kind: 'panic' }).success).toBe(false);
  });

  it('exige los datos del puesto y del turno, y rechaza minutos negativos para señalar', () => {
    const { shift: _shift, ...withoutShift } = notice;
    expect(noticeSchema.safeParse(withoutShift).success).toBe(false);
    const badMinutes = noticeSchema.safeParse({
      ...notice,
      site: { name: 'Puesto Norte', minutesToSignal: -1 },
    });
    expect(badMinutes.success).toBe(false);
    expect(badMinutes.error?.issues[0]?.path).toEqual(['site', 'minutesToSignal']);
  });

  it('acepta cualquier JSON o null como detalle', () => {
    expect(noticeSchema.safeParse({ ...notice, details: null }).success).toBe(true);
    expect(noticeSchema.safeParse({ ...notice, details: ['x', 1, true] }).success).toBe(true);
  });
});

describe('listado de avisos', () => {
  it('acepta la lista con sus contadores y el total opcional', () => {
    expect(
      noticesListResponseSchema.safeParse({ items: [notice], openCount: 1, unseenOpenCount: 1 })
        .success,
    ).toBe(true);
    expect(
      noticesListResponseSchema.safeParse({
        items: [],
        total: 0,
        openCount: 0,
        unseenOpenCount: 0,
      }).success,
    ).toBe(true);
  });

  it('rechaza contadores negativos o items que no son avisos', () => {
    expect(
      noticesListResponseSchema.safeParse({ items: [], openCount: -1, unseenOpenCount: 0 }).success,
    ).toBe(false);
    expect(
      noticesListResponseSchema.safeParse({
        items: [{ id: 'n1' }],
        openCount: 0,
        unseenOpenCount: 0,
      }).success,
    ).toBe(false);
  });
});
