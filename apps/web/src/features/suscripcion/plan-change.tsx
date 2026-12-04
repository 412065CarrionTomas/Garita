import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  planChangeRequestSchema,
  planChangeResponseSchema,
  planChangeSimulationSchema,
  plansResponseSchema,
  guardSelectionRequiredSchema,
  type GuardSelection,
  type GuardSelectionRequired,
  type SubscriptionResponse,
} from '@garita/shared';
import { FloatingNotice } from '@/components/floating-notice';
import { Panel } from '@/components/panel';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/alert';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { ApiError, apiGet, apiPost } from '@/lib/api-client';
import { errorMessage } from '@/lib/error-message';
import { fullDateTime } from '@/lib/format-date';
import { useFloatingNotice } from '@/lib/use-floating-notice';
import { GuardSelectionStep } from './guard-selection-step';
import { openCheckoutTab, sendToCheckout } from './checkout-redirect';
import { formatMoney } from './money';
import { paymentDetail } from './payment-detail';
import { usePlanChangeHistory } from './use-plan-change-history';

export function PlanChange({
  subscription,
}: {
  subscription: NonNullable<SubscriptionResponse['subscription']>;
}) {
  const client = useQueryClient();
  const [planId, setPlanId] = useState('');
  const [selection, setSelection] = useState<GuardSelection>({
    guardsToKeep: [],
    shiftDecisions: [],
  });
  const [required, setRequired] = useState<GuardSelectionRequired | null>(null);
  const { notice, notify, close } = useFloatingNotice();
  const history = usePlanChangeHistory();
  const canChange = subscription.status === 'authorized' && !subscription.cancelAt;
  const plans = useQuery({
    queryKey: ['planes'],
    queryFn: () => apiGet('/planes', plansResponseSchema),
    enabled: canChange,
  });
  const simulation = useQuery({
    queryKey: ['simular-cambio-plan', subscription.id, subscription.plan.id, planId],
    queryFn: () =>
      apiGet(
        `/suscripcion/cambio-plan/simular?plan=${encodeURIComponent(planId)}`,
        planChangeSimulationSchema,
      ),
    enabled: canChange && Boolean(planId),
    staleTime: 0,
  });
  const needed = required ?? simulation.data?.guardSelectionRequired ?? null;
  const change = useMutation({
    mutationFn: (_tab: Window | null) =>
      apiPost(
        '/suscripcion/cambio-plan',
        { planId, ...(needed ? { guardSelection: selection } : {}) },
        planChangeRequestSchema,
        planChangeResponseSchema,
      ),
    onSuccess: (result, tab) => {
      if (result.initPoint) sendToCheckout(tab, result.initPoint);
      else {
        tab?.close();
        notify(`Cambio registrado. Rige desde el ${fullDateTime(result.effectiveAt)}.`);
      }
      setPlanId('');
      setRequired(null);
      void client.invalidateQueries({ queryKey: ['suscripcion'] });
      void client.invalidateQueries({ queryKey: ['cuenta'] });
    },
    onError: (error, tab) => {
      tab?.close();
      const result = guardSelectionRequiredSchema.safeParse(
        error instanceof ApiError ? error.body : null,
      );
      if (result.success) {
        setRequired(result.data);
        setSelection({ guardsToKeep: [], shiftDecisions: [] });
      }
    },
  });
  const pending = history.data?.payments.find((payment) => payment.status === 'pending');
  const updating = history.data?.payments.some((payment) => payment.amountUpdatePending);
  if (!canChange && !history.isError && !pending && !updating && !history.data?.pendingPlan)
    return null;
  return (
    <Panel title="Cambiar de plan">
      <div className="space-y-4 p-4">
        {history.isError && (
          <Alert variant="destructive">No se pudo consultar si hay un cambio pendiente.</Alert>
        )}
        {pending && (
          <Alert role="status">
            Hay un pago de {formatMoney(pending.amount)} pendiente.{' '}
            {pending.rejectionReason
              ? paymentDetail(pending.rejectionReason)
              : `El enlace vence el ${fullDateTime(pending.expiresAt)}; hasta que se resuelva no se puede pedir otro cambio.`}
          </Alert>
        )}
        {updating && (
          <Alert role="status">
            El cupo nuevo ya está disponible. Falta actualizar el débito mensual; se reintenta
            automáticamente.
          </Alert>
        )}
        {history.data?.pendingPlan && (
          <Alert>
            Baja a {history.data.pendingPlan.name} programada para el{' '}
            {history.data.pendingEffectiveAt
              ? fullDateTime(history.data.pendingEffectiveAt)
              : 'próximo ciclo'}
            . Las altas ya respetan el cupo menor.
            {canChange && ' Elegí el plan vigente para anularla.'}
          </Alert>
        )}
        {canChange && (
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (!simulation.data || change.isPending) return;
              change.mutate(
                simulation.data.type === 'upgrade' && simulation.data.amount !== '0.00'
                  ? openCheckoutTab()
                  : null,
              );
            }}
          >
            <div className="grid gap-2">
              <Label htmlFor="change-plan">Nuevo plan</Label>
              <NativeSelect
                id="change-plan"
                className="w-full"
                value={planId}
                disabled={change.isPending || Boolean(pending)}
                onChange={(event) => {
                  setPlanId(event.target.value);
                  setRequired(null);
                  setSelection({ guardsToKeep: [], shiftDecisions: [] });
                  change.reset();
                }}
              >
                <NativeSelectOption value="">Elegí un plan</NativeSelectOption>
                {plans.data
                  ?.filter((plan) => plan.id !== subscription.plan.id || history.data?.pendingPlan)
                  .map((plan) => (
                    <NativeSelectOption key={plan.id} value={plan.id}>
                      {plan.name} — {formatMoney(plan.monthlyPrice)} por mes, hasta {plan.maxGuards}{' '}
                      vigiladores
                    </NativeSelectOption>
                  ))}
              </NativeSelect>
            </div>
            {plans.isError && (
              <Alert variant="destructive">No se pudieron cargar los planes.</Alert>
            )}
            {planId && simulation.isPending && <p role="status">Calculando diferencia…</p>}
            {planId && simulation.isError && (
              <Alert variant="destructive">{errorMessage(simulation.error)}</Alert>
            )}
            {planId && simulation.data && (
              <div role="status" className="space-y-2">
                <p>
                  Diferencia a pagar: {formatMoney(simulation.data.amount)}. Rige desde el{' '}
                  {fullDateTime(simulation.data.effectiveAt)}.
                </p>
                <p>
                  {simulation.data.type === 'upgrade' && simulation.data.amount !== '0.00'
                    ? 'El cupo aumenta cuando Mercado Pago aprueba el pago; luego se actualiza el débito mensual.'
                    : simulation.data.type === 'downgrade'
                      ? 'Sin reintegro. El plan y las bajas de vigiladores se aplican en la fecha indicada.'
                      : 'No se genera un cobro de diferencia.'}
                </p>
              </div>
            )}
            {needed && (
              <div className="space-y-3">
                <p>
                  En este cambio, los vigiladores elegidos siguen activos y los demás se desactivan
                  desde el próximo ciclo indicado arriba.
                </p>
                <GuardSelectionStep required={needed} value={selection} onChange={setSelection} />
              </div>
            )}
            {change.error &&
              !guardSelectionRequiredSchema.safeParse(
                change.error instanceof ApiError ? change.error.body : undefined,
              ).success && <Alert variant="destructive">{errorMessage(change.error)}</Alert>}
            <Button
              disabled={
                !planId ||
                !simulation.data ||
                simulation.isFetching ||
                change.isPending ||
                Boolean(pending) ||
                Boolean(needed && selection.guardsToKeep.length === 0)
              }
            >
              {change.isPending ? 'Registrando…' : 'Confirmar cambio de plan'}
            </Button>
          </form>
        )}
        {notice && (
          <FloatingNotice key={notice.id} text={notice.text} tone={notice.tone} onClose={close} />
        )}
      </div>
    </Panel>
  );
}
