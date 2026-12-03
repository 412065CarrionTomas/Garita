import {
  computePortalCompliance,
  medianMs,
  PORTAL_STATUS_LABELS,
  PORTAL_VERIFICATION_MESSAGE,
  portalDaySchema,
  portalDayQuerySchema,
  portalEmergenciesSchema,
  portalIncidentsSchema,
  portalListQuerySchema,
  portalPhotosSchema,
  portalSitesSchema,
  portalTotalsFromCounts,
  previousPeriod,
  portalRoundStatus,
  portalRoundsSchema,
  portalQuerySchema,
} from './portal';
import { ROUND_WINDOW_STATUSES } from './supervision/window-status';

it('traduce demora y observaciones a completa y oculta sincronización y estados en curso', () => {
  expect(ROUND_WINDOW_STATUSES.map(portalRoundStatus)).toEqual([
    null,
    null,
    null,
    'completa',
    'completa',
    'incompleta',
    'no_realizada',
    null,
    'en_verificacion',
  ]);
});
it('usa HU-25: 18/20 = 90%, con dos revisiones aparte, sin campos internos', () => {
  const period = { desde: '2026-10-01', hasta: '2026-11-01' };
  const windows = Array.from({ length: 24 }, (_, i) => ({
    startsAt: '2026-10-01T10:00:00Z',
    endsAt: '2026-10-01T11:00:00Z',
    site: { id: 'p1', name: 'Depósito Ruta 9' },
    status:
      i < 17
        ? ('complete' as const)
        : i === 17
          ? ('complete_late' as const)
          : i === 18
            ? ('incomplete' as const)
            : i === 19
              ? ('not_done' as const)
              : i < 22
                ? ('in_review' as const)
                : i === 22
                  ? ('pending_sync' as const)
                  : ('in_progress' as const),
    severityLevel: 'grave',
  }));
  const result = computePortalCompliance(windows, 'UTC', period);
  expect(result.totals).toEqual({
    completa: 18,
    incompleta: 1,
    no_realizada: 1,
    en_verificacion: 2,
    evaluated: 20,
    percentage: 90,
  });
  expect(result.daily).toHaveLength(31);
  expect(result.bySite).toEqual([
    { site: { id: 'p1', name: 'Depósito Ruta 9' }, totals: result.totals },
  ]);
  // Contar por estado da lo mismo que recorrer las ventanas.
  const counts: Partial<Record<(typeof windows)[number]['status'], number>> = {};
  for (const window of windows) counts[window.status] = (counts[window.status] ?? 0) + 1;
  expect(portalTotalsFromCounts(counts)).toEqual(result.totals);
  const withPrevious = { ...result, previous: { ...period, totals: result.totals } };
  expect(portalRoundsSchema.parse(withPrevious)).toEqual(withPrevious);
  expect(JSON.stringify(result)).not.toMatch(/grave|severity|late|pending_sync|guard/);
  expect(computePortalCompliance([], 'UTC', period).totals.percentage).toBeNull();
});
it('rechaza 13 meses, fechas inválidas y selectores de cliente inyectados', () => {
  expect(portalQuerySchema.safeParse({ desde: '2025-10-01', hasta: '2026-11-01' }).success).toBe(
    false,
  );
  expect(portalQuerySchema.safeParse({ desde: '2026-02-30', hasta: '2026-03-01' }).success).toBe(
    false,
  );
  expect(portalQuerySchema.safeParse({ cliente: 'other' }).success).toBe(false);
});
it('compara contra el período anterior de igual duración y calcula la mediana', () => {
  expect(previousPeriod({ desde: '2026-11-01', hasta: '2026-12-01' })).toEqual({
    desde: '2026-10-02',
    hasta: '2026-11-01',
  });
  expect(previousPeriod({ desde: '2026-03-01', hasta: '2026-03-08' })).toEqual({
    desde: '2026-02-22',
    hasta: '2026-03-01',
  });
  expect(medianMs([])).toBeNull();
  expect(medianMs([30, 10, 20])).toBe(20);
  expect(medianMs([40, 10, 20, 30])).toBe(25);
});

it('cuenta en cero los estados sin cantidad y no calcula porcentaje sin ventanas evaluadas', () => {
  expect(portalTotalsFromCounts({})).toEqual({
    completa: 0,
    incompleta: 0,
    no_realizada: 0,
    en_verificacion: 0,
    evaluated: 0,
    percentage: null,
  });
  // Una completa con demora y dos en revisión: la revisión no entra en el porcentaje.
  expect(portalTotalsFromCounts({ complete_late: 1, in_review: 2 })).toEqual({
    completa: 1,
    incompleta: 0,
    no_realizada: 0,
    en_verificacion: 2,
    evaluated: 1,
    percentage: 100,
  });
});

it('expone las etiquetas del portal y el aviso de verificación', () => {
  expect(PORTAL_STATUS_LABELS).toEqual({
    completa: 'Completa',
    incompleta: 'Incompleta',
    no_realizada: 'No realizada',
    en_verificacion: 'En verificación',
  });
  expect(PORTAL_VERIFICATION_MESSAGE).toBe(
    'El porcentaje se actualiza cuando la empresa termina de verificarlas',
  );
});

it('pagina el listado del portal con 10 filas por defecto y hasta 100', () => {
  expect(portalListQuerySchema.parse({ desde: '2026-10-01', hasta: '2026-10-31' })).toMatchObject({
    page: 1,
    pageSize: 10,
  });
  expect(
    portalListQuerySchema.safeParse({ desde: '2026-10-01', hasta: '2026-10-31', pageSize: 101 })
      .success,
  ).toBe(false);
});

it('pide un día concreto, con predio opcional, y rechaza fechas o campos extra', () => {
  expect(portalDayQuerySchema.parse({ fecha: '2026-10-05' })).toMatchObject({
    fecha: '2026-10-05',
    page: 1,
    pageSize: 10,
  });
  expect(portalDayQuerySchema.safeParse({ fecha: '2026-10-05', predio: 'p1' }).success).toBe(true);
  expect(portalDayQuerySchema.safeParse({ fecha: '05/10/2026' }).success).toBe(false);
  expect(portalDayQuerySchema.safeParse({ fecha: '2026-10-05', predio: '' }).success).toBe(false);
  expect(portalDayQuerySchema.safeParse({ fecha: '2026-10-05', cliente: 'x' }).success).toBe(false);
});

it('valida las respuestas de rondas del día, incidentes, fotos, emergencias y predios', () => {
  const site = { id: 'p1', name: 'Depósito Ruta 9' };
  const page = { total: 1, page: 1, pageSize: 10 };
  expect(
    portalDaySchema.safeParse({
      ...page,
      items: [
        {
          startsAt: '2026-10-05T10:00:00.000Z',
          endsAt: '2026-10-05T11:00:00.000Z',
          site,
          status: 'en_verificacion',
        },
      ],
    }).success,
  ).toBe(true);
  expect(
    portalDaySchema.safeParse({
      ...page,
      items: [
        {
          startsAt: '2026-10-05T10:00:00.000Z',
          endsAt: '2026-10-05T11:00:00.000Z',
          site,
          status: 'pendiente',
        },
      ],
    }).success,
  ).toBe(false);

  const incidents = {
    ...page,
    items: [
      {
        id: 'i1',
        type: 'intrusion',
        occurredAt: '2026-10-05T10:00:00.000Z',
        site,
        clientNote: null,
        photoCount: 0,
      },
    ],
    summary: { withPhotos: 0, topType: null },
  };
  expect(portalIncidentsSchema.safeParse(incidents).success).toBe(true);
  expect(
    portalIncidentsSchema.safeParse({
      ...incidents,
      summary: { withPhotos: 0, topType: { type: 'otro', count: 1 } },
    }).success,
  ).toBe(false);

  expect(
    portalPhotosSchema.safeParse([
      {
        thumbnailUrl: 'https://res.cloudinary.com/g/t.jpg',
        fullUrl: 'https://res.cloudinary.com/g/f.jpg',
      },
    ]).success,
  ).toBe(true);
  // Cada URL inválida por separado: si una dejara de validarse, la otra seguiría marcando el error.
  expect(
    portalPhotosSchema.safeParse([
      { thumbnailUrl: 'foto', fullUrl: 'https://res.cloudinary.com/g/f.jpg' },
    ]).success,
  ).toBe(false);
  expect(
    portalPhotosSchema.safeParse([
      { thumbnailUrl: 'https://res.cloudinary.com/g/t.jpg', fullUrl: 'foto' },
    ]).success,
  ).toBe(false);

  const emergencies = {
    ...page,
    items: [{ triggeredAt: '2026-10-05T10:00:00.000Z', site, responseTimeMs: 120000 }],
    summary: { medianMs: 120000, maxMs: 120000 },
  };
  expect(portalEmergenciesSchema.safeParse(emergencies).success).toBe(true);
  expect(
    portalEmergenciesSchema.safeParse({ ...emergencies, summary: { medianMs: null, maxMs: null } })
      .success,
  ).toBe(true);
  expect(
    portalEmergenciesSchema.safeParse({
      ...emergencies,
      items: [{ ...emergencies.items[0], responseTimeMs: -1 }],
    }).success,
  ).toBe(false);

  expect(portalSitesSchema.safeParse([site]).success).toBe(true);
  expect(portalSitesSchema.safeParse([{ id: 'p1' }]).success).toBe(false);
});

it('rechaza campos internos filtrados en las respuestas del portal', () => {
  const period = { desde: '2026-10-01', hasta: '2026-11-01' };
  const site = { id: 'p1', name: 'Depósito Ruta 9' };
  const totals = portalTotalsFromCounts({});
  const rounds = {
    ...computePortalCompliance([], 'UTC', period),
    previous: { ...period, totals },
  };
  expect(portalRoundsSchema.safeParse(rounds).success).toBe(true);
  expect(portalRoundsSchema.safeParse({ ...rounds, guardId: 'g1' }).success).toBe(false);
  expect(
    portalRoundsSchema.safeParse({
      ...rounds,
      bySite: [{ site: { ...site, guard: 'Ana' }, totals }],
    }).success,
  ).toBe(false);

  const item = {
    startsAt: '2026-10-05T10:00:00.000Z',
    endsAt: '2026-10-05T11:00:00.000Z',
    site,
    status: 'completa',
  };
  const day = { total: 1, page: 1, pageSize: 10, items: [item] };
  expect(portalDaySchema.safeParse(day).success).toBe(true);
  expect(portalDaySchema.safeParse({ ...day, items: [{ ...item, guardId: 'g1' }] }).success).toBe(
    false,
  );

  const incident = {
    id: 'i1',
    type: 'intrusion',
    occurredAt: '2026-10-05T10:00:00.000Z',
    site,
    clientNote: null,
    photoCount: 0,
  };
  const incidents = {
    total: 1,
    page: 1,
    pageSize: 10,
    items: [incident],
    summary: { withPhotos: 0, topType: null },
  };
  expect(portalIncidentsSchema.safeParse(incidents).success).toBe(true);
  expect(
    portalIncidentsSchema.safeParse({
      ...incidents,
      items: [{ ...incident, internalComment: 'revisar' }],
    }).success,
  ).toBe(false);

  const photo = {
    thumbnailUrl: 'https://res.cloudinary.com/g/t.jpg',
    fullUrl: 'https://res.cloudinary.com/g/f.jpg',
  };
  expect(portalPhotosSchema.safeParse([{ ...photo, uploadedBy: 'u1' }]).success).toBe(false);

  const emergency = { triggeredAt: '2026-10-05T10:00:00.000Z', site, responseTimeMs: 120000 };
  const emergencies = {
    total: 1,
    page: 1,
    pageSize: 10,
    items: [emergency],
    summary: { medianMs: 120000, maxMs: 120000 },
  };
  expect(portalEmergenciesSchema.safeParse(emergencies).success).toBe(true);
  expect(
    portalEmergenciesSchema.safeParse({
      ...emergencies,
      items: [{ ...emergency, guardName: 'Ana' }],
    }).success,
  ).toBe(false);

  expect(portalSitesSchema.safeParse([{ ...site, clientId: 'c1' }]).success).toBe(false);
});
