import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  portalSitesSchema,
  portalRoundsSchema,
  portalIncidentsSchema,
  portalEmergenciesSchema,
  portalDaySchema,
  portalQuerySchema,
  type PortalQuery,
} from '@garita/shared';
import { apiGet } from '@/lib/api-client';
import { DateRangeFilter, type DateRange } from '@/components/date-range-filter';
import { FilterBar, FilterSelect } from '@/components/filter-bar';
import { PageHeader } from '@/components/page-header';
import { EmptyState } from '@/components/empty-state';
import { SegmentedFilter } from '@/components/segmented-filter';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DEFAULT_PAGE_SIZE, lastPage, type PageSize } from '@/lib/page-items';
import { ComplianceChart } from '../reportes/charts/compliance-chart';
import { percentageTone } from '../reportes/charts/compliance-tone';
import { ExportPdfButton } from '../reportes/export-pdf-button';
import { todayIn } from '../turnos/shift-utils';
import { PortalKpis } from './portal-kpis';
import { PortalNovedades, type NovedadesTab } from './portal-novedades';
import { PortalDaySheet } from './portal-day-sheet';

const DEFAULT_TIMEZONE = 'America/Argentina/Buenos_Aires';
/** Día de calendario corrido `days` días. */
function shiftDay(day: string, days: number) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return Number.isNaN(date.getTime()) ? day : date.toISOString().slice(0, 10);
}
/**
 * Las preguntas sin predio no llevan el parámetro: la API rechaza uno vacío. El orden es fijo para
 * que el mismo filtro siempre dé la misma clave de caché.
 */
const toQuery = ({ desde, hasta, predio }: PortalQuery) =>
  new URLSearchParams(
    Object.entries({ desde, hasta, predio }).filter((entry): entry is [string, string] =>
      Boolean(entry[1]),
    ),
  ).toString();
/** La página sobre el período, sin dejar un "?&" cuando el período va vacío. */
const withPage = (period: string, page: number, pageSize: number) => {
  const params = new URLSearchParams(period);
  params.set('page', String(page));
  params.set('pageSize', String(pageSize));
  return params.toString();
};

/** Atajos de período (las dos fechas incluidas), calculados sobre el día de hoy del predio. */
function presets(today: string) {
  const firstOfMonth = `${today.slice(0, 8)}01`;
  const endOfPrevious = shiftDay(firstOfMonth, -1);
  return {
    mes: { desde: firstOfMonth, hasta: today },
    anterior: { desde: `${endOfPrevious.slice(0, 8)}01`, hasta: endOfPrevious },
    noventa: { desde: shiftDay(today, -89), hasta: today },
  };
}
const PRESET_LABELS = { mes: 'Este mes', anterior: 'Mes anterior', noventa: '90 días' } as const;
type Preset = keyof typeof PRESET_LABELS;

/** Página de una lista que vuelve a la 1 al cambiar el tamaño. */
function usePaging() {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<PageSize>(DEFAULT_PAGE_SIZE);
  return {
    page,
    pageSize,
    onPage: setPage,
    onPageSize: (size: PageSize) => {
      setPageSize(size);
      setPage(1);
    },
  };
}

export function PortalPage() {
  const [filters, setFilters] = useState<PortalQuery>({});
  const [day, setDay] = useState<string | null>(null);
  const [tab, setTab] = useState<NovedadesTab>('incidentes');
  const dayPaging = usePaging();
  const incidentPaging = usePaging();
  const emergencyPaging = usePaging();
  const query = toQuery(filters);
  const sites = useQuery({
    queryKey: ['portal', 'sites'],
    queryFn: () => apiGet('/portal/predios', portalSitesSchema),
  });
  const rounds = useQuery({
    queryKey: ['portal', 'rounds', query],
    queryFn: () => apiGet(`/portal/rondas?${query}`, portalRoundsSchema),
    refetchOnWindowFocus: 'always',
    // Cambiar un filtro no vacía la pantalla mientras llega la respuesta.
    placeholderData: keepPreviousData,
  });
  const data = rounds.data;
  // Mientras llega el informe de otros filtros, las fechas de `data` son las anteriores.
  const period = toQuery(
    rounds.isPlaceholderData
      ? filters
      : { desde: data?.desde, hasta: data?.hasta, predio: filters.predio },
  );
  // Con el período del informe anterior no se pide nada: una sola consulta cuando llega el nuevo.
  const ready = Boolean(data) && !rounds.isPlaceholderData;
  const incidents = useQuery({
    queryKey: ['portal', 'incidents', period, incidentPaging.page, incidentPaging.pageSize],
    queryFn: () =>
      apiGet(
        `/portal/incidentes?${withPage(period, incidentPaging.page, incidentPaging.pageSize)}`,
        portalIncidentsSchema,
      ),
    enabled: ready,
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: 'always',
  });
  const emergencies = useQuery({
    queryKey: ['portal', 'emergencies', period, emergencyPaging.page, emergencyPaging.pageSize],
    queryFn: () =>
      apiGet(
        `/portal/emergencias?${withPage(period, emergencyPaging.page, emergencyPaging.pageSize)}`,
        portalEmergenciesSchema,
      ),
    enabled: ready,
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: 'always',
  });
  const dayQuery = new URLSearchParams({
    fecha: day ?? '',
    ...(filters.predio ? { predio: filters.predio } : {}),
    page: String(dayPaging.page),
    pageSize: String(dayPaging.pageSize),
  }).toString();
  const detail = useQuery({
    queryKey: ['portal', 'day', dayQuery],
    queryFn: () => apiGet(`/portal/rondas/dia?${dayQuery}`, portalDaySchema),
    enabled: day !== null,
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: 'always',
  });
  // Quedó fuera de rango al quitarse filas (p. ej. una baja): volver a la última página con datos.
  for (const [result, paging] of [
    [detail, dayPaging],
    [incidents, incidentPaging],
    [emergencies, emergencyPaging],
  ] as const) {
    const last = lastPage(result.data?.total ?? 0, paging.pageSize);
    if (result.data && !result.isPlaceholderData && paging.page > last) paging.onPage(last);
  }
  const timezone = data?.timezone ?? DEFAULT_TIMEZONE;
  const apply = (next: PortalQuery) => {
    setFilters(next);
    setDay(null);
    dayPaging.onPage(1);
    incidentPaging.onPage(1);
    emergencyPaging.onPage(1);
  };
  const from = filters.desde ?? data?.desde ?? '';
  const to = filters.hasta ?? data?.hasta ?? '';
  // La API no incluye el último día; en pantalla sí, como en el resto del panel.
  const lastDay = to ? shiftDay(to, -1) : '';
  const withRange = (range: DateRange): PortalQuery => ({
    ...filters,
    desde: range.desde,
    hasta: shiftDay(range.hasta, 1),
  });
  const today = todayIn(timezone);
  const ranges = presets(today);
  const preset = (Object.keys(ranges) as Preset[]).find(
    (key) => ranges[key].desde === from && ranges[key].hasta === lastDay,
  );
  const showNovedades = (next: NovedadesTab) => {
    setTab(next);
    document.getElementById('novedades')?.scrollIntoView({ block: 'start' });
  };
  return (
    <div className="min-w-0 space-y-5 break-words">
      <PageHeader title="Reportes de mis predios" />
      <FilterBar
        label="Filtros del reporte"
        onClear={
          Object.values(filters).some(Boolean)
            ? () => {
                apply({});
              }
            : undefined
        }
        counters={
          <>
            {rounds.isFetching && data && (
              <span role="status" className="text-sm text-muted-foreground">
                Actualizando…
              </span>
            )}
            <ExportPdfButton
              endpoint="/portal/reporte/pdf"
              filters={{ ...filters, ...(data ? { desde: data.desde, hasta: data.hasta } : {}) }}
              disabled={!data || rounds.isFetching}
            />
          </>
        }
      >
        <FilterSelect
          label="Predio"
          value={filters.predio ?? ''}
          options={(sites.data ?? []).map((site) => [site.id, site.name])}
          onChange={(predio) => {
            apply({ ...filters, predio: predio || undefined });
          }}
        />
        <DateRangeFilter
          required
          desde={from}
          hasta={lastDay}
          max={today}
          validate={(range) =>
            portalQuerySchema.safeParse(withRange(range)).success ? undefined : 'Hasta 12 meses.'
          }
          onChange={(range) => {
            apply(withRange(range));
          }}
        />
        <SegmentedFilter<Preset | 'otro'>
          ariaLabel="Período rápido"
          value={preset ?? 'otro'}
          options={(Object.keys(PRESET_LABELS) as Preset[]).map((key) => ({
            value: key,
            label: PRESET_LABELS[key],
          }))}
          onChange={(key) => {
            if (key !== 'otro') apply(withRange(ranges[key]));
          }}
          className="shrink-0"
        />
      </FilterBar>
      {(sites.error ?? rounds.error) && (
        <Alert role="alert">
          No se pudo consultar el portal.{' '}
          <Button
            variant="outline"
            onClick={() => {
              void sites.refetch();
              void rounds.refetch();
            }}
          >
            Reintentar
          </Button>
        </Alert>
      )}
      {rounds.isPending && <p role="status">Cargando reporte…</p>}
      {data && (
        <>
          <PortalKpis
            report={data}
            incidents={incidents.data}
            emergencies={emergencies.data}
            onIncidents={() => {
              showNovedades('incidentes');
            }}
            onEmergencies={() => {
              showNovedades('emergencias');
            }}
          />
          {data.totals.evaluated === 0 ? (
            <EmptyState
              title="Sin rondas evaluadas"
              description="Probá otro período o predio; las rondas en verificación aún no cuentan en el porcentaje."
            />
          ) : (
            <section aria-labelledby="cumplimiento-title" className="space-y-3">
              <h2 id="cumplimiento-title" className="t-headline">
                Cumplimiento
              </h2>
              <div className="grid min-w-0 gap-4 lg:grid-cols-3 [&>section]:rounded-md [&>section]:border [&>section]:border-border [&>section]:bg-card">
                <ComplianceChart
                  className="lg:col-span-2"
                  title="Evolución diaria (tocá un día para ver sus rondas)"
                  percentage
                  evolution
                  rows={data.daily.map((row) => ({
                    id: row.date,
                    name: row.date,
                    value: row.totals.percentage,
                  }))}
                  onSelect={(date) => {
                    setDay(date);
                    dayPaging.onPage(1);
                  }}
                />
                <ComplianceChart
                  title={
                    filters.predio
                      ? 'Cumplimiento del predio'
                      : 'Por predio, del más bajo al más alto'
                  }
                  percentage
                  rows={[...data.bySite]
                    .sort(
                      (a, b) =>
                        (a.totals.percentage ?? Infinity) - (b.totals.percentage ?? Infinity),
                    )
                    .map((row) => ({
                      id: row.site.id,
                      name: row.site.name,
                      value: row.totals.percentage,
                      tone: percentageTone(row.totals.percentage),
                    }))}
                  onSelect={
                    filters.predio
                      ? undefined
                      : (predio) => {
                          apply({ ...filters, predio });
                        }
                  }
                />
              </div>
            </section>
          )}
          <PortalNovedades
            tab={tab}
            onTab={setTab}
            incidents={incidents}
            emergencies={emergencies}
            incidentPage={incidentPaging}
            emergencyPage={emergencyPaging}
            timezone={timezone}
          />
          <PortalDaySheet
            day={day}
            onClose={() => {
              setDay(null);
            }}
            detail={detail}
            paging={dayPaging}
            timezone={timezone}
          />
        </>
      )}
    </div>
  );
}
