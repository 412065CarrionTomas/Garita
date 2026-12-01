import { useId, useState } from 'react';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { isCalendarDate } from '@/lib/format-date';
import { cn } from '@/lib/utils';

export interface DateRange {
  desde: string;
  hasta: string;
}

/** Un año a medio escribir ("0002") es una fecha válida para el navegador, pero no para filtrar. */
const isUsable = (value: string) =>
  isCalendarDate(value) && value >= '2000-01-01' && value <= '2100-12-31';
/** Un año completo fuera de rango (no uno a medio escribir, como "0002"). */
const isWrongYear = (value: string) =>
  (value >= '1000' && isCalendarDate(value)) || /^\d{5,}-\d{2}-\d{2}$/.test(value);
/** Para los límites del otro campo: un borrador a medio escribir no se propaga. */
const usableOr = (value: string) => (isUsable(value) ? value : '');

/**
 * Par de fechas (las dos incluidas) de una barra de filtros. Lo que se escribe queda acá hasta que
 * forma un rango válido: a medio escribir no consulta, y un rango que no sirve se avisa al lado sin
 * tocar lo que hay en pantalla.
 */
export function DateRangeFilter({
  desde,
  hasta,
  onChange,
  max,
  required = false,
  validate,
  fromLabel = 'Desde',
  toLabel = 'Hasta',
  className,
}: DateRange & {
  onChange: (range: DateRange) => void;
  /** Última fecha que tiene sentido (hoy, en un historial). */
  max?: string;
  /** Con las dos fechas obligatorias no se puede quitar ninguna. */
  required?: boolean;
  /** Regla propia de la pantalla (p. ej. 12 meses como mucho): devuelve el problema. */
  validate?: (range: DateRange) => string | undefined;
  fromLabel?: string;
  toLabel?: string;
  className?: string;
}) {
  const errorId = useId();
  const [draft, setDraft] = useState<DateRange>({ desde, hasta });
  const [error, setError] = useState('');
  // Cambió por fuera (atrás/adelante, limpiar filtros, un atajo): se toma lo aplicado.
  const [applied, setApplied] = useState<DateRange>({ desde, hasta });
  if (applied.desde !== desde || applied.hasta !== hasta) {
    setApplied({ desde, hasta });
    setDraft({ desde, hasta });
    setError('');
  }
  const change = (next: DateRange, incomplete: boolean) => {
    setDraft(next);
    if (incomplete) {
      setError('');
      return;
    }
    if (required && (!next.desde || !next.hasta)) {
      setError('Completá las dos fechas.');
      return;
    }
    const dates = [next.desde, next.hasta].filter(Boolean);
    const unusable = dates.filter((date) => !isUsable(date));
    if (unusable.length > 0) {
      setError(unusable.some(isWrongYear) ? 'Revisá el año.' : '');
      return;
    }
    const problem =
      next.desde && next.hasta && next.desde > next.hasta
        ? '“Desde” va antes que “hasta”.'
        : max && dates.some((date) => date > max)
          ? 'No puede ser una fecha futura.'
          : validate?.(next);
    setError(problem ?? '');
    if (!problem) onChange(next);
  };
  const input = (key: keyof DateRange, label: string) => (
    <Input
      type="date"
      aria-label={label}
      title={label}
      aria-invalid={error ? true : undefined}
      aria-describedby={error ? errorId : undefined}
      className="w-auto"
      min={key === 'hasta' ? usableOr(draft.desde) || undefined : undefined}
      max={key === 'desde' ? [usableOr(draft.hasta), max].filter(Boolean).sort()[0] : max}
      value={draft[key]}
      onChange={(event) => {
        // A medio borrar el valor es "" pero el campo no está vacío: no es "sin fecha".
        change({ ...draft, [key]: event.target.value }, event.target.validity.badInput);
      }}
    />
  );
  return (
    <div className={cn('flex shrink-0 flex-wrap items-center gap-1.5', className)}>
      {input('desde', fromLabel)}
      <span aria-hidden="true" className="text-muted-foreground">
        –
      </span>
      {input('hasta', toLabel)}
      {!required && (draft.desde || draft.hasta) && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Quitar fechas"
          title="Quitar fechas"
          onClick={() => {
            change({ desde: '', hasta: '' }, false);
          }}
        >
          <X aria-hidden="true" />
        </Button>
      )}
      {error && (
        <p id={errorId} role="alert" className="text-sm font-semibold text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
