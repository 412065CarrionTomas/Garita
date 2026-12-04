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

/** Respuestas de /predios, /avisos, /avisos/:id y de marcar como vistos, según avisosState. */
export function installAvisosApi() {
  jest.mocked(apiGet).mockImplementation((path) => {
    if (path === '/predios')
      return Promise.resolve([
        { id: 'p1', name: 'Depósito Ruta 9' },
        { id: 'p2', name: 'Campo Los Álamos' },
      ] as never);
    if (path.startsWith('/avisos?')) {
      const params = new URLSearchParams(path.split('?')[1]);
      const items = avisosState.current.filter(
        (item) =>
          (!params.get('estado') || item.status === params.get('estado')) &&
          (!params.get('tipo') || item.kind === params.get('tipo')) &&
          (!params.get('predio') || item.siteId === params.get('predio')) &&
          (params.get('visto') !== 'no' || !item.seenAt),
      );
      return Promise.resolve({
        items,
        openCount: avisosState.current.filter((item) => item.status === 'open').length,
        unseenOpenCount: avisosState.current.filter(
          (item) => item.status === 'open' && !item.seenAt,
        ).length,
      } as never);
    }
    if (path.startsWith('/avisos/'))
      return Promise.resolve(
        avisosState.current.find((item) => item.id === path.split('/')[2]) as never,
      );
    if (path.startsWith('/ventanas-ronda/en-revision'))
      return Promise.resolve({ items: [], count: 0 } as never);
    if (path === '/incidentes/cola/cantidad') return Promise.resolve({ count: 0 } as never);
    return Promise.resolve([] as never);
  });
  jest.mocked(apiPost).mockImplementation((path) => {
    const id = path.split('/')[2];
    avisosState.current = avisosState.current.map((item) =>
      item.id === id ? { ...item, seenAt: '2030-01-02T02:00:00Z' } : item,
    );
    return Promise.resolve(avisosState.current.find((item) => item.id === id) as never);
  });
}

export function failFirst(match: (path: string) => boolean) {
  const serve = jest.mocked(apiGet).getMockImplementation();
  if (!serve) throw new Error('Falta el mock de apiGet');
  let failing = true;
  jest.mocked(apiGet).mockImplementation((path, schema) => {
    if (failing && match(path)) {
      failing = false;
      return Promise.reject(new Error('red'));
    }
    return serve(path, schema);
  });
}
