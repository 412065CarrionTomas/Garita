import { useState } from 'react';
import type { IncidentReportData, ResponseTimesReport, ResponseTimeSummary } from '@garita/shared';
import { DataTable, type DataColumn } from '@/components/data-table';
import { EmptyState } from '@/components/empty-state';
import { Panel } from '@/components/panel';
import { SegmentedFilter } from '@/components/segmented-filter';
import { cn } from '@/lib/utils';
import { duration } from './format';

type Times = ResponseTimesReport['totals'];
interface Row {
  id: string;
  name: string;
  times: Times | null;
}
interface SiteRow extends Row {
  incidents: number;
  high: number;
}

/** Promedio y, abajo, el peor caso: un buen promedio puede esconder una respuesta de horas. */
function TimeCell({ summary }: { summary: ResponseTimeSummary | undefined }) {
  if (summary?.averageMs == null) return <span className="text-muted-foreground">—</span>;
  return (
    <span className="block tabular-nums">
      <span className="block font-semibold">{duration(summary.averageMs)}</span>
      <span className="block text-muted-foreground">máx. {duration(summary.maximumMs)}</span>
    </span>
  );
}

/** Un pendiente se destaca; el cero queda apagado para que resalte lo que falta. */
function PendingCell({ value }: { value: number }) {
  return (
    <span
      className={cn(
        'tabular-nums',
        value > 0 ? 'font-semibold text-danger' : 'text-muted-foreground',
      )}
    >
      {value}
    </span>
  );
}

function timeColumns<T extends Row>(): DataColumn<T>[] {
  return [
    {
      id: 'panic',
      header: 'Respuesta a pánico',
      type: 'number',
      align: 'right',
      width: 176,
      value: (row) => row.times?.panic.averageMs,
      cell: (row) => <TimeCell summary={row.times?.panic} />,
    },
    {
      id: 'classification',
      header: 'Clasificación',
      type: 'number',
      align: 'right',
      width: 152,
      value: (row) => row.times?.classification.averageMs,
      cell: (row) => <TimeCell summary={row.times?.classification} />,
    },
  ];
}

const escalatedColumn = <T extends Row>(): DataColumn<T> => ({
  id: 'escalated',
  header: 'Escalados',
  type: 'number',
  align: 'right',
  width: 120,
  value: (row) => row.times?.panic.escalated ?? 0,
  cell: (row) => <PendingCell value={row.times?.panic.escalated ?? 0} />,
});

/** Una ronda incumplida sola no tiene pánicos ni clasificaciones que mostrar: esas filas quedan afuera. */
const hasResponses = (times: Times) =>
  times.panic.count +
    times.panic.unanswered +
    times.classification.count +
    times.classification.unanswered >
  0;

function siteRows(report: IncidentReportData, times: ResponseTimesReport): SiteRow[] {
  const rows = new Map<string, SiteRow>(
    report.bySite.map((site) => [
      site.id,
      { id: site.id, name: site.name, incidents: site.value, high: site.high, times: null },
    ]),
  );
  for (const site of times.bySite) {
    const row = rows.get(site.id);
    // Un predio sin incidentes puede tener pánicos: igual hay que ver cómo se respondió.
    if (row) row.times = site.times;
    else if (hasResponses(site.times))
      rows.set(site.id, {
        id: site.id,
        name: site.name,
        incidents: 0,
        high: 0,
        times: site.times,
      });
  }
  return [...rows.values()].sort(
    (a, b) => b.incidents - a.incidents || a.name.localeCompare(b.name, 'es'),
  );
}

/**
 * Cuánto pasa en cada predio y qué tan rápido se responde, en la misma fila: así se ve si el predio
 * con más incidentes es también el peor atendido. La otra vista mide a cada supervisor.
 */
export function SiteTable({
  report,
  times,
  isAdmin,
  onSelectSite,
}: {
  report: IncidentReportData;
  times: ResponseTimesReport;
  isAdmin: boolean;
  onSelectSite: (id: string, name: string) => void;
}) {
  const [view, setView] = useState<'predios' | 'supervisores'>('predios');
  const sites = siteRows(report, times);
  const people: Row[] = ('bySupervisor' in times ? times.bySupervisor : [times.own]).filter(
    (person) => hasResponses(person.times),
  );
  const max = Math.max(1, ...sites.map((site) => site.incidents));
  const empty = <EmptyState className="m-4" title="Sin datos en el período" />;
  return (
    <Panel
      title="Dónde pasa y cómo se responde"
      actions={
        <SegmentedFilter
          ariaLabel="Agrupar por"
          options={[
            { value: 'predios', label: 'Por predio' },
            { value: 'supervisores', label: isAdmin ? 'Por supervisor' : 'Mis tiempos' },
          ]}
          value={view}
          onChange={setView}
        />
      }
    >
      {view === 'predios' ? (
        sites.length === 0 ? (
          empty
        ) : (
          <DataTable<SiteRow>
            key="predios"
            label="Incidentes y respuesta por predio"
            paginated="predios"
            rows={sites}
            getRowId={(row) => row.id}
            columns={[
              {
                id: 'name',
                header: 'Predio',
                value: (row) => row.name,
                cell: (row) =>
                  row.incidents > 0 ? (
                    <button
                      type="button"
                      aria-label={`Ver incidentes: ${row.name}`}
                      onClick={() => {
                        onSelectSite(row.id, row.name);
                      }}
                      className="block max-w-full truncate text-left font-semibold underline decoration-input underline-offset-4 hover:decoration-current"
                    >
                      {row.name}
                    </button>
                  ) : (
                    <span className="font-semibold">{row.name}</span>
                  ),
              },
              {
                id: 'incidents',
                header: 'Incidentes',
                type: 'number',
                width: 184,
                value: (row) => row.incidents,
                cell: (row) => (
                  <span className="flex items-center gap-3">
                    <span aria-hidden="true" className="h-2.5 min-w-0 flex-1 bg-muted">
                      <span
                        className="block h-full bg-foreground"
                        style={{ width: `${String((row.incidents / max) * 100)}%` }}
                      />
                    </span>
                    <span className="t-numeral w-8 text-right">{row.incidents}</span>
                  </span>
                ),
              },
              {
                id: 'high',
                header: 'Graves',
                type: 'number',
                align: 'right',
                width: 96,
                value: (row) => row.high,
                cell: (row) => <PendingCell value={row.high} />,
              },
              ...timeColumns<SiteRow>(),
              {
                id: 'unconfirmed',
                header: 'Sin confirmar',
                type: 'number',
                align: 'right',
                width: 144,
                value: (row) => row.times?.panic.unanswered ?? 0,
                cell: (row) => <PendingCell value={row.times?.panic.unanswered ?? 0} />,
              },
              {
                id: 'unclassified',
                header: 'Sin clasificar',
                type: 'number',
                align: 'right',
                width: 144,
                value: (row) => row.times?.classification.unanswered ?? 0,
                cell: (row) => <PendingCell value={row.times?.classification.unanswered ?? 0} />,
              },
              escalatedColumn<SiteRow>(),
            ]}
          />
        )
      ) : people.length === 0 ? (
        empty
      ) : (
        <DataTable<Row>
          key="supervisores"
          label="Tiempos por supervisor"
          paginated="supervisores"
          rows={people}
          getRowId={(row) => row.id}
          columns={[
            {
              id: 'name',
              header: 'Supervisor',
              className: 'font-semibold',
              value: (row) => row.name,
            },
            {
              id: 'panics',
              header: 'Pánicos',
              type: 'number',
              align: 'right',
              width: 120,
              className: 'tabular-nums',
              value: (row) => row.times?.panic.count ?? 0,
            },
            {
              id: 'classified',
              header: 'Clasificados',
              type: 'number',
              align: 'right',
              width: 144,
              className: 'tabular-nums',
              value: (row) => row.times?.classification.count ?? 0,
            },
            ...timeColumns<Row>(),
            escalatedColumn<Row>(),
          ]}
        />
      )}
      <p className="border-t border-border px-4 py-2.5 text-muted-foreground">
        Pánico: del envío a la confirmación. Clasificación: de la recepción a la primera decisión.
        Lo que no tuvo respuesta queda fuera del promedio y se cuenta aparte.
      </p>
    </Panel>
  );
}
