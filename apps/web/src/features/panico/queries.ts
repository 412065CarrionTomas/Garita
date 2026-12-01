import { useQuery } from '@tanstack/react-query';
import { panicAlertSummarySchema, type personnelUserSchema, usersPageSchema } from '@garita/shared';
import { z } from 'zod';
import { apiGet } from '@/lib/api-client';

export const panicListSchema = z.object({
  items: z.array(panicAlertSummarySchema),
  total: z.number(),
  activeCount: z.number(),
  /** Activas y confirmadas: las que falta resolver. Default: API anterior. */
  openCount: z.number().default(0),
  page: z.number(),
  pageSize: z.number(),
});
export const panicStatuses = {
  active: 'Activa',
  confirmed: 'Confirmada',
  resolved: 'Resuelta',
} as const;
export const panicOutcomes = {
  real_emergency: 'Emergencia real',
  false_alarm: 'Falsa alarma',
  test: 'Prueba',
} as const;

export function useActivePanicAlerts(enabled: boolean) {
  return useQuery({
    queryKey: ['panico', 'active'],
    queryFn: () => apiGet('/alertas-panico?estado=active&porPagina=50', panicListSchema),
    // Ante un error (p. ej. 500) se espacia el polling para no saturar la API.
    refetchInterval: (query) => (query.state.status === 'error' ? 60_000 : 15_000),
    enabled,
  });
}

/** Todos los vigiladores, también los dados de baja: el historial puede tener sus alertas. */
export async function loadAllGuards() {
  // Por id: un alta entre dos páginas corre los resultados y el mismo vigilador vendría dos veces.
  const guards = new Map<string, z.infer<typeof personnelUserSchema>>();
  let page = 1;
  let pages: number;
  do {
    const result = await apiGet(
      `/usuarios?rol=guard&orden=nombre&sentido=asc&porPagina=50&pagina=${page}`,
      usersPageSchema,
    );
    for (const guard of result.items) guards.set(guard.id, guard);
    pages = result.paginas;
    page++;
  } while (page <= pages);
  return [...guards.values()];
}
