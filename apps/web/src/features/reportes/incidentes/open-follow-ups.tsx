import { Link } from 'react-router';
import { INCIDENT_TYPE_LABELS, type IncidentReportData } from '@garita/shared';
import { DataTable } from '@/components/data-table';
import { Panel } from '@/components/panel';
import { SeverityBadge, ageText } from '@/features/incidentes/incident-ui';
import { fullDateTime } from '@/lib/format-date';
import { cn } from '@/lib/utils';

const SHOWN = 10;
const AGES = [
  { key: 'older', label: 'más de 30 días', tone: 'text-danger' },
  { key: 'month', label: 'de 7 a 30 días', tone: 'text-warning' },
  { key: 'week', label: 'menos de 7 días', tone: undefined },
] as const;

/**
 * Lo que sigue sin cerrar, por antigüedad y con los más viejos a la vista. Es trabajo de hoy: no
 * depende del período, y la lista completa vive en Incidentes.
 */
export function OpenFollowUps({
  report,
  predio,
  byClient,
}: {
  report: IncidentReportData;
  predio?: string;
  /** Filtrado por cliente: Incidentes no tiene ese filtro, así que el enlace no promete un número. */
  byClient: boolean;
}) {
  const list = new URLSearchParams({ vista: 'todos', seguimiento: 'open', orden: 'fecha:asc' });
  if (predio) list.set('predio', predio);
  const rows = report.openFollowUps.slice(0, SHOWN);
  return (
    <Panel
      title={
        <>
          Qué quedó abierto
          <span className="ml-2 font-sans text-sm font-normal tracking-normal text-muted-foreground normal-case">
            hoy, sin importar el período
          </span>
        </>
      }
      actions={
        report.openFollowUpsTotal > 0 && (
          <Link
            to={`/incidentes?${list.toString()}`}
            className="font-semibold underline-offset-4 hover:underline"
          >
            {byClient
              ? 'Ver todos los abiertos'
              : report.openFollowUpsTotal === 1
                ? 'Ver el seguimiento'
                : `Ver los ${String(report.openFollowUpsTotal)}`}{' '}
            →
          </Link>
        )
      }
    >
      {report.openFollowUpsTotal === 0 ? (
        <p className="p-4 text-base">
          No hay incidentes con seguimiento abierto. Se abren al clasificar uno marcando “Requiere
          seguimiento”.
        </p>
      ) : (
        <>
          <dl className="grid gap-px border-b border-border bg-border sm:grid-cols-3">
            {AGES.map(({ key, label, tone }) => {
              const value = report.openFollowUpsByAge[key];
              return (
                <div key={key} className="flex items-baseline gap-3 bg-card px-4 py-3">
                  <dt className="order-2 text-base">{label}</dt>
                  <dd
                    className={cn(
                      'order-1 t-numeral text-3xl leading-none',
                      value > 0 ? tone : 'text-muted-foreground',
                    )}
                  >
                    {value}
                  </dd>
                </div>
              );
            })}
          </dl>
          <DataTable
            label="Incidentes con seguimiento abierto"
            sortable={false}
            rows={rows}
            getRowId={(row) => row.id}
            columns={[
              {
                id: 'age',
                header: 'Abierto',
                width: 120,
                className: 'font-semibold tabular-nums',
                cell: (row) => (
                  <time dateTime={row.openedAt} title={fullDateTime(row.openedAt, report.timezone)}>
                    {ageText(row.ageMs)}
                  </time>
                ),
              },
              {
                id: 'type',
                header: 'Incidente',
                width: 232,
                cell: (row) => (
                  <Link
                    to={`/incidentes/${row.id}`}
                    className="font-semibold underline decoration-input underline-offset-4 hover:decoration-current"
                  >
                    {INCIDENT_TYPE_LABELS[row.type]}
                  </Link>
                ),
              },
              { id: 'site', header: 'Predio', width: 328, cell: (row) => row.site.name },
              {
                id: 'severity',
                header: 'Gravedad',
                width: 120,
                cell: (row) => <SeverityBadge severity={row.severity} />,
              },
              {
                id: 'last',
                header: 'Última acción',
                cell: (row) =>
                  row.lastAction ?? (
                    <span className="text-muted-foreground">Sin acciones todavía</span>
                  ),
              },
            ]}
          />
          {rows.length > 0 && report.openFollowUpsTotal > rows.length && (
            <p className="border-t border-border px-4 py-2.5 text-muted-foreground">
              Los {rows.length} más antiguos de {report.openFollowUpsTotal}.
            </p>
          )}
        </>
      )}
    </Panel>
  );
}
