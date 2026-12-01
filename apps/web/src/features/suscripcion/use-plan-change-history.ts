import { useQuery } from '@tanstack/react-query';
import { planChangeHistorySchema } from '@garita/shared';
import { apiGet } from '@/lib/api-client';

/** Cambios de plan y pagos de diferencia; lo comparten el cambio de plan y los historiales. */
export function usePlanChangeHistory() {
  return useQuery({
    queryKey: ['suscripcion', 'cambios'],
    queryFn: () => apiGet('/suscripcion/historial', planChangeHistorySchema),
    // Solo sondea mientras haya un pago esperando o un cupo por actualizar.
    refetchInterval: (query) =>
      query.state.data?.payments.some((p) => p.status === 'pending' || p.amountUpdatePending)
        ? 10_000
        : false,
  });
}
