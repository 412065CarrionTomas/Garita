import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import {
  reportPendingResponseSchema,
  reportPointsResponseSchema,
  responseTimesReportSchema,
} from '@garita/shared';
import { apiGet } from '@/lib/api-client';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { durationText, fullDateTime } from '@/lib/format-date';
import { cn } from '@/lib/utils';
import { duration } from './incidentes/format';
import { Panel } from '@/components/panel';

interface Scope {
  /** Fechas del período; el orden de los parámetros lo fija `scopeQuery`. */
  period: Record<string, string>;
  predio?: string;
}
/** Siempre el mismo orden de parámetros: una misma consulta tiene una sola clave y una sola petición. */
const scopeQuery = (period: Record<string, string>, predio?: string) =>
  new URLSearchParams({ ...period, ...(predio ? { predio } : {}) }).toString();

/** Lo que espera una decisión del supervisor: son los pendientes propios de las rondas. */
export function SupervisorPending({
  period,
  predio,
  timezone,
  enabled,
}: Scope & { timezone: string; enabled: boolean }) {
  const pending = useQuery({
    queryKey: ['reports', 'pending', predio],
    queryFn: () =>
      apiGet(`/reportes/pendientes?${scopeQuery({}, predio)}`, reportPendingResponseSchema),
    refetchInterval: 30_000,
    placeholderData: keepPreviousData,
  });
  // Rondas incumplidas: cuánto tarda un supervisor en ver el aviso (los incidentes van en su reporte).
  const times = useQuery({
    queryKey: ['reports', 'response-times', period, predio],
    queryFn: () =>
      apiGet(
        `/reportes/tiempos-de-respuesta?${scopeQuery(period, predio)}`,
        responseTimesReportSchema,
      ),
    placeholderData: keepPreviousData,
    enabled,
  });
  const missed = times.data?.totals.missedRound;
  const date = (value: string | null) => (value ? fullDateTime(value, timezone) : 'Sin pendientes');
  const age = (value: string | null) =>
    value
      ? `Más antiguo: ${date(value)} (hace ${durationText(pending.dataUpdatedAt - Date.parse(value))})`
      : 'Sin pendientes';
  const rows = pending.data
    ? [
        {
          to: '/revision',
          count: pending.data.inReview.count,
          label: 'rondas en revisión',
          meta: age(pending.data.inReview.oldestAt),
        },
        ...(missed
          ? [
              {
                to: '/avisos?tipo=round_missed',
                count: missed.unanswered,
                label: 'avisos de ronda incumplida sin ver en el período',
                meta: `Tiempo hasta verlos: promedio ${duration(missed.averageMs)}, máximo ${duration(missed.maximumMs)}`,
              },
            ]
          : []),
        {
          to: '/avisos?tipo=shift_unsynced',
          count: pending.data.unsynced.count,
          label: 'turnos sin sincronizar',
          meta: age(pending.data.unsynced.oldestAt),
        },
        {
          to: '/turnos?vista=lista&estado=problema',
          count: pending.data.unassigned.count,
          label: 'turnos futuros sin vigilador',
          meta: `Próximo: ${date(pending.data.unassigned.nextAt)}`,
        },
      ]
    : [];
  return (
    <Panel title="Pendientes del supervisor" className="h-full">
      {times.isError && (
        <Alert role="alert" className="m-4 w-auto">
          No pudimos cargar el tiempo de respuesta a rondas incumplidas.{' '}
          <Button variant="outline" onClick={() => void times.refetch()}>
            Reintentar
          </Button>
        </Alert>
      )}
      {pending.isPending && (
        <p role="status" className="p-4">
          Cargando pendientes…
        </p>
      )}
      {pending.isError && (
        <Alert role="alert" className="m-4 w-auto">
          No pudimos cargar los pendientes.{' '}
          <Button variant="outline" onClick={() => void pending.refetch()}>
            Reintentar
          </Button>
        </Alert>
      )}
      {pending.data && (
        <div aria-busy={pending.isPlaceholderData || times.isPlaceholderData}>
          <ul className="divide-y divide-border">
            {rows.map((row) => (
              <li key={row.to} className="px-4 py-2.5">
                <Link className="group flex items-baseline gap-3 font-semibold" to={row.to}>
                  <span
                    className={cn(
                      't-numeral w-9 shrink-0 text-right text-2xl',
                      row.count === 0 && 'text-muted-foreground',
                    )}
                  >
                    {row.count}
                  </span>{' '}
                  <span className="underline-offset-4 group-hover:underline">{row.label}</span>
                </Link>
                <span className="block pl-12 text-muted-foreground">{row.meta}</span>
              </li>
            ))}
          </ul>
          <p className="border-t border-border px-4 py-2.5 text-muted-foreground">
            De hoy, en el predio elegido; los avisos sin ver, del período. {pending.data.message}.
          </p>
        </div>
      )}
    </Panel>
  );
}

/** Los diez puntos con mayor proporción de lecturas marcadas, y si el problema es del punto o de alguien. */
export function FrequentPoints({ period, predio, enabled }: Scope & { enabled: boolean }) {
  const points = useQuery({
    queryKey: ['reports', 'points', period, predio],
    queryFn: () =>
      apiGet(
        `/reportes/puntos-marcas-frecuentes?${scopeQuery(period, predio)}`,
        reportPointsResponseSchema,
      ),
    placeholderData: keepPreviousData,
    enabled,
  });
  return (
    <Panel title="Puntos con marcas frecuentes" className="xl:absolute xl:inset-0">
      {points.isPending && (
        <p role="status" className="p-4">
          Cargando puntos…
        </p>
      )}
      {points.isError && (
        <Alert role="alert" className="m-4 w-auto">
          No pudimos cargar los puntos.{' '}
          <Button variant="outline" onClick={() => void points.refetch()}>
            Reintentar
          </Button>
        </Alert>
      )}
      {points.data?.items.length === 0 && (
        <p className="p-4">No hay puntos con marcas frecuentes.</p>
      )}
      <div aria-busy={points.isPlaceholderData}>
        <ul className="divide-y divide-border">
          {points.data?.items.map((point) => {
            const percent = point.proportion * 100;
            const concentrated = point.distribution === 'concentrated';
            return (
              <li key={point.id} className="px-4 py-2.5">
                <p className="flex items-baseline justify-between gap-3">
                  <span className="truncate font-semibold" title={point.name}>
                    {point.name}
                  </span>
                  <span className="t-numeral shrink-0">
                    {percent.toLocaleString('es-AR', { maximumFractionDigits: 1 })} %
                  </span>
                </p>
                <p
                  className="truncate text-muted-foreground"
                  title={`${point.site.name}: ${String(point.markedRecords)} de ${String(point.validRecords)} lecturas con marcas`}
                >
                  {point.site.name} · {point.markedRecords} de {point.validRecords}
                </p>
                <p
                  className={cn(
                    concentrated ? 'font-semibold text-warning' : 'text-muted-foreground',
                  )}
                >
                  {concentrated
                    ? 'Concentradas en un vigilador'
                    : `Repartidas entre ${String(point.guardCount)} vigiladores: revisar el punto`}
                </p>
              </li>
            );
          })}
        </ul>
      </div>
      <p className="border-t border-border px-4 py-2.5 text-muted-foreground">
        Lecturas marcadas sobre las válidas del período y predio, sin filtrar por cliente ni
        vigilador.
      </p>
    </Panel>
  );
}
