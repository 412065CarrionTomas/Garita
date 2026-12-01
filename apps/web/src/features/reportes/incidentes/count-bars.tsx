import { Panel } from '@/components/panel';
import { cn } from '@/lib/utils';

export interface CountRow {
  id: string;
  name: string;
  value: number;
}

/**
 * Barras horizontales con el número a la vista. Cada fila es un botón que abre el detalle de ese
 * segmento; el texto del botón dice nombre y cantidad, así que no hace falta tabla aparte.
 */
export function CountBars({
  title,
  rows,
  onSelect,
  empty = 'Sin datos en el período.',
  barClassName,
}: {
  title: string;
  rows: CountRow[];
  onSelect: (id: string, name: string) => void;
  empty?: string;
  barClassName?: (row: CountRow) => string | undefined;
}) {
  const max = Math.max(1, ...rows.map((row) => row.value));
  const total = rows.reduce((sum, row) => sum + row.value, 0);
  return (
    <Panel title={title}>
      {total === 0 ? (
        <p className="p-4 text-muted-foreground">{empty}</p>
      ) : (
        <ul className="px-3 py-2">
          {rows.map((row) => (
            <li key={row.id}>
              <button
                type="button"
                disabled={row.value === 0}
                onClick={() => {
                  onSelect(row.id, row.name);
                }}
                aria-label={`${row.name}: ${String(row.value)}. Ver detalle`}
                className="grid w-full grid-cols-[minmax(0,12rem)_minmax(0,1fr)_3rem] items-center gap-3 rounded-sm px-1 py-1.5 text-left hover:bg-muted disabled:cursor-default disabled:hover:bg-transparent"
              >
                <span className="truncate" title={row.name}>
                  {row.name}
                </span>
                <span className="relative h-4 bg-muted" aria-hidden="true">
                  <span
                    className={cn(
                      'absolute inset-y-0 left-0',
                      barClassName?.(row) ?? 'bg-foreground',
                    )}
                    style={{ width: `${String((row.value / max) * 100)}%` }}
                  />
                </span>
                <span className="text-right font-semibold tabular-nums">{row.value}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
