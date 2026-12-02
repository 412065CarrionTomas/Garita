import {
  INCIDENT_TYPE_LABELS,
  type PortalRounds,
  type portalEmergenciesSchema,
  type portalIncidentsSchema,
} from '@garita/shared';
import type { z } from 'zod';
import type { UseQueryResult } from '@tanstack/react-query';
import { Kpi } from '@/components/kpi';
import { durationText } from '@/lib/format-date';
import { COMPLIANCE_THRESHOLD } from '../reportes/charts/compliance-tone';

const percent = (value: number) =>
  `${value.toLocaleString('es-AR', { maximumFractionDigits: 1 })} %`;

/** "▲ sube 2,3 pp" contra el período anterior; dice cuál de los dos no tiene dato. */
function delta(now: number | null, before: number | null) {
  if (now === null) return 'Sin datos de este período';
  if (before === null) return 'Sin datos del período anterior';
  const diff = Math.round((now - before) * 10) / 10;
  if (diff === 0) return 'Igual que el período anterior';
  const amount = Math.abs(diff).toLocaleString('es-AR', { maximumFractionDigits: 1 });
  return (
    <>
      <span aria-hidden="true">{diff > 0 ? '▲ ' : '▼ '}</span>
      {diff > 0 ? 'sube' : 'baja'} {amount} pp vs. período anterior
    </>
  );
}

/**
 * Los predios con menor cumplimiento, solo si hay más de uno para comparar y alguno falló: con todo
 * al 100 % no hay un "más bajo". Los empatados van todos.
 */
function worstSites(report: PortalRounds) {
  const rated = report.bySite.filter((row) => row.totals.percentage !== null);
  if (rated.length < 2) return [];
  const lowest = Math.min(...rated.map((row) => row.totals.percentage ?? 100));
  return lowest < 100 ? rated.filter((row) => row.totals.percentage === lowest) : [];
}

/** Cifra de una lista que llega aparte: mientras carga o si falló, nunca se muestra como cero. */
function pendingDetail(query: UseQueryResult) {
  return query.isError ? 'No disponible' : 'Cargando…';
}
/** La cifra: "—" si falló (como en el resumen), "…" mientras carga. */
function pendingValue(query: UseQueryResult) {
  return query.isError ? '—' : '…';
}
/** Hasta tres nombres; el resto se cuenta, para que muchos empatados no llenen el indicador. */
const MAX_NAMES = 3;
function siteNames(rows: { site: { name: string } }[]) {
  const names = rows
    .slice(0, MAX_NAMES)
    .map((row) => row.site.name)
    .join(', ');
  const rest = rows.length - MAX_NAMES;
  return rest > 0 ? `${names} y ${String(rest)} más` : names;
}

/** Las cuatro cifras que responden "¿se está cumpliendo?" antes de mirar cualquier gráfico. */
export function PortalKpis({
  report,
  incidents,
  emergencies,
  onIncidents,
  onEmergencies,
}: {
  report: PortalRounds;
  incidents: UseQueryResult<z.infer<typeof portalIncidentsSchema>>;
  emergencies: UseQueryResult<z.infer<typeof portalEmergenciesSchema>>;
  onIncidents: () => void;
  onEmergencies: () => void;
}) {
  const { totals } = report;
  const failed = totals.incompleta + totals.no_realizada;
  const worst = worstSites(report);
  const incidentData = incidents.data;
  const emergencyData = emergencies.data;
  const median = emergencyData?.summary.medianMs ?? null;
  const slowest = emergencyData?.summary.maxMs ?? null;
  const below = totals.percentage !== null && totals.percentage < COMPLIANCE_THRESHOLD;
  return (
    <dl
      aria-label="Indicadores del período"
      className="grid gap-px overflow-hidden rounded-md border border-border bg-border sm:grid-cols-2 xl:grid-cols-4 [&_dd:last-child]:text-base [&_dd:last-child]:text-foreground"
    >
      <Kpi
        label="Cumplimiento"
        value={totals.percentage === null ? 'Sin datos' : percent(totals.percentage)}
        tone={below ? 'text-danger' : undefined}
        detail={
          <>
            {delta(totals.percentage, report.previous.totals.percentage)}
            <span className="block text-muted-foreground">
              Meta {COMPLIANCE_THRESHOLD} % · {totals.en_verificacion.toLocaleString('es-AR')} en
              verificación, fuera del porcentaje
            </span>
          </>
        }
      />
      <Kpi
        label="Rondas con falla"
        value={failed.toLocaleString('es-AR')}
        tone={failed > 0 ? 'text-danger' : undefined}
        detail={
          <>
            {totals.no_realizada.toLocaleString('es-AR')} no realizadas ·{' '}
            {totals.incompleta.toLocaleString('es-AR')} incompletas, de{' '}
            {totals.evaluated.toLocaleString('es-AR')}
            {worst.length > 0 && (
              <span className="block text-muted-foreground">
                {worst.length === 1 ? 'Más bajo' : 'Más bajos'}: {siteNames(worst)} (
                {percent(worst[0]?.totals.percentage ?? 0)})
              </span>
            )}
          </>
        }
      />
      <Kpi
        label="Incidentes"
        value={incidentData ? incidentData.total.toLocaleString('es-AR') : pendingValue(incidents)}
        onOpen={incidentData?.total ? onIncidents : undefined}
        detail={
          !incidentData ? (
            pendingDetail(incidents)
          ) : incidentData.summary.topType ? (
            <>
              Más frecuente: {INCIDENT_TYPE_LABELS[incidentData.summary.topType.type]} (
              {incidentData.summary.topType.count.toLocaleString('es-AR')})
              <span className="block text-muted-foreground">
                {incidentData.summary.withPhotos.toLocaleString('es-AR')} con fotos
              </span>
            </>
          ) : (
            'Sin incidentes compartidos'
          )
        }
      />
      <Kpi
        label="Emergencias"
        value={
          emergencyData ? emergencyData.total.toLocaleString('es-AR') : pendingValue(emergencies)
        }
        onOpen={emergencyData?.total ? onEmergencies : undefined}
        detail={
          !emergencyData ? (
            pendingDetail(emergencies)
          ) : median !== null && slowest !== null ? (
            <>
              Respuesta típica: {durationText(median)}
              <span className="block text-muted-foreground">
                La más lenta: {durationText(slowest)}
              </span>
            </>
          ) : (
            'Sin emergencias en el período'
          )
        }
      />
    </dl>
  );
}
