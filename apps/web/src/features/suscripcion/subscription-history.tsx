import { type SubscriptionChargeStatus, type SubscriptionResponse } from '@garita/shared';
import { DataTable } from '@/components/data-table';
import { EmptyState } from '@/components/empty-state';
import { Panel } from '@/components/panel';
import { StatusBadge, type StatusTone } from '@/components/status-badge';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { fullDate, fullDateTime } from '@/lib/format-date';
import { formatMoney } from './money';
import { paymentDetail } from './payment-detail';
import { usePlanChangeHistory } from './use-plan-change-history';

type Subscription = NonNullable<SubscriptionResponse['subscription']>;

const CHARGE_STATUS: Record<SubscriptionChargeStatus, { label: string; tone: StatusTone }> = {
  approved: { label: 'Aprobado', tone: 'success' },
  rejected: { label: 'Rechazado', tone: 'danger' },
  pending: { label: 'Pendiente', tone: 'neutral' },
};
const CHANGE_LABELS = {
  upgrade: 'Subida de plan',
  downgrade_scheduled: 'Baja programada',
  downgrade_applied: 'Baja aplicada',
  cancellation: 'Cancelación',
  cancellation_reverted: 'Cancelación revertida',
};

interface Movement {
  id: string;
  type: 'Mensual' | 'Diferencia de plan';
  /** Cuándo se cobró o, si todavía no, cuándo se generó. */
  date: string | null;
  charged: boolean;
  amount: string;
  status: SubscriptionChargeStatus;
  detail: string;
}

const time = (iso: string | null) => (iso ? Date.parse(iso) : Number.MAX_SAFE_INTEGER);

/** Todo lo que se cobró o se intentó cobrar: el débito mensual y las diferencias por cambiar de plan. */
export function ChargesPanel({ subscription }: { subscription: Subscription }) {
  const history = usePlanChangeHistory();
  const movements: Movement[] = [
    ...subscription.charges.map((charge): Movement => ({
      id: `charge-${charge.id}`,
      type: 'Mensual',
      date: charge.chargedAt ?? charge.createdAt ?? null,
      charged: charge.chargedAt !== null,
      amount: charge.amount,
      status: charge.status,
      detail: paymentDetail(charge.statusDetail),
    })),
    ...(history.data?.payments ?? []).map((payment): Movement => ({
      id: `payment-${payment.id}`,
      type: 'Diferencia de plan',
      date: payment.createdAt ?? null,
      charged: payment.status === 'approved',
      amount: payment.amount,
      status: payment.status,
      // El motivo va primero: un pendiente con reintegro pendiente no es solo un enlace que vence.
      detail: payment.rejectionReason
        ? paymentDetail(payment.rejectionReason)
        : payment.status === 'pending'
          ? `El enlace vence el ${fullDateTime(payment.expiresAt)}`
          : '—',
    })),
    // Lo más nuevo primero; lo que no tiene fecha todavía no se cobró.
  ].sort((a, b) => time(b.date) - time(a.date));
  return (
    <Panel title="Cobros">
      {history.isError && (
        <Alert variant="destructive" className="m-4 w-auto">
          No se pudieron cargar las diferencias de plan.{' '}
          <Button variant="outline" size="sm" onClick={() => void history.refetch()}>
            Reintentar
          </Button>
        </Alert>
      )}
      {movements.length === 0 ? (
        history.isPending ? (
          <div role="status" className="p-4">
            <span className="sr-only">Cargando los cobros…</span>
            <Skeleton className="h-16 w-full" />
          </div>
        ) : history.isError ? null : (
          <EmptyState
            className="m-4"
            title="Todavía no hay cobros"
            description="Cada débito mensual aparece acá con su resultado."
          />
        )
      ) : (
        <DataTable
          label="Cobros"
          paginated="cobros"
          rows={movements}
          getRowId={(row) => row.id}
          columns={[
            {
              id: 'date',
              header: 'Fecha',
              type: 'date',
              width: 136,
              value: (row) => row.date,
              className: 'tabular-nums',
              cell: (row) =>
                row.date ? (
                  <span title={row.charged ? undefined : 'Fecha en que se generó'}>
                    {fullDate(row.date)}
                  </span>
                ) : (
                  '—'
                ),
            },
            { id: 'type', header: 'Tipo', width: 200, value: (row) => row.type },
            {
              id: 'amount',
              header: 'Monto',
              type: 'number',
              align: 'right',
              width: 168,
              value: (row) => Number(row.amount),
              className: 't-numeral',
              cell: (row) => formatMoney(row.amount),
            },
            {
              id: 'status',
              header: 'Estado',
              width: 160,
              value: (row) => CHARGE_STATUS[row.status].label,
              cell: (row) => (
                <StatusBadge tone={CHARGE_STATUS[row.status].tone}>
                  {CHARGE_STATUS[row.status].label}
                </StatusBadge>
              ),
            },
            { id: 'detail', header: 'Detalle', value: (row) => row.detail },
          ]}
        />
      )}
    </Panel>
  );
}

/** Quién cambió el plan o canceló, cuándo rige y por qué. */
export function ChangesPanel() {
  const history = usePlanChangeHistory();
  return (
    <Panel title="Historial de cambios">
      {history.isPending ? (
        <div role="status" className="p-4">
          <span className="sr-only">Cargando el historial…</span>
          <Skeleton className="h-16 w-full" />
        </div>
      ) : history.isError ? (
        <Alert variant="destructive" className="m-4 w-auto">
          No se pudo cargar el historial de cambios.{' '}
          <Button variant="outline" size="sm" onClick={() => void history.refetch()}>
            Reintentar
          </Button>
        </Alert>
      ) : history.data.changes.length === 0 ? (
        <p className="p-4 text-base">Todavía no hay cambios registrados.</p>
      ) : (
        <DataTable
          label="Historial de cambios"
          paginated="cambios"
          rows={history.data.changes}
          getRowId={(row) => row.id}
          columns={[
            {
              id: 'effective',
              header: 'Rige desde',
              type: 'date',
              width: 168,
              value: (row) => row.effectiveAt,
              className: 'tabular-nums',
              cell: (row) => fullDateTime(row.effectiveAt),
            },
            {
              id: 'type',
              header: 'Cambio',
              width: 200,
              className: 'font-semibold',
              value: (row) => CHANGE_LABELS[row.type],
            },
            { id: 'plan', header: 'Plan', width: 200, value: (row) => row.planName },
            { id: 'admin', header: 'Administrador', width: 200, value: (row) => row.adminName },
            {
              id: 'reason',
              header: 'Motivo',
              value: (row) => row.reason,
              cell: (row) => row.reason ?? '—',
            },
          ]}
        />
      )}
    </Panel>
  );
}
