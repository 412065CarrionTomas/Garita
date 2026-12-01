import { Fragment, useState, type ReactNode } from 'react';
import { Search, SlidersHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

/**
 * Todos los filtros de una pantalla en una sola línea (desde 1440 px; más angosto, envuelve): a la
 * izquierda los filtros, a la derecha los contadores. Lo que no entra va en `MoreFilters`.
 */
export function FilterBar({
  label,
  children,
  counters,
  onClear,
  className,
}: {
  label: string;
  children: ReactNode;
  counters?: ReactNode;
  /** Solo si hay algún filtro puesto. */
  onClear?: () => void;
  className?: string;
}) {
  // Limpiar vuelve a montar los filtros: los borradores de fecha a medio escribir se descartan.
  const [clears, setClears] = useState(0);
  return (
    <div
      role="search"
      aria-label={label}
      className={cn('flex flex-wrap items-center gap-2 min-[90rem]:flex-nowrap', className)}
    >
      <Fragment key={clears}>{children}</Fragment>
      {onClear && (
        <Button
          type="button"
          variant="ghost"
          className="shrink-0"
          onClick={() => {
            setClears((n) => n + 1);
            onClear();
          }}
        >
          Limpiar filtros
        </Button>
      )}
      {counters && (
        <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2 xl:ml-auto min-[90rem]:flex-nowrap">
          {counters}
        </div>
      )}
    </div>
  );
}

export function SearchField({
  label,
  placeholder,
  value,
  onChange,
  className,
}: {
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  className?: string;
}) {
  return (
    <div className={cn('relative w-full sm:w-64 xl:min-w-40 xl:shrink', className)}>
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        type="search"
        aria-label={label}
        placeholder={placeholder}
        title={placeholder}
        maxLength={100}
        className="pl-9 text-ellipsis"
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
    </div>
  );
}

/** Desplegable con su rótulo adentro ("Predio: todos"): no necesita una etiqueta arriba. */
export function FilterSelect({
  label,
  all,
  value,
  onChange,
  options,
  disabled,
  className,
}: {
  label: string;
  /** Texto de "sin filtrar"; por defecto "<rótulo>: todos". */
  all?: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly (readonly [value: string, label: string])[];
  disabled?: boolean;
  className?: string;
}) {
  return (
    <NativeSelect
      aria-label={label}
      className={cn('w-full sm:w-52 xl:min-w-36 xl:shrink', className)}
      value={value}
      disabled={disabled}
      onChange={(event) => {
        onChange(event.target.value);
      }}
    >
      <NativeSelectOption value="">{all ?? `${label}: todos`}</NativeSelectOption>
      {options.map(([optionValue, optionLabel]) => (
        <NativeSelectOption key={optionValue} value={optionValue}>
          {optionLabel}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}

/** Filtros secundarios, con cuántos están puestos a la vista. */
export function MoreFilters({ count, children }: { count: number; children: ReactNode }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" className="h-10 shrink-0">
          <SlidersHorizontal aria-hidden="true" />
          {count > 0 ? `Más filtros (${String(count)})` : 'Más filtros'}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        aria-label="Más filtros"
        className="grid gap-3 [&_[data-slot=native-select-wrapper]]:w-full"
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}

/** Contador que también filtra: se marca al tocarlo y se suelta al volver a tocarlo. */
export function FilterCounter({
  count,
  label,
  pressed,
  tone,
  onToggle,
  className,
}: {
  count: number;
  label: string;
  pressed: boolean;
  tone?: 'warning' | 'danger';
  onToggle: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onToggle}
      className={cn(
        'flex h-10 items-center gap-1.5 rounded-md border-[1.5px] px-3 text-sm whitespace-nowrap transition-colors',
        pressed
          ? 'border-primary bg-primary text-primary-foreground'
          : count > 0 && tone === 'danger'
            ? 'border-danger bg-danger-soft text-danger'
            : count > 0 && tone === 'warning'
              ? 'border-warning bg-warning-soft text-warning'
              : 'border-input bg-card hover:bg-muted',
        className,
      )}
    >
      <span className="text-base font-semibold tabular-nums">{count}</span> {label}
    </button>
  );
}
