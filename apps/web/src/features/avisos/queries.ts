import { useQuery } from '@tanstack/react-query';
import { noticesListResponseSchema } from '@garita/shared';
import { apiGet } from '@/lib/api-client';

/** Cantidades de avisos abiertos y sin ver. Pide la página más chica: las filas no se usan. */
export function useOpenNotices(enabled: boolean) {
  return useQuery({
    queryKey: ['avisos', 'open'],
    queryFn: () => apiGet('/avisos?estado=open&porPagina=3', noticesListResponseSchema),
    enabled,
    refetchInterval: 30_000,
  });
}

/** Avisos abiertos de un turno. */
export function useShiftNotices(shiftId: string | undefined) {
  return useQuery({
    queryKey: ['avisos', 'turno', shiftId],
    queryFn: () =>
      apiGet(
        `/avisos?estado=open&turno=${encodeURIComponent(shiftId ?? '')}`,
        noticesListResponseSchema,
      ),
    enabled: Boolean(shiftId),
    refetchInterval: 30_000,
  });
}
