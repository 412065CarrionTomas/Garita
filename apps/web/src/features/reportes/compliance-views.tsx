import type { ComplianceReport } from '@garita/shared';
import { cn } from '@/lib/utils';
import { EmptyState } from '@/components/empty-state';
import { DataTable, type DataColumn } from '@/components/data-table';
import { FAILURE_HATCH } from './charts/chart-theme';
import { COMPLIANCE_THRESHOLD } from './charts/compliance-tone';
import type { ComplianceRow } from './compliance-rows';

type Totals = ComplianceReport['totals'];

/** Barra de cumplimiento: tinta; bajo el umbral, rayada en rojo (la forma avisa además del color). */
export function ComplianceBar({ value }: { value: number }) {
  const low = value < COMPLIANCE_THRESHOLD;
  return (
    <span
      aria-hidden="true"
      className={cn(
        'block h-2.5 w-20 shrink-0 border-[1.5px]',
        low ? 'border-danger' : 'border-foreground',
      )}
    >
      <span
        className="block h-full bg-foreground"
        style={{
          width: `${value}%`,
          ...(low && {
            background:
              'repeating-linear-gradient(45deg, var(--danger) 0 4px, transparent 4px 8px)',
          }),
        }}
      />
    </span>
  );
}

const parts = [
  {
    key: 'ontime',
    label: 'A tiempo',
    read: (t: Totals) => t.complete - t.complete_late,
    className: 'bg-foreground',
    hatch: false,
  },
  {
    key: 'late',
    label: 'Tardía',
    read: (t: Totals) => t.complete_late,
    className: 'bg-warning',
    hatch: false,
  },
  {
    key: 'failed',
    label: 'Incompleta o no realizada',
    read: (t: Totals) => t.incomplete + t.not_done,
    className: 'border border-danger',
    hatch: true,
  },
] as const;

/** De qué se compone lo evaluado, en proporción: entra en cualquier ancho, haya 10 o 1000 ventanas. */
function MixBar({ totals }: { totals: Totals }) {
  return (
    <span aria-hidden="true" className="flex h-3 min-w-0 flex-1 bg-muted">
      {parts.map(({ key, read, className, hatch }) => {
        const share = totals.evaluated === 0 ? 0 : (read(totals) / totals.evaluated) * 100;
        return share > 0 ? (
          <span
            key={key}
            className={cn('block h-full', className)}
            style={{ width: `${String(share)}%`, ...(hatch && { background: FAILURE_HATCH }) }}
          />
        ) : null;
      })}
    </span>
  );
}

const percent = (value: number) =>
  `${value.toLocaleString('es-AR', { maximumFractionDigits: 1 })} %`;

/**
 * Cumplimiento de cada predio, vigilador o día, una fila por cada uno. Programadas = ventanas
 * evaluadas (fuera de revisión y de sincronización). El nombre abre sus ventanas.
 */
export function ComplianceTable({
  header,
  noun,
  rows,
  onSelect,
}: {
  /** Qué es cada fila: "Predio", "Vigilador" o "Día". */
  header: string;
  /** En plural, para el paginado. */
  noun: string;
  rows: ComplianceRow[];
  onSelect: (id: string, name: string) => void;
}) {
  if (rows.length === 0)
    return (
      <EmptyState
        className="m-4"
        title="Sin datos en este período"
        description="Probá con otro período o quitá algún filtro."
      />
    );
  const columns: DataColumn<ComplianceRow>[] = [
    {
      id: 'name',
      header,
      value: (row) => row.day ?? row.name,
      cell: (row) => (
        <button
          type="button"
          aria-label={`Ver ventanas: ${row.name}`}
          onClick={() => {
            onSelect(row.id, row.name);
          }}
          className="block max-w-full truncate text-left font-semibold tabular-nums underline decoration-input underline-offset-4 hover:decoration-current"
        >
          {row.name}
        </button>
      ),
    },
    ...(
      [
        ['evaluated', 'Programadas', 116, (t: Totals) => t.evaluated],
        ['ontime', 'A tiempo', 100, (t: Totals) => t.complete - t.complete_late],
        ['late', 'Tardías', 92, (t: Totals) => t.complete_late],
        ['incomplete', 'Incompletas', 116, (t: Totals) => t.incomplete],
        ['not_done', 'No realizadas', 128, (t: Totals) => t.not_done],
      ] as const
    ).map(([id, columnHeader, width, read]): DataColumn<ComplianceRow> => ({
      id,
      header: columnHeader,
      type: 'number',
      align: 'right',
      width,
      value: (row) => read(row.totals),
      className: 't-numeral',
    })),
    {
      id: 'percentage',
      header: 'Cumplimiento',
      type: 'number',
      width: 208,
      value: (row) => row.totals.percentage,
      cell: ({ totals }) =>
        totals.percentage === null ? (
          <span className="text-muted-foreground">Sin datos</span>
        ) : (
          <span className="flex items-center gap-3">
            <MixBar totals={totals} />
            <span
              className={cn(
                't-numeral w-16 text-right',
                totals.percentage < COMPLIANCE_THRESHOLD && 'text-danger',
              )}
            >
              {percent(totals.percentage)}
            </span>
            {totals.percentage < COMPLIANCE_THRESHOLD && (
              <>
                <span aria-hidden="true" className="text-danger">
                  ▼
                </span>
                <span className="sr-only">REVISAR</span>
              </>
            )}
          </span>
        ),
    },
  ];
  return (
    <>
      <DataTable
        label={`Cumplimiento por ${header.toLocaleLowerCase('es')}`}
        paginated={noun}
        rows={rows}
        columns={columns}
        getRowId={(row) => row.id}
      />
      <ul
        aria-label="Referencias"
        className="flex flex-wrap gap-x-5 gap-y-2 border-t border-border px-4 py-2.5 text-muted-foreground"
      >
        {parts.map(({ key, label, className, hatch }) => (
          <li key={key} className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className={cn('block h-3 w-5', className)}
              style={hatch ? { background: FAILURE_HATCH } : undefined}
            />
            {label}
          </li>
        ))}
        <li>
          <span aria-hidden="true" className="text-danger">
            ▼
          </span>{' '}
          Bajo el {COMPLIANCE_THRESHOLD} %
        </li>
      </ul>
    </>
  );
}
