import { useQuery } from '@tanstack/react-query';
import { planChangeHistorySchema } from '@garita/shared';
import { apiGet } from '@/lib/api-client';

/** Cambios de plan y pagos de diferencia; lo comparten el cambio de plan y los historiales. */
export function usePlanChangeHistory() {
  return useQuery({
    queryKey: ['suscripcion', 'cambios'],
    queryFn: () => apiGet('/suscripcion/historial', planChangeHistorySchema),
    refetchInterval: 10_000,
  });
}
