import { delay, foja, shiftDetailSchema, syncLabel, time } from './contracts';

const SCHEDULED = { startsAt: '2030-01-01T20:00:00Z', endsAt: '2030-01-02T08:00:00Z' };

/** Detalle válido según el contrato de la API; lo que no se pasa queda vacío. */
function detailWith(overrides: Record<string, unknown>) {
  return shiftDetailSchema.parse({
    id: 's1',
    site: {
      id: 'p1',
      name: 'Depósito Ruta 9',
      connectivityType: 'with_signal',
      minutesToSignal: null,
    },
    status: 'in_progress',
    scheduled: SCHEDULED,
    actual: {
      startedAt: SCHEDULED.startsAt,
      closedAt: null,
      closedEarly: false,
      closeReason: null,
      closedBy: null,
    },
    syncStatus: null,
    phoneWithoutNfc: false,
    assignments: [],
    rounds: [],
    routes: [],
    windows: [],
    points: [],
    route: [],
    records: [],
    rejectedAttempts: [],
    canCover: false,
    ...overrides,
  });
}

describe('delay', () => {
  const from = '2030-01-01T20:00:00Z';

  it.each([
    ['2030-01-01T20:12:30Z', '12 min'],
    ['2030-01-01T21:05:00Z', '1 h 05 min'],
    ['2030-01-01T22:00:00Z', '2 h 00 min'],
  ])('desde las 20:00 hasta %s la demora es %s', (to, expected) => {
    expect(delay(from, new Date(to))).toBe(expected);
  });

  it('no hay demora si llegó a tiempo, antes o con una fecha inválida', () => {
    expect(delay(from, new Date('2030-01-01T20:00:00Z'))).toBeNull();
    expect(delay(from, new Date('2030-01-01T19:59:00Z'))).toBeNull();
    expect(delay('no es una fecha', new Date('2030-01-01T21:00:00Z'))).toBeNull();
  });
});

describe('syncLabel', () => {
  const since = '2030-01-01T22:05:00Z';
  const deadline = '2030-01-01T18:20:00Z';

  it.each([
    [{ status: 'al_dia' } as const, 'Al día'],
    [{ status: 'sincronizando', pendingCount: 3 } as const, 'Sincronizando (quedan 3 eventos)'],
    [
      { status: 'sin_contacto', since, pendingCount: 2 } as const,
      `Sin contacto desde ${time(since)} (quedan 2 eventos)`,
    ],
    [
      { status: 'esperando_hasta', deadline } as const,
      `Esperando sincronización hasta ${time(deadline)}`,
    ],
    [{ status: 'sin_sincronizar' } as const, 'Sin sincronizar'],
    [{ status: 'completo' } as const, 'Completo'],
    [{ status: 'cerrado_sin_datos' } as const, 'Cerrado sin datos'],
  ])('el estado %j se lee "%s"', (value, label) => {
    expect(syncLabel(value)).toBe(label);
  });

  it('sin estado de sincronización no hay texto', () => {
    expect(syncLabel(null)).toBeNull();
  });
});

describe('foja', () => {
  const points = [
    { id: 'c1', name: 'Portón', latitude: -34, longitude: -58, registered: true },
    { id: 'c2', name: 'Patio', latitude: -34, longitude: -58, registered: false },
    { id: 'c3', name: 'Depósito', latitude: -34, longitude: -58, registered: false },
  ];

  it('en curso, el primer punto sin registrar es el próximo y se toma la primera hora registrada', () => {
    const result = foja(
      detailWith({
        status: 'in_progress',
        points,
        records: [
          { id: 'r1', checkpointId: 'c1', occurredAtDevice: '2030-01-01T20:10:00Z', flags: [] },
          { id: 'r2', checkpointId: 'c1', occurredAtDevice: '2030-01-01T20:05:00Z', flags: [] },
        ],
      }),
    );
    expect(result.path.map((point) => point.status)).toEqual(['done', 'next', 'pending']);
    expect(result.rows[0]).toMatchObject({
      id: 'c1',
      registeredAt: time('2030-01-01T20:05:00Z'),
      status: 'done',
    });
    expect(result.rows[1]).toMatchObject({ id: 'c2', registeredAt: null, status: 'next' });
    expect(result.rows[2]).toMatchObject({ id: 'c3', status: 'pending' });
    expect(result.done).toBe(1);
  });

  it('un turno cerrado deja como faltantes los puntos sin registrar', () => {
    const result = foja(detailWith({ status: 'closed', points }));
    expect(result.path.map((point) => point.status)).toEqual(['done', 'missed', 'missed']);
  });

  it('un turno sin cobertura también deja faltantes los puntos', () => {
    const result = foja(detailWith({ status: 'uncovered', points }));
    expect(result.path.map((point) => point.status)).toEqual(['done', 'missed', 'missed']);
  });

  it('un turno que todavía no empezó no tiene próximo punto: todo está pendiente', () => {
    const result = foja(
      detailWith({
        status: 'scheduled',
        points: points.map((point) => ({ ...point, registered: false })),
      }),
    );
    expect(result.path.map((point) => point.status)).toEqual(['pending', 'pending', 'pending']);
    expect(result.rows.every((row) => row.scheduledAt === '—')).toBe(true);
  });
});
