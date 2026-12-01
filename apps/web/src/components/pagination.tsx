import { useId } from 'react';
import { cn } from '@/lib/utils';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { lastPage, PAGE_SIZES, pageItems, parsePageSize, type PageSize } from '@/lib/page-items';

/** Pie de una lista paginada: cuántos se ven, las páginas (centradas) y cuántos por página. */
export function Pagination({
  page,
  pageSize,
  total,
  shown,
  label,
  onPage,
  onPageSize,
  className,
}: {
  page: number;
  pageSize: PageSize;
  total: number;
  /** Cuántos trae la página actual. */
  shown: number;
  /** Qué se pagina, para lectores de pantalla (ej. "alertas"). */
  label: string;
  onPage: (page: number) => void;
  /** Sin él el tamaño es fijo: para columnas angostas, donde el selector no entra. */
  onPageSize?: (size: PageSize) => void;
  className?: string;
}) {
  const id = useId();
  const pages = lastPage(total, pageSize);
  const current = Math.min(Math.max(1, page), pages);
  const first = (current - 1) * pageSize + 1;
  // Acotado al total: mientras carga otra página se siguen viendo las filas de la anterior.
  const last = Math.min(first + shown - 1, total);
  return (
    <div
      className={cn(
        onPageSize
          ? 'grid items-center gap-3 text-sm sm:grid-cols-[1fr_auto_1fr]'
          : 'flex flex-wrap items-center justify-between gap-2 text-sm',
        className,
      )}
    >
      <p className="text-muted-foreground tabular-nums">
        {shown === 0
          ? `0 de ${String(total)}`
          : `${first === last ? String(first) : `${String(first)}–${String(last)}`} de ${String(total)}`}
      </p>
      <nav aria-label={`Páginas de ${label}`} className="justify-self-center">
        <ul className="flex items-center gap-1">
          {pageItems(current, pages).map((item, index) =>
            item === 'gap' ? (
              <li
                key={`gap-${String(index)}`}
                aria-hidden="true"
                className="px-1 text-muted-foreground"
              >
                …
              </li>
            ) : (
              <li key={item}>
                <button
                  type="button"
                  aria-label={`Página ${String(item)}`}
                  aria-current={item === current ? 'page' : undefined}
                  onClick={() => {
                    if (item !== current) onPage(item);
                  }}
                  className={cn(
                    't-numeral h-9 min-w-9 rounded-md border-[1.5px] px-2 text-base transition-colors',
                    item === current
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-transparent text-foreground hover:border-input hover:bg-muted',
                  )}
                >
                  {item}
                </button>
              </li>
            ),
          )}
        </ul>
      </nav>
      {onPageSize && (
        <div className="flex items-center gap-2 sm:justify-self-end">
          <Label htmlFor={id}>Por página</Label>
          <NativeSelect
            id={id}
            size="sm"
            value={pageSize}
            onChange={(event) => {
              onPageSize(parsePageSize(event.target.value));
            }}
          >
            {PAGE_SIZES.map((size) => (
              <NativeSelectOption key={size} value={size}>
                {size}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      )}
    </div>
  );
}
