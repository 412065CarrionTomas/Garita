import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  portalSitesSchema,
  portalRoundsSchema,
  portalIncidentsSchema,
  portalEmergenciesSchema,
  portalDaySchema,
  portalQuerySchema,
  PORTAL_STATUS_LABELS,
  INCIDENT_TYPE_LABELS,
  type PortalQuery,
} from '@garita/shared';
import { apiGet } from '@/lib/api-client';
import { DataTable } from '@/components/data-table';
import { DateRangeFilter, type DateRange } from '@/components/date-range-filter';
import { FilterBar, FilterSelect } from '@/components/filter-bar';
import { Pagination } from '@/components/pagination';
import { StatusBadge, type StatusTone } from '@/components/status-badge';
import { PageHeader } from '@/components/page-header';
import { EmptyState } from '@/components/empty-state';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { durationText, fullDateTime, shortRange } from '@/lib/format-date';
import { DEFAULT_PAGE_SIZE, lastPage, type PageSize } from '@/lib/page-items';
import { ComplianceChart } from '../reportes/charts/compliance-chart';
import { IncidentPhotos } from './incident-photos';
import { ExportPdfButton } from '../reportes/export-pdf-button';
import { todayIn } from '../turnos/shift-utils';

const STATUS_TONE: Record<keyof typeof PORTAL_STATUS_LABELS, StatusTone> = {
  completa: 'success',
  incompleta: 'danger',
  no_realizada: 'danger',
  en_verificacion: 'neutral',
};
const dayText = (day: string) => day.split('-').reverse().join('/');
const DEFAULT_TIMEZONE = 'America/Argentina/Buenos_Aires';
/** El portal no recibe ids: dos rondas iguales de un predio solo se distinguen por su lugar. */
const numbered = <T,>(rows: T[]) => rows.map((row, index) => ({ ...row, id: String(index) }));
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

export function PortalPage() {
  const [filters, setFilters] = useState<PortalQuery>({});
  const [day, setDay] = useState<string | null>(null);
  const [dayPage, setDayPage] = useState(1);
  const [incidentPage, setIncidentPage] = useState(1);
  const [emergencyPage, setEmergencyPage] = useState(1);
  const [dayPageSize, setDayPageSize] = useState<PageSize>(DEFAULT_PAGE_SIZE);
  const [incidentPageSize, setIncidentPageSize] = useState<PageSize>(DEFAULT_PAGE_SIZE);
  const [emergencyPageSize, setEmergencyPageSize] = useState<PageSize>(DEFAULT_PAGE_SIZE);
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
  const incidents = useQuery({
    queryKey: ['portal', 'incidents', period, incidentPage, incidentPageSize],
    queryFn: () =>
      apiGet(
        `/portal/incidentes?${withPage(period, incidentPage, incidentPageSize)}`,
        portalIncidentsSchema,
      ),
    enabled: Boolean(data) && !rounds.isPlaceholderData,
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: 'always',
  });
  const emergencies = useQuery({
    queryKey: ['portal', 'emergencies', period, emergencyPage, emergencyPageSize],
    queryFn: () =>
      apiGet(
        `/portal/emergencias?${withPage(period, emergencyPage, emergencyPageSize)}`,
        portalEmergenciesSchema,
      ),
    enabled: Boolean(data) && !rounds.isPlaceholderData,
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: 'always',
  });
  const dayQuery = new URLSearchParams({
    fecha: day ?? '',
    ...(filters.predio ? { predio: filters.predio } : {}),
    page: String(dayPage),
    pageSize: String(dayPageSize),
  }).toString();
  const detail = useQuery({
    queryKey: ['portal', 'day', dayQuery],
    queryFn: () => apiGet(`/portal/rondas/dia?${dayQuery}`, portalDaySchema),
    enabled: day !== null,
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: 'always',
  });
  // Quedó fuera de rango al quitarse filas (p. ej. una baja): volver a la última página con datos.
  const dayLast = lastPage(detail.data?.total ?? 0, dayPageSize);
  if (day !== null && detail.data && !detail.isPlaceholderData && dayPage > dayLast)
    setDayPage(dayLast);
  const incidentsLast = lastPage(incidents.data?.total ?? 0, incidentPageSize);
  if (incidents.data && !incidents.isPlaceholderData && incidentPage > incidentsLast)
    setIncidentPage(incidentsLast);
  const emergenciesLast = lastPage(emergencies.data?.total ?? 0, emergencyPageSize);
  if (emergencies.data && !emergencies.isPlaceholderData && emergencyPage > emergenciesLast)
    setEmergencyPage(emergenciesLast);
  const timezone = data?.timezone ?? DEFAULT_TIMEZONE;
  const dateTime = (value: string) => fullDateTime(value, timezone);
  const apply = (next: PortalQuery) => {
    setFilters(next);
    setDay(null);
    setDayPage(1);
    setIncidentPage(1);
    setEmergencyPage(1);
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
  return (
    <div className="min-w-0 space-y-6 break-words">
      <PageHeader
        title="Reportes de mis predios"
        description={
          from && lastDay
            ? `Del ${dayText(from)} al ${dayText(lastDay)}, ambos incluidos${rounds.isFetching ? ' · Actualizando…' : ''}`
            : 'Cumplimiento del servicio, incidentes compartidos y emergencias.'
        }
      />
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
          <ExportPdfButton
            endpoint="/portal/reporte/pdf"
            filters={{ ...filters, ...(data ? { desde: data.desde, hasta: data.hasta } : {}) }}
            disabled={!data || rounds.isFetching}
          />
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
          max={todayIn(timezone)}
          validate={(range) =>
            portalQuerySchema.safeParse(withRange(range)).success ? undefined : 'Hasta 12 meses.'
          }
          onChange={(range) => {
            apply(withRange(range));
          }}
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
          <section aria-label="Cumplimiento" className="space-y-4">
            <h2 className="t-headline">
              Cumplimiento:{' '}
              {data.totals.percentage === null
                ? 'Sin datos'
                : `${data.totals.percentage.toLocaleString('es-AR', { maximumFractionDigits: 2 })} %`}
            </h2>
            <p>
              Rondas completas sobre rondas evaluadas. Las rondas en verificación se muestran
              aparte.
            </p>
            <Alert role="status">
              {data.totals.en_verificacion} rondas en verificación. {data.verificationMessage}.
            </Alert>
            {data.totals.evaluated === 0 && (
              <EmptyState
                title="Sin rondas evaluadas"
                description="Probá otro período o predio; las rondas en verificación aún no cuentan en el porcentaje."
              />
            )}
            <div className="grid min-w-0 gap-4 lg:grid-cols-2 [&>section]:rounded-md [&>section]:border [&>section]:border-border [&>section]:bg-card">
              <ComplianceChart
                title="Rondas por estado"
                rows={(['completa', 'incompleta', 'no_realizada'] as const).map((status) => ({
                  id: status,
                  name: PORTAL_STATUS_LABELS[status],
                  value: data.totals[status],
                  tone: status === 'completa' ? 'ink' : 'failure',
                }))}
              />
              <ComplianceChart
                title="Evolución diaria del cumplimiento"
                percentage
                evolution
                rows={data.daily.map((row) => ({
                  id: row.date,
                  name: row.date,
                  value: row.totals.percentage,
                }))}
                onSelect={(date) => {
                  setDay(date);
                  setDayPage(1);
                }}
              />
            </div>
          </section>
          {day && (
            <section aria-label={`Rondas del ${dayText(day)}`} className="space-y-3">
              <h2 className="t-headline">Rondas del {dayText(day)}</h2>
              {detail.isPending && <p role="status">Cargando rondas…</p>}
              {detail.error && (
                <Alert role="alert">
                  No se pudieron cargar las rondas.{' '}
                  <Button variant="outline" onClick={() => void detail.refetch()}>
                    Reintentar rondas
                  </Button>
                </Alert>
              )}
              {detail.data?.total === 0 && (
                <EmptyState
                  title="Sin rondas para este día"
                  description="Elegí otro día en la tabla de evolución."
                />
              )}
              {detail.data && detail.data.total > 0 && (
                <>
                  <div className="overflow-x-auto border-[1.5px] border-input">
                    <DataTable
                      label={`Rondas del ${dayText(day)}`}
                      sortable={false}
                      rows={numbered(detail.data.items)}
                      getRowId={(row) => row.id}
                      columns={[
                        {
                          id: 'window',
                          header: 'Ventana',
                          width: 240,
                          className: 'tabular-nums',
                          cell: (row) => shortRange(row.startsAt, row.endsAt, timezone),
                        },
                        { id: 'site', header: 'Predio', cell: (row) => row.site.name },
                        {
                          id: 'status',
                          header: 'Estado',
                          width: 200,
                          cell: (row) => (
                            <StatusBadge tone={STATUS_TONE[row.status]}>
                              {PORTAL_STATUS_LABELS[row.status]}
                            </StatusBadge>
                          ),
                        },
                      ]}
                    />
                  </div>
                  <Pagination
                    page={dayPage}
                    pageSize={dayPageSize}
                    total={detail.data.total}
                    shown={detail.data.items.length}
                    label="rondas"
                    onPage={setDayPage}
                    onPageSize={(size) => {
                      setDayPageSize(size);
                      setDayPage(1);
                    }}
                  />
                </>
              )}
            </section>
          )}
          <section aria-label="Incidentes" className="space-y-3">
            <h2 className="t-headline">Incidentes compartidos</h2>
            {incidents.isPending && <p role="status">Cargando incidentes…</p>}
            {incidents.error && (
              <Alert role="alert">
                No se pudieron cargar los incidentes.{' '}
                <Button variant="outline" onClick={() => void incidents.refetch()}>
                  Reintentar incidentes
                </Button>
              </Alert>
            )}
            {incidents.data?.total === 0 && (
              <EmptyState
                title="Sin incidentes compartidos"
                description="No hay incidentes visibles en el período elegido."
              />
            )}
            {incidents.data?.items.map((incident) => (
              <Card key={incident.id}>
                <CardHeader>
                  <CardTitle>{INCIDENT_TYPE_LABELS[incident.type]}</CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  <p>
                    {incident.site.name} · {dateTime(incident.occurredAt)}
                  </p>
                  <p className="whitespace-pre-wrap break-words">
                    {incident.clientNote ?? 'Sin nota para el cliente.'}
                  </p>
                  <IncidentPhotos id={incident.id} count={incident.photoCount} />
                </CardContent>
              </Card>
            ))}
            {incidents.data && incidents.data.total > 0 && (
              <Pagination
                page={incidentPage}
                pageSize={incidentPageSize}
                total={incidents.data.total}
                shown={incidents.data.items.length}
                label="incidentes"
                onPage={setIncidentPage}
                onPageSize={(size) => {
                  setIncidentPageSize(size);
                  setIncidentPage(1);
                }}
              />
            )}
          </section>
          <section aria-label="Emergencias" className="space-y-3">
            <h2 className="t-headline">Emergencias</h2>
            {emergencies.isPending && <p role="status">Cargando emergencias…</p>}
            {emergencies.error && (
              <Alert role="alert">
                No se pudieron cargar las emergencias.{' '}
                <Button variant="outline" onClick={() => void emergencies.refetch()}>
                  Reintentar emergencias
                </Button>
              </Alert>
            )}
            {emergencies.data?.total === 0 && (
              <EmptyState
                title="Sin emergencias"
                description="No hay emergencias resueltas en el período elegido."
              />
            )}
            {emergencies.data && emergencies.data.total > 0 && (
              <>
                <div className="overflow-x-auto border-[1.5px] border-input">
                  <DataTable
                    label="Emergencias"
                    sortable={false}
                    rows={numbered(emergencies.data.items)}
                    getRowId={(row) => row.id}
                    columns={[
                      {
                        id: 'when',
                        header: 'Fecha',
                        width: 184,
                        className: 'tabular-nums',
                        cell: (row) => dateTime(row.triggeredAt),
                      },
                      { id: 'site', header: 'Predio', cell: (row) => row.site.name },
                      {
                        id: 'response',
                        header: 'Respuesta de la empresa',
                        width: 260,
                        className: 'tabular-nums',
                        cell: (row) => durationText(row.responseTimeMs),
                      },
                    ]}
                  />
                </div>
                <Pagination
                  page={emergencyPage}
                  pageSize={emergencyPageSize}
                  total={emergencies.data.total}
                  shown={emergencies.data.items.length}
                  label="emergencias"
                  onPage={setEmergencyPage}
                  onPageSize={(size) => {
                    setEmergencyPageSize(size);
                    setEmergencyPage(1);
                  }}
                />
              </>
            )}
          </section>
        </>
      )}
    </div>
  );
}
