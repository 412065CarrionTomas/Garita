import type { z } from 'zod';
import type { panicReportResponseSchema } from '@garita/shared';
import { Panel } from '@/components/panel';
import { cn } from '@/lib/utils';

type PanicReport = z.infer<typeof panicReportResponseSchema>;

const TONES: Record<string, string | undefined> = {
  false_alarm: 'text-warning',
  unresolved: 'text-danger',
};

/** Cómo terminaron las alertas y por dónde llegaron: pocas cifras, en una franja que abre el detalle. */
export function PanicStrip({
  report,
  onSelect,
}: {
  report: PanicReport;
  onSelect: (title: string, filters: Record<string, string>) => void;
}) {
  const share = (value: number) =>
    report.total === 0
      ? ''
      : `${((value / report.total) * 100).toLocaleString('es-AR', { maximumFractionDigits: 0 })} %`;
  const tiles = [
    ...report.byOutcome.map((row) => ({
      ...row,
      label: row.name,
      title: row.name,
      filters: { resultado: row.id },
    })),
    ...report.byChannel.map((row) => ({
      ...row,
      label: `Por ${row.name === 'SMS' ? 'SMS' : row.name.toLowerCase()}`,
      title: `Canal ${row.name}`,
      filters: { canal: row.id },
    })),
  ];
  return (
    <Panel title={`Alertas de pánico (${String(report.total)})`}>
      {report.total === 0 ? (
        <p className="p-4 text-muted-foreground">Sin alertas en el período.</p>
      ) : (
        <ul className="grid gap-px bg-border sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-6">
          {tiles.map((tile) => (
            <li key={`${tile.title}-${tile.id}`} className="bg-card">
              <button
                type="button"
                disabled={tile.value === 0}
                aria-label={`${tile.label}: ${String(tile.value)}. Ver detalle`}
                onClick={() => {
                  onSelect(tile.title, tile.filters);
                }}
                className="flex h-full w-full flex-col gap-1 px-4 py-3 text-left hover:bg-muted disabled:cursor-default disabled:hover:bg-transparent"
              >
                <span className="t-label text-muted-foreground">{tile.label}</span>
                <span className="flex items-baseline gap-2">
                  <span
                    className={cn(
                      't-numeral text-3xl leading-none',
                      tile.value === 0 ? 'text-muted-foreground' : TONES[tile.id],
                    )}
                  >
                    {tile.value}
                  </span>
                  <span className="text-sm text-muted-foreground tabular-nums">
                    {share(tile.value)}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
