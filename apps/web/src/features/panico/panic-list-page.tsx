import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { z } from 'zod';
import { DataTable } from '@/components/data-table';
import { DateRangeFilter } from '@/components/date-range-filter';
import { FilterBar, FilterSelect } from '@/components/filter-bar';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { EmptyState } from '@/components/empty-state';
import { SegmentedFilter } from '@/components/segmented-filter';
import { StatusBadge } from '@/components/status-badge';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { apiGet } from '@/lib/api-client';
import { durationText, fullDateTime, shortDateTime } from '@/lib/format-date';
import { DEFAULT_PAGE_SIZE, lastPage, type PageSize } from '@/lib/page-items';
import { loadAvailableGuards } from '../personal/available-guards';
import { todayIn } from '../turnos/shift-utils';
import { panicListSchema, panicOutcomes, panicStatuses } from './queries';
import { SmsBadges } from './sms-badges';

type Status = keyof typeof panicStatuses | 'open' | '';
type PanicAlert = z.infer<typeof panicListSchema>['items'][number];

const DEFAULT_TIMEZONE = 'America/Argentina/Buenos_Aires';
const STATUS_OPTIONS: { value: Status; label: string }[] = [
  { value: 'open', label: 'Sin resolver' },
  { value: 'active', label: 'Activas' },
  { value: 'confirmed', label: 'Confirmadas' },
  { value: 'resolved', label: 'Resueltas' },
  { value: '', label: 'Todas' },
];
const STATUS_TONE = { active: 'danger', confirmed: 'warning', resolved: 'success' } as const;
const FILTERS = {
  estado: 'open' as Status,
  predio: '',
  vigilador: '',
  desde: '',
  hasta: '',
  pagina: 1,
  porPagina: DEFAULT_PAGE_SIZE,
};

const elapsed = (from: string, to: string | number) =>
  durationText(new Date(to).getTime() - Date.parse(from));
/** Cómo llegó, en una línea. El SMS puede tardar bastante más que la app. */
const channelText = (alert: PanicAlert) =>
  `${alert.channel === 'sms' ? 'SMS' : 'App'}, en ${elapsed(alert.triggeredAt, alert.receivedAt)}`;

export function PanicListPage() {
  const [filters, setFilters] = useState(FILTERS);
  const change = (next: Partial<typeof FILTERS>) => {
    setFilters((old) => ({ ...old, pagina: 1, ...next }));
  };
  const params = new URLSearchParams({
    pagina: String(filters.pagina),
    porPagina: String(filters.porPagina),
  });
  for (const key of ['estado', 'predio', 'vigilador', 'desde', 'hasta'] as const)
    if (filters[key]) params.set(key, filters[key]);
  const list = useQuery({
    queryKey: ['panico', 'list', filters],
    queryFn: () => apiGet(`/alertas-panico?${params}`, panicListSchema),
    // Cambiar un filtro no vacía la pantalla mientras llega la respuesta.
    placeholderData: keepPreviousData,
    refetchInterval: 15000,
  });
  const sites = useQuery({
    queryKey: ['sites'],
    queryFn: () => apiGet('/predios', z.array(z.object({ id: z.string(), name: z.string() }))),
  });
  const guards = useQuery({ queryKey: ['personal', 'vigiladores'], queryFn: loadAvailableGuards });
  const counts: Partial<Record<Status, number>> = {
    open: list.data?.openCount,
    active: list.data?.activeCount,
  };
  const hasFilters = Boolean(filters.predio || filters.vigilador || filters.desde || filters.hasta);
  const clear = () => {
    setFilters((old) => ({ ...FILTERS, estado: old.estado, porPagina: old.porPagina }));
  };
  // Se atendió lo último de la página: volver a la última que tenga alertas.
  const total = list.data?.total;
  if (
    total !== undefined &&
    !list.isPlaceholderData &&
    filters.pagina > lastPage(total, filters.porPagina)
  ) {
    setFilters({ ...filters, pagina: lastPage(total, filters.porPagina) });
  }

  return (
    <section className="space-y-4" aria-label="Alertas de pánico">
      <PageHeader
        title="Alertas de pánico"
        description="Recibí, confirmá y resolvé las emergencias de tus predios"
      />
      <FilterBar label="Filtrar alertas" onClear={hasFilters ? clear : undefined}>
        <SegmentedFilter
          ariaLabel="Estado"
          options={STATUS_OPTIONS.map((option) => {
            // Las que falta atender se cuentan siempre, filtre lo que filtre.
            const count = counts[option.value];
            return count ? { ...option, label: `${option.label} (${String(count)})` } : option;
          })}
          value={filters.estado}
          onChange={(estado) => {
            change({ estado });
          }}
          className="shrink-0 [&>button]:h-10"
        />
        <FilterSelect
          label="Predio"
          value={filters.predio}
          options={(sites.data ?? []).map((site) => [site.id, site.name])}
          onChange={(predio) => {
            change({ predio });
          }}
        />
        <FilterSelect
          label="Vigilador"
          value={filters.vigilador}
          options={(guards.data?.items ?? []).map((guard) => [
            guard.id,
            `${guard.firstName} ${guard.lastName}`,
          ])}
          onChange={(vigilador) => {
            change({ vigilador });
          }}
        />
        <DateRangeFilter
          desde={filters.desde}
          hasta={filters.hasta}
          max={todayIn(DEFAULT_TIMEZONE)}
          fromLabel="Enviadas desde"
          toLabel="Enviadas hasta"
          onChange={change}
        />
      </FilterBar>
      {list.isPending ? (
        <div role="status" className="space-y-2">
          <span className="sr-only">Cargando alertas…</span>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-10 w-full" />
          ))}
        </div>
      ) : list.isError ? (
        <Alert variant="destructive">
          No se pudieron cargar las alertas.{' '}
          <Button variant="outline" size="sm" onClick={() => void list.refetch()}>
            Reintentar
          </Button>
        </Alert>
      ) : list.data.items.length === 0 ? (
        <EmptyState
          title={
            hasFilters || filters.estado !== 'open'
              ? 'No hay alertas para estos filtros'
              : 'No hay alertas sin resolver'
          }
          action={
            hasFilters ? (
              <Button variant="outline" onClick={clear}>
                Quitar los filtros
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <div
            aria-busy={list.isPlaceholderData}
            className="overflow-x-auto border-[1.5px] border-input"
          >
            <DataTable
              label="Alertas de pánico"
              sortable={false}
              rows={list.data.items}
              getRowId={(alert) => alert.id}
              // Las activas se distinguen también por su sello, no solo por el fondo.
              rowClassName={(alert) => (alert.status === 'active' ? 'bg-danger-soft' : undefined)}
              columns={[
                {
                  id: 'status',
                  header: 'Estado',
                  width: 144,
                  cell: (alert) => (
                    <StatusBadge tone={STATUS_TONE[alert.status]}>
                      {panicStatuses[alert.status]}
                    </StatusBadge>
                  ),
                },
                {
                  id: 'triggered',
                  header: 'Enviada',
                  width: 120,
                  cell: (alert) => (
                    <time
                      dateTime={alert.triggeredAt}
                      title={fullDateTime(alert.triggeredAt)}
                      className="tabular-nums"
                    >
                      {shortDateTime(alert.triggeredAt)}
                    </time>
                  ),
                },
                {
                  id: 'site',
                  header: 'Predio',
                  cell: (alert) => (
                    <Link
                      to={`/alertas-panico/${alert.id}`}
                      className="font-semibold underline decoration-input underline-offset-4 hover:decoration-current"
                    >
                      {alert.site.name}
                    </Link>
                  ),
                },
                { id: 'guard', header: 'Vigilador', cell: (alert) => alert.guard.name },
                {
                  id: 'channel',
                  header: 'Llegó por',
                  width: 296,
                  cell: (alert) => (
                    <span
                      title={`Recibida: ${fullDateTime(alert.receivedAt)}`}
                      className="flex items-center gap-2 tabular-nums"
                    >
                      {channelText(alert)}
                      {/* El canal ya está dicho: el sello queda para lo que hay que desconfiar. */}
                      <SmsBadges
                        channel="internet"
                        authenticated={alert.authenticated}
                        phoneMismatch={alert.phoneMismatch}
                      />
                    </span>
                  ),
                },
                {
                  id: 'response',
                  header: 'Respuesta',
                  width: 240,
                  cell: (alert) =>
                    alert.confirmedAt ? (
                      <span title={`Confirmada: ${fullDateTime(alert.confirmedAt)}`}>
                        {alert.confirmedBy?.name ?? 'Confirmada'}
                        <span className="text-muted-foreground tabular-nums">
                          {' '}
                          en {elapsed(alert.receivedAt, alert.confirmedAt)}
                        </span>
                      </span>
                    ) : (
                      <span className="font-semibold text-danger tabular-nums">
                        Sin respuesta hace {elapsed(alert.receivedAt, list.dataUpdatedAt)}
                      </span>
                    ),
                },
                {
                  id: 'outcome',
                  header: 'Resultado',
                  width: 200,
                  cell: (alert) =>
                    alert.status === 'resolved' ? (
                      alert.outcome ? (
                        panicOutcomes[alert.outcome]
                      ) : (
                        '—'
                      )
                    ) : (
                      <span className="text-warning tabular-nums">
                        Sin resolver hace {elapsed(alert.triggeredAt, list.dataUpdatedAt)}
                      </span>
                    ),
                },
              ]}
            />
          </div>
          <Pagination
            page={filters.pagina}
            pageSize={filters.porPagina}
            total={list.data.total}
            shown={list.data.items.length}
            label="alertas"
            onPage={(pagina) => {
              setFilters((old) => ({ ...old, pagina }));
            }}
            onPageSize={(porPagina) => {
              setFilters((old) => ({ ...old, porPagina, pagina: 1 }));
            }}
          />
        </>
      )}
    </section>
  );
}
