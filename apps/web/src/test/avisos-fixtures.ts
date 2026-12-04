import type { noticeSchema } from '@garita/shared';
import type { z } from 'zod';
import { apiGet, apiPost } from '@/lib/api-client';

export const notice: z.infer<typeof noticeSchema> = {
  id: 'n1',
  companyId: 'company1',
  siteId: 'p1',
  shiftId: 's1',
  kind: 'round_missed',
  subjectId: 'w1',
  key: 'round_missed:w1',
  status: 'open',
  resolution: null,
  details: {
    missingPoints: ['Portón norte'],
    severityLevel: 'media',
    occurredAt: '2030-01-02T01:00:00Z',
  },
  createdAt: '2030-01-02T01:05:00Z',
  resolvedAt: null,
  seenAt: null,
  site: { name: 'Depósito Ruta 9' },
  shift: { startsAt: '2030-01-01T20:00:00Z', endsAt: '2030-01-02T08:00:00Z' },
};
export const unsynced: z.infer<typeof noticeSchema> = {
  ...notice,
  id: 'n2',
  kind: 'shift_unsynced',
  subjectId: 's2',
  shiftId: 's2',
  siteId: 'p2',
  site: { name: 'Campo Los Álamos' },
  key: 'shift_unsynced:s2',
  details: null,
};
/** Avisos que la API devuelve en cada test; cada test los cambia para su escenario. */
export const avisosState = { current: [notice, unsynced] as z.infer<typeof noticeSchema>[] };

/** Cuerpo de la API para cada ruta de los tests de avisos; lo que no está mockeado falla explícito. */
function bodyFor(path: string): unknown {
  if (path === '/predios')
    return [
      { id: 'p1', name: 'Depósito Ruta 9' },
      { id: 'p2', name: 'Campo Los Álamos' },
    ];
  if (path.startsWith('/avisos?')) {
    const params = new URLSearchParams(path.split('?')[1]);
    const items = avisosState.current.filter(
      (item) =>
        (!params.get('estado') || item.status === params.get('estado')) &&
        (!params.get('tipo') || item.kind === params.get('tipo')) &&
        (!params.get('predio') || item.siteId === params.get('predio')) &&
        (params.get('visto') !== 'no' || !item.seenAt),
    );
    return {
      items,
      openCount: avisosState.current.filter((item) => item.status === 'open').length,
      unseenOpenCount: avisosState.current.filter((item) => item.status === 'open' && !item.seenAt)
        .length,
    };
  }
  if (path.startsWith('/avisos/'))
    return avisosState.current.find((item) => item.id === path.split('/')[2]);
  if (path === '/auth/me')
    return {
      id: 'u1',
      firstName: 'Ana',
      lastName: 'López',
      email: 'ana@example.com',
      role: 'supervisor',
      status: 'active',
      company: { id: 'company1', name: 'Norte' },
      allowedChannels: ['web'],
    };
  if (path === '/incidentes/cola/cantidad' || path === '/ventanas-ronda/en-revision/cantidad')
    return { count: 0 };
  if (path.startsWith('/ventanas-ronda/en-revision'))
    return { timezone: 'UTC', count: 0, overdue: 0, resolvedLastDay: 0, total: 0, items: [] };
  throw new Error(`Ruta sin respuesta en los tests de avisos: ${path}`);
}

/** Respuestas de la API según avisosState; cada una pasa por su esquema, como con la API real. */
export function installAvisosApi() {
  avisosState.current = [notice, unsynced];
  jest.mocked(apiGet).mockImplementation(
    (path, schema) =>
      new Promise((resolve) => {
        resolve(schema.parse(bodyFor(path)));
      }),
  );
  jest.mocked(apiPost).mockImplementation((path, _body, _requestSchema, responseSchema) => {
    const seen = /^\/avisos\/([^/]+)\/marcar-visto$/.exec(path);
    if (!seen) throw new Error(`Ruta POST sin respuesta en los tests de avisos: ${path}`);
    const id = seen[1];
    avisosState.current = avisosState.current.map((item) =>
      item.id === id ? { ...item, seenAt: '2030-01-02T02:00:00Z' } : item,
    );
    return Promise.resolve(
      responseSchema.parse(avisosState.current.find((item) => item.id === id)),
    );
  });
}

/**
 * Hace fallar a la API en las rutas que cumplan `match` hasta que el test llame a `recover`.
 * Sigue fallando en las reconsultas automáticas, así el error queda hasta el reintento.
 */
export function failUntilRecovered(match: (path: string) => boolean) {
  const serve = jest.mocked(apiGet).getMockImplementation();
  if (!serve) throw new Error('Falta el mock de apiGet');
  let failing = true;
  jest
    .mocked(apiGet)
    .mockImplementation((path, schema) =>
      failing && match(path) ? Promise.reject(new Error('red')) : serve(path, schema),
    );
  return () => {
    failing = false;
  };
}
