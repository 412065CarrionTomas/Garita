import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  localReportDay,
  reportQuerySchema,
  reportResponseSchema,
  type ReportQuery,
} from '@garita/shared';
import { apiGet } from '@/lib/api-client';
import { DateRangeFilter, type DateRange } from '@/components/date-range-filter';
import { FilterBar, FilterSelect } from '@/components/filter-bar';
import { PageHeader } from '@/components/page-header';
import { SegmentedFilter } from '@/components/segmented-filter';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ComplianceChart } from './charts/compliance-chart';
import { COMPLIANCE_THRESHOLD } from './charts/compliance-tone';
import { worstFirst, type ComplianceRow } from './compliance-rows';
import { ComplianceTable } from './compliance-views';
import { ReportDetail } from './report-detail';
import { FrequentPoints, SupervisorPending } from './report-pending';
import { ExportPdfButton } from './export-pdf-button';
import { Panel } from '@/components/panel';
import { Kpi } from '@/components/kpi';
import { Stamp } from '@/components/stamp';

type View = 'predio' | 'vigilador' | 'dia';
const VIEW_KEY = 'garita-cumplimiento-vista';
const views: { value: View; label: string }[] = [
  { value: 'predio', label: 'Por predio' },
  { value: 'vigilador', label: 'Por vigilador' },
  { value: 'dia', label: 'Por día' },
];
// El almacenamiento puede fallar (modo privado, datos bloqueados): la vista se recuerda si se puede.
function readView(): View {
  try {
    const stored = localStorage.getItem(VIEW_KEY);
    const found = views.find((view) => view.value === stored);
    if (found) return found.value;
  } catch {
    // sin almacenamiento: vista por defecto
  }
  return 'predio';
}

/** Qué ventanas se abrieron: de un predio, un vigilador, un día o un estado. */
interface Segment {
  by: View | 'estado';
  id: string;
  title: string;
}

type Period = 'hoy' | '7d' | '30d' | 'custom';
const periods: { value: Period; label: string; days: number }[] = [
  { value: 'hoy', label: 'Hoy', days: 1 },
  { value: '7d', label: '7 días', days: 7 },
  { value: '30d', label: '30 días', days: 30 },
];
const dateLabel = (day: string) => day.split('-').reverse().join('/');
function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  // Fecha inválida o fuera de rango: se devuelve tal cual y la rechaza la validación del período.
  return Number.isNaN(date.getTime()) ? day : date.toISOString().slice(0, 10);
}

export function ReportsPage() {
  const [filters, setFilters] = useState<ReportQuery>({});
  const [segment, setSegment] = useState<Segment | null>(null);
  const [view, setView] = useState<View>(readView);
  const query = new URLSearchParams(
    Object.entries(filters).filter((entry): entry is [string, string] => Boolean(entry[1])),
  ).toString();
  const report = useQuery({
    queryKey: ['reports', 'rounds', query],
    queryFn: () => apiGet(`/reportes/rondas?${query}`, reportResponseSchema),
    refetchOnWindowFocus: 'always',
    placeholderData: keepPreviousData,
  });
  const data = report.data;
  const chooseView = (next: View) => {
    setView(next);
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      // no se pudo recordar la vista
    }
  };
  // Cada cambio de filtro consulta solo; el "hasta" de la API no se incluye, en pantalla sí.
  const apply = (next: ReportQuery) => {
    // Sin claves vacías: las consultas de detalle las mandarían como "undefined".
    setFilters(Object.fromEntries(Object.entries(next).filter(([, value]) => value)));
    setSegment(null);
  };
  const timezone = data?.timezone ?? 'America/Argentina/Buenos_Aires';
  const today = localReportDay(new Date(), timezone);
  const from = filters.desde ?? data?.desde;
  const to = filters.hasta ?? data?.hasta;
  const shownFrom = from ?? '';
  const shownTo = to ? addDays(to, -1) : '';
  // El atajo marcado sale de las fechas: si se cambian a mano, deja de estar marcado.
  const period: Period =
    periods.find(
      (item) =>
        filters.hasta === addDays(today, 1) && filters.desde === addDays(today, 1 - item.days),
    )?.value ?? 'custom';
  const choosePeriod = (next: Period) => {
    // Tocar el atajo marcado lo desmarca y vuelve al período por defecto.
    if (next === period) {
      apply({ ...filters, desde: undefined, hasta: undefined });
      return;
    }
    const days = periods.find((item) => item.value === next)?.days ?? 1;
    apply({ ...filters, desde: addDays(today, 1 - days), hasta: addDays(today, 1) });
  };
  const toQuery = (range: DateRange): ReportQuery => ({
    ...filters,
    desde: range.desde,
    hasta: addDays(range.hasta, 1),
  });
  const open = (by: Segment['by'], id: string, title: string) => {
    // Con datos del período anterior, el detalle mezclaría fechas viejas con filtros nuevos.
    if (report.isPlaceholderData) return;
    setSegment({ by, id, title });
  };
  // Mientras llega el informe de otros filtros, `data` es del anterior: sus fechas no valen.
  const loadedPeriod: Record<string, string> =
    data && !report.isPlaceholderData ? { desde: data.desde, hasta: data.hasta } : {};
  // Sin fechas elegidas rige el período por defecto, que es el de `data` aun mientras llega el nuevo informe.
  // Mientras llega, las consultas de período y predio no se piden: serían con fechas viejas.
  const periodParams: Record<string, string> =
    filters.desde && filters.hasta
      ? { desde: filters.desde, hasta: filters.hasta }
      : data
        ? { desde: data.desde, hasta: data.hasta }
        : {};
  const detailQuery = new URLSearchParams({
    ...filters,
    ...loadedPeriod,
    ...(segment ? { [segment.by]: segment.id } : {}),
  }).toString();
  const percent = (value: number) =>
    `${value.toLocaleString('es-AR', { maximumFractionDigits: 1 })} %`;
  const rows: Record<View, ComplianceRow[]> = {
    predio: [...(data?.bySite ?? [])].sort(worstFirst),
    vigilador: (data?.byGuard ?? [])
      .map((guard) => ({
        id: guard.id ?? 'unassigned',
        name: `${guard.name}${guard.deactivated ? ' (desactivado)' : ''}`,
        totals: guard.totals,
      }))
      .sort(worstFirst),
    // El día más reciente primero.
    dia: (data?.daily ?? [])
      .map((day) => ({ id: day.id, day: day.id, name: dateLabel(day.id), totals: day.totals }))
      .reverse(),
  };
  return (
    <section aria-labelledby="reports-title" className="space-y-4">
      <PageHeader
        id="reports-title"
        title="Cumplimiento"
        description={
          from && to
            ? `Rondas del ${dateLabel(from)} al ${dateLabel(shownTo)}, ambos incluidos${period === 'custom' && !filters.desde ? ' (período por defecto)' : ''}${report.isFetching ? ' · Actualizando…' : ''}`
            : 'Rondas cumplidas sobre las programadas.'
        }
      />
      <FilterBar
        label="Filtros de cumplimiento"
        onClear={
          Object.keys(filters).length > 0
            ? () => {
                apply({});
              }
            : undefined
        }
        counters={
          <ExportPdfButton
            iconOnly
            endpoint="/reportes/rondas/pdf"
            filters={{ ...filters, ...(data ? { desde: data.desde, hasta: data.hasta } : {}) }}
            disabled={!data || report.isFetching}
          />
        }
      >
        <SegmentedFilter
          ariaLabel="Período"
          options={periods}
          value={period}
          onChange={choosePeriod}
          className="shrink-0 [&>button]:h-10"
        />
        <DateRangeFilter
          required
          desde={shownFrom}
          hasta={shownTo}
          max={today}
          validate={(range) =>
            reportQuerySchema.safeParse(toQuery(range)).success ? undefined : 'Hasta 12 meses.'
          }
          onChange={(range) => {
            apply(toQuery(range));
          }}
        />
        {(['predio', 'cliente', 'vigilador'] as const).map((key) => (
          <FilterSelect
            key={key}
            label={filterLabels[key]}
            value={filters[key] ?? ''}
            options={[
              ...(
                {
                  predio: data?.filters.sites,
                  cliente: data?.filters.clients,
                  vigilador: data?.filters.guards,
                }[key] ?? []
              ).map((item) => [item.id, item.name] as const),
              ...(key === 'vigilador' ? [['unassigned', 'Sin vigilador'] as const] : []),
            ]}
            onChange={(value) => {
              apply({ ...filters, [key]: value || undefined });
            }}
          />
        ))}
      </FilterBar>
      {report.isPending && (
        <div role="status" aria-label="Cargando cumplimiento" className="space-y-2">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      )}
      {report.isError && (
        <Alert variant="destructive" role="alert">
          No pudimos cargar el cumplimiento. Revisá los filtros o intentá de nuevo.{' '}
          <Button variant="outline" onClick={() => void report.refetch()}>
            Reintentar
          </Button>
        </Alert>
      )}
      {data && (
        <>
          <div className="overflow-hidden rounded-md border border-border">
            <dl className="grid gap-px bg-border sm:grid-cols-2 lg:grid-cols-5">
              <Kpi
                label="Cumplimiento"
                value={
                  data.totals.percentage === null ? 'Sin datos' : percent(data.totals.percentage)
                }
                stamp={
                  data.totals.percentage !== null &&
                  data.totals.percentage < COMPLIANCE_THRESHOLD && (
                    <Stamp variant="fail">REVISAR</Stamp>
                  )
                }
                detail={`${data.totals.complete} completas de ${data.totals.evaluated} evaluadas`}
                className="sm:col-span-2 lg:col-span-1"
              />
              <Kpi
                label="Con demora"
                onOpen={
                  data.totals.complete_late > 0
                    ? () => {
                        open('estado', 'complete_late', 'Con demora');
                      }
                    : undefined
                }
                value={data.totals.complete_late}
                tone={data.totals.complete_late > 0 ? 'text-warning' : undefined}
                detail="Cuentan como cumplidas"
              />
              <Kpi
                label="Incompletas"
                onOpen={
                  data.totals.incomplete > 0
                    ? () => {
                        open('estado', 'incomplete', 'Incompletas');
                      }
                    : undefined
                }
                value={data.totals.incomplete}
                tone={data.totals.incomplete > 0 ? 'text-danger' : undefined}
                detail="Les faltaron puntos"
              />
              <Kpi
                label="No realizadas"
                onOpen={
                  data.totals.not_done > 0
                    ? () => {
                        open('estado', 'not_done', 'No realizadas');
                      }
                    : undefined
                }
                value={data.totals.not_done}
                tone={data.totals.not_done > 0 ? 'text-danger' : undefined}
                detail="Sin ningún registro"
              />
              <Kpi
                label="Fuera del porcentaje"
                value={data.totals.in_review + data.totals.pending_sync}
                detail={
                  <>
                    <StateLink
                      count={data.totals.in_review}
                      label="en revisión"
                      onOpen={() => {
                        open('estado', 'in_review', 'En revisión');
                      }}
                    />
                    {' · '}
                    <StateLink
                      count={data.totals.pending_sync}
                      label="sin sincronizar"
                      onOpen={() => {
                        open('estado', 'pending_sync', 'Sin sincronizar');
                      }}
                    />
                  </>
                }
              />
            </dl>
            <p className="border-t border-border bg-muted px-4 py-2 text-sm text-muted-foreground">
              <span className="t-label mr-2 text-foreground">Completas</span>
              {data.totals.withoutObservations} sin observaciones · {data.totals.media} con
              observaciones medias · {data.totals.leve} leves · {data.totals.validated} validadas
            </p>
          </div>
          {/* Dos filas parejas: lo que pasó a la izquierda y lo que hay que atender a la derecha. */}
          <div
            aria-busy={report.isPlaceholderData}
            className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_--spacing(88)] 2xl:grid-cols-[minmax(0,1fr)_--spacing(104)]"
          >
            <Panel
              title="Evolución diaria"
              actions={
                <p className="text-muted-foreground">
                  Punteado: el {COMPLIANCE_THRESHOLD} % esperado. Tocá un día para ver sus ventanas.
                </p>
              }
              bodyClassName="flex"
            >
              <ComplianceChart
                bare
                title="Evolución diaria del cumplimiento"
                percentage
                evolution
                className="flex-1"
                rows={data.daily.map((day) => ({
                  id: day.id,
                  name: day.name,
                  value: day.totals.percentage,
                }))}
                onSelect={(dia) => {
                  open('dia', dia, dateLabel(dia));
                }}
              />
            </Panel>
            <SupervisorPending
              period={periodParams}
              predio={filters.predio}
              timezone={data.timezone}
              enabled={!report.isPlaceholderData}
            />
            <Panel
              title="Quién, dónde y cuándo"
              actions={
                <SegmentedFilter
                  ariaLabel="Vista"
                  options={views}
                  value={view}
                  onChange={chooseView}
                />
              }
            >
              <ComplianceTable
                key={view}
                {...tables[view]}
                rows={rows[view]}
                onSelect={(id, name) => {
                  open(view, id, name);
                }}
              />
            </Panel>
            {/* Toma el alto de la tabla: las dos columnas terminan a la misma altura. */}
            <div className="relative min-w-0 xl:min-h-112">
              <FrequentPoints
                period={periodParams}
                predio={filters.predio}
                enabled={!report.isPlaceholderData}
              />
            </div>
          </div>
          {segment && (
            <ReportDetail
              key={detailQuery}
              title={`Ventanas · ${segment.title}`}
              query={detailQuery}
              fixed={segment.by}
              timezone={data.timezone}
              onClose={() => {
                setSegment(null);
              }}
            />
          )}
        </>
      )}
    </section>
  );
}

const filterLabels = { predio: 'Predio', cliente: 'Cliente', vigilador: 'Vigilador' } as const;
const tables: Record<View, { header: string; noun: string }> = {
  predio: { header: 'Predio', noun: 'predios' },
  vigilador: { header: 'Vigilador', noun: 'vigiladores' },
  dia: { header: 'Día', noun: 'días' },
};

/** Una cantidad del detalle de un indicador; con algo adentro, se abre. */
function StateLink({ count, label, onOpen }: { count: number; label: string; onOpen: () => void }) {
  const text = `${String(count)} ${label}`;
  if (count === 0) return text;
  return (
    <button
      type="button"
      onClick={onOpen}
      className="underline decoration-input underline-offset-4 hover:decoration-current"
    >
      {text}
    </button>
  );
}
