import {
  INCIDENT_TYPE_LABELS,
  type PortalRounds,
  type portalEmergenciesSchema,
  type portalIncidentsSchema,
} from '@garita/shared';
import type { z } from 'zod';
import { Kpi } from '@/components/kpi';
import { durationText } from '@/lib/format-date';
import { COMPLIANCE_THRESHOLD } from '../reportes/charts/compliance-tone';

const percent = (value: number) =>
  `${value.toLocaleString('es-AR', { maximumFractionDigits: 1 })} %`;

/** "▲ 2,3 pp" contra el período anterior; sin dato de alguno de los dos, no compara. */
function delta(now: number | null, before: number | null) {
  if (now === null || before === null) return 'Sin período anterior para comparar';
  const diff = Math.round((now - before) * 10) / 10;
  if (diff === 0) return 'Igual que el período anterior';
  const amount = Math.abs(diff).toLocaleString('es-AR', { maximumFractionDigits: 1 });
  return `${diff > 0 ? '▲ sube' : '▼ baja'} ${amount} pp vs. período anterior`;
}

/** El predio con menor cumplimiento, solo si hay más de uno para comparar. */
function worstSite(report: PortalRounds) {
  const rated = report.bySite.filter((row) => row.totals.percentage !== null);
  if (rated.length < 2) return null;
  return rated.reduce((worst, row) =>
    (row.totals.percentage ?? 0) < (worst.totals.percentage ?? 0) ? row : worst,
  );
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
  incidents?: z.infer<typeof portalIncidentsSchema>;
  emergencies?: z.infer<typeof portalEmergenciesSchema>;
  onIncidents: () => void;
  onEmergencies: () => void;
}) {
  const { totals } = report;
  const failed = totals.incompleta + totals.no_realizada;
  const worst = worstSite(report);
  const median = emergencies?.summary.medianMs ?? null;
  const slowest = emergencies?.summary.maxMs ?? null;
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
            {worst && (
              <span className="block text-muted-foreground">
                Más bajo: {worst.site.name} ({percent(worst.totals.percentage ?? 0)})
              </span>
            )}
          </>
        }
      />
      <Kpi
        label="Incidentes"
        value={incidents ? incidents.total.toLocaleString('es-AR') : '…'}
        onOpen={incidents?.total ? onIncidents : undefined}
        detail={
          incidents?.summary.topType ? (
            <>
              Más frecuente: {INCIDENT_TYPE_LABELS[incidents.summary.topType.type]} (
              {incidents.summary.topType.count.toLocaleString('es-AR')})
              <span className="block text-muted-foreground">
                {incidents.summary.withPhotos.toLocaleString('es-AR')} con fotos
              </span>
            </>
          ) : (
            'Sin incidentes compartidos'
          )
        }
      />
      <Kpi
        label="Emergencias"
        value={emergencies ? emergencies.total.toLocaleString('es-AR') : '…'}
        onOpen={emergencies?.total ? onEmergencies : undefined}
        detail={
          median !== null && slowest !== null ? (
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
