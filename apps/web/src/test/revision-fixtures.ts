import { screen } from '@testing-library/react';
import { apiGet } from '@/lib/api-client';

export const record = {
  id: 'r1',
  checkpointName: 'Portón',
  occurredAtDevice: '2026-01-01T10:10:00Z',
  invalidated: false,
  method: 'qr',
  radiusMeters: 30,
  accuracyMeters: 10,
  distanceMeters: 445,
  flags: [{ type: 'simulated_location', severity: 'grave', reason: null, details: null }],
};
export const detail = {
  id: 'w1',
  shiftId: 's1',
  siteName: 'Depósito',
  roundName: 'Perimetral',
  timezone: 'UTC',
  status: 'in_review',
  severityLevel: 'grave',
  startsAt: '2026-01-01T10:00:00Z',
  endsAt: '2026-01-01T11:00:00Z',
  inReviewSince: '2026-01-01T11:15:00Z',
  windowIndex: 0,
  recordedCount: 2,
  expectedCount: 2,
  guardName: 'Juan Gómez',
  guardHistory: { days: 30, records: 120, graveFlags: 4, invalidatedRecords: 1 },
  records: [
    record,
    { ...record, id: 'r2', checkpointName: 'Galpón', distanceMeters: 5, flags: [] },
  ],
  decisions: [],
};
export const item = (id: string, round: string) => ({
  id,
  status: 'in_review',
  severityLevel: 'grave',
  startsAt: detail.startsAt,
  endsAt: detail.endsAt,
  inReviewSince: detail.inReviewSince,
  windowIndex: 0,
  recordedCount: 2,
  expectedCount: 2,
  overdue: true,
  shift: { id: 's1', site: { id: 'p1', name: 'Depósito' } },
  round: { name: round },
  guardName: 'Juan Gómez',
  flags: { grave: 1, media: 0, leve: 0, types: ['simulated_location'] },
  resolution: null,
});
export const queue = {
  timezone: 'UTC',
  count: 2,
  overdue: 2,
  resolvedLastDay: 0,
  total: 2,
  items: [item('w1', 'Perimetral'), item('w2', 'Interna')],
};

/** Instala las respuestas de la API de la bandeja y de la ventana, validadas con su esquema. */
export function installRevisionApi(windowBody: object, queueBody: object) {
  jest.mocked(apiGet).mockImplementation((url, schema) => {
    const body = url.startsWith('/ventanas-ronda/en-revision')
      ? queueBody
      : url.startsWith('/predios')
        ? [{ id: 'p1', name: 'Depósito' }]
        : windowBody;
    return Promise.resolve(schema.parse(body) as never);
  });
}

/** Una ventana con las marcas dadas; cada lectura se llama `Punto <id>` para ubicarla en la lista. */
export const withFlags = (id: string, flags: object[], extra: object = {}) => ({
  ...record,
  id,
  checkpointName: `Punto ${id}`,
  flags,
  ...extra,
});

/** Tarjeta de una lectura, buscada por su nombre de punto. */
export const cardOf = (checkpointName: string) => {
  const card = screen.getByText(checkpointName).closest('li');
  if (!card) throw new Error(`Falta la tarjeta de ${checkpointName}`);
  return card;
};

/** Direcciones que la bandeja pidió a la API, en orden. */
export const queueRequests = () =>
  jest
    .mocked(apiGet)
    .mock.calls.map(([url]) => url)
    .filter((url) => url.startsWith('/ventanas-ronda/en-revision'));
