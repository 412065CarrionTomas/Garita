import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  incidentReportQuerySchema,
  incidentReportResponseSchema,
  localReportDay,
  panicReportResponseSchema,
  responseTimesReportSchema,
} from '@garita/shared';
import { DateRangeFilter } from '@/components/date-range-filter';
import { FilterBar, FilterSelect } from '@/components/filter-bar';
import { Kpi } from '@/components/kpi';
import { PageHeader } from '@/components/page-header';
import { SegmentedFilter } from '@/components/segmented-filter';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/features/auth/auth-context';
import { apiGet } from '@/lib/api-client';
import { cn } from '@/lib/utils';
import { ExportPdfButton } from '../export-pdf-button';
import { CountBars } from './count-bars';
import { Heatmap } from './heatmap';
import { duration } from './format';
import { OpenFollowUps } from './open-follow-ups';
import { PanicStrip } from './panic-strip';
import { SegmentDetail, type Segment } from './segment-detail';
import { SiteTable } from './site-table';

const PERIODS = [
  { value: 'hoy', label: 'Hoy', days: 1 },
  { value: '7d', label: '7 días', days: 7 },
  { value: '30d', label: '30 días', days: 30 },
  { value: 'custom', label: 'Fechas', days: 0 },
] as const;
type Period = (typeof PERIODS)[number]['value'];
const DEFAULT_TZ = 'America/Argentina/Buenos_Aires';

function addDays(day: string, delta: number) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + delta);
  // Una fecha mal escrita en la URL no rompe la pantalla: queda tal cual y la valida el esquema.
  return Number.isNaN(date.getTime()) ? day : date.toISOString().slice(0, 10);
}

/**
 * "▲ +3 respecto del período anterior", en color según si eso es peor o mejor; sin datos previos no
 * compara. La igualdad se decide con el valor ya redondeado, así nunca aparece "+0 s".
 */
function Delta({
  current,
  previous,
  format = (n: number) => String(n),
  judge = true,
}: {
  current: number | null;
  previous: number | null;
  format?: (n: number) => string;
  /** false: que suba no es ni bueno ni malo (más reportes puede ser que se reporta mejor). */
  judge?: boolean;
}) {
  if (current === null) return 'Sin datos de este período';
  if (previous === null) return 'Sin datos del período anterior';
  const diff = current - previous;
  const text = format(Math.abs(diff));
  if (text === format(0)) return 'Igual que el período anterior';
  const worse = diff > 0;
  return (
    <span
      className={cn(judge && 'font-semibold', judge && (worse ? 'text-danger' : 'text-success'))}
    >
      <span aria-hidden="true">{worse ? '▲ ' : '▼ '}</span>
      {`${worse ? '+' : '−'}${text} respecto del período anterior`}
      {judge && <span className="sr-only">{worse ? ' (empeoró)' : ' (mejoró)'}</span>}
    </span>
  );
}
/** Diferencia entre dos proporciones, en puntos porcentuales. */
const points = (value: number) =>
  `${(value * 100).toLocaleString('es-AR', { maximumFractionDigits: 1 })} pp`;
const dayText = (day: string) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString('es-AR', { timeZone: 'UTC' });
const percent = (value: number | null) =>
  value === null ? '—' : `${(value * 100).toLocaleString('es-AR', { maximumFractionDigits: 1 })} %`;

export function IncidentReportsPage() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const [segment, setSegment] = useState<Segment | null>(null);
  const [customOpen, setCustomOpen] = useState(false);
  const filters = Object.fromEntries(
    (['desde', 'hasta', 'predio', 'cliente'] as const).flatMap((key) => {
      const value = params.get(key);
      return value ? [[key, value]] : [];
    }),
  );
  const valid = incidentReportQuerySchema.safeParse(filters);
  // La clave siempre lleva los filtros: con un período inválido no se consulta (enabled) y queda lo
  // último válido de esos mismos filtros, no lo cacheado sin filtrar.
  const query = new URLSearchParams(filters).toString();
  // Con un período inválido no se consulta nada: se conserva lo último válido debajo del aviso.
  const options = {
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: 'always' as const,
    enabled: valid.success,
  };
  const incidents = useQuery({
    queryKey: ['reports', 'incidents', query],
    queryFn: () => apiGet(`/reportes/incidentes?${query}`, incidentReportResponseSchema),
    ...options,
  });
  const times = useQuery({
    queryKey: ['reports', 'response-times', query],
    queryFn: () => apiGet(`/reportes/tiempos-de-respuesta?${query}`, responseTimesReportSchema),
    ...options,
  });
  const panic = useQuery({
    queryKey: ['reports', 'panic', query],
    queryFn: () => apiGet(`/reportes/panico?${query}`, panicReportResponseSchema),
    ...options,
  });
  const data = incidents.data;
  const timezone = data?.timezone ?? DEFAULT_TZ;
  // El botón activo sale de las fechas consultadas, no de un parámetro aparte.
  const today = localReportDay(new Date(), timezone);
  const shownFrom = params.get('desde') ?? data?.desde;
  const shownTo = params.get('hasta') ?? data?.hasta;
  const preset = PERIODS.find(
    (item) =>
      item.days > 0 && shownFrom === addDays(today, 1 - item.days) && shownTo === addDays(today, 1),
  );
  const period: Period = customOpen || !preset ? 'custom' : preset.value;
  // En pantalla la fecha final es inclusiva (como en Cumplimiento); la API recibe el día siguiente.
  const dates = {
    desde: shownFrom ?? '',
    hasta: shownTo ? addDays(shownTo, -1) : '',
  };

  const update = (changes: Record<string, string | null>) => {
    setSegment(null);
    setParams(
      (old) => {
        const next = new URLSearchParams(old);
        for (const [key, value] of Object.entries(changes))
          if (value) next.set(key, value);
          else next.delete(key);
        return next;
      },
      { replace: true },
    );
  };
  const choosePeriod = (value: Period) => {
    const chosen = PERIODS.find((item) => item.value === value);
    if (!chosen || value === 'custom') {
      setCustomOpen(true);
      update({ desde: shownFrom ?? null, hasta: shownTo ?? null });
      return;
    }
    setCustomOpen(false);
    update({ desde: addDays(today, 1 - chosen.days), hasta: addDays(today, 1) });
  };
  const open = (kind: Segment['kind'], title: string, segmentFilters: Record<string, string>) => {
    // Con datos del período anterior (en cualquiera de las tres) el detalle mezclaría fechas viejas
    // con filtros nuevos; con un período inválido no hay detalle que abrir.
    if (
      !valid.success ||
      incidents.isPlaceholderData ||
      times.isPlaceholderData ||
      panic.isPlaceholderData
    )
      return;
    setSegment({ kind, title, filters: segmentFilters });
  };
  const fetching = incidents.isFetching || times.isFetching || panic.isFetching;
  // Esqueleto solo mientras se espera de verdad: con error o con un período inválido no hay nada que esperar.
  const loading = valid.success && (incidents.isPending || times.isPending || panic.isPending);
  const refresh = () => {
    void incidents.refetch();
    void times.refetch();
    void panic.refetch();
  };

  return (
    <section aria-labelledby="incident-reports-title" className="space-y-4">
      <PageHeader
        id="incident-reports-title"
        title="Incidentes y respuesta"
        description={
          data
            ? `Del ${dayText(data.desde)} al ${dayText(addDays(data.hasta, -1))}, comparado con el ${dayText(data.previous.desde)} al ${dayText(addDays(data.previous.hasta, -1))}`
            : 'Qué pasa, cuándo y dónde, y qué tan rápido responde el equipo.'
        }
        actions={
          <ExportPdfButton
            endpoint="/reportes/incidentes/pdf"
            filters={{ ...filters, ...(data ? { desde: data.desde, hasta: data.hasta } : {}) }}
            disabled={!data || fetching || !valid.success}
          />
        }
      />
      <FilterBar label="Filtros del reporte">
        <SegmentedFilter<Period>
          ariaLabel="Período"
          options={PERIODS.map(({ value, label }) => ({ value, label }))}
          value={period}
          onChange={choosePeriod}
          className="shrink-0 [&>button]:h-10"
        />
        {period === 'custom' && (
          <DateRangeFilter
            required
            desde={dates.desde}
            hasta={dates.hasta}
            max={today}
            validate={(range) =>
              incidentReportQuerySchema.safeParse({
                ...filters,
                desde: range.desde,
                hasta: addDays(range.hasta, 1),
              }).success
                ? undefined
                : 'Hasta 12 meses.'
            }
            onChange={(range) => {
              update({ desde: range.desde, hasta: addDays(range.hasta, 1) });
            }}
          />
        )}
        {(['predio', 'cliente'] as const).map((key) => (
          <FilterSelect
            key={key}
            label={key === 'predio' ? 'Predio' : 'Cliente'}
            value={params.get(key) ?? ''}
            options={((key === 'predio' ? data?.filters.sites : data?.filters.clients) ?? []).map(
              (item) => [item.id, item.name],
            )}
            onChange={(next) => {
              update({ [key]: next });
            }}
          />
        ))}
      </FilterBar>
      {!valid.success && (
        <Alert role="alert">
          El período no es válido: el inicio va antes del fin y abarca hasta 12 meses.
        </Alert>
      )}
      {(incidents.isError || times.isError || panic.isError) && (
        <Alert role="alert">
          No pudimos cargar todo el reporte.{' '}
          <Button variant="outline" size="sm" onClick={refresh}>
            Reintentar
          </Button>
        </Alert>
      )}
      {loading ? (
        <div role="status" className="space-y-3">
          <span className="sr-only">Cargando reporte…</span>
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-80 w-full" />
        </div>
      ) : data && times.data && panic.data ? (
        <>
          <dl className="grid gap-px border-[1.5px] border-input bg-border sm:grid-cols-3 xl:grid-cols-6">
            <Kpi
              label="Incidentes"
              value={data.total}
              detail={<Delta current={data.total} previous={data.previous.total} judge={false} />}
            />
            <Kpi
              label="Gravedad alta"
              value={data.highSeverity}
              tone={data.highSeverity ? 'text-danger' : undefined}
              detail={<Delta current={data.highSeverity} previous={data.previous.highSeverity} />}
            />
            <Kpi
              label="Clasificación"
              value={duration(times.data.totals.classification.averageMs)}
              detail={
                <Delta
                  current={times.data.totals.classification.averageMs}
                  previous={times.data.previousTotals.classification.averageMs}
                  format={duration}
                />
              }
            />
            <Kpi
              label="Respuesta a pánico"
              value={duration(times.data.totals.panic.averageMs)}
              detail={
                <Delta
                  current={times.data.totals.panic.averageMs}
                  previous={times.data.previousTotals.panic.averageMs}
                  format={duration}
                />
              }
            />
            <Kpi
              label="Falsas alarmas"
              value={percent(panic.data.falseAlarmProportion)}
              detail={
                <Delta
                  current={panic.data.falseAlarmProportion}
                  previous={panic.data.previous.falseAlarmProportion}
                  format={points}
                />
              }
            />
            <Kpi
              label="Seguimiento abierto"
              value={data.openFollowUpsTotal}
              detail="Hoy, de cualquier fecha"
            />
          </dl>

          <div className="grid gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <Heatmap
              grid={data.byWeekdayTimeBand}
              onSelect={(day, band, label) => {
                open('incidentes', label, { dia: String(day), franja: String(band) });
              }}
            />
            <div className="grid content-start gap-4">
              <CountBars
                title="Por tipo"
                rows={[...data.byType].sort((a, b) => b.value - a.value)}
                onSelect={(id, name) => {
                  open('incidentes', name, { tipo: id });
                }}
              />
              <CountBars
                title="Por gravedad"
                rows={data.bySeverity}
                barClassName={(row) =>
                  row.id === 'high'
                    ? 'bg-danger'
                    : row.id === 'none'
                      ? 'bg-muted-foreground'
                      : undefined
                }
                onSelect={(id, name) => {
                  open('incidentes', `Gravedad: ${name.toLowerCase()}`, { gravedad: id });
                }}
              />
            </div>
          </div>
          <SiteTable
            report={data}
            times={times.data}
            isAdmin={user?.role === 'admin'}
            onSelectSite={(id, name) => {
              open('incidentes', name, { predio: id });
            }}
          />
          <PanicStrip
            report={panic.data}
            onSelect={(title, segmentFilters) => {
              open('panico', title, segmentFilters);
            }}
          />
          <OpenFollowUps
            report={data}
            predio={params.get('predio') ?? undefined}
            byClient={Boolean(filters.cliente)}
          />
        </>
      ) : null}
      {segment && data && (
        <SegmentDetail
          segment={segment}
          baseQuery={{ ...filters, desde: data.desde, hasta: data.hasta }}
          timezone={timezone}
          onClose={() => {
            setSegment(null);
          }}
        />
      )}
    </section>
  );
}
