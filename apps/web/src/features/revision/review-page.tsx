/* eslint react-refresh/only-export-components: off */
import { useEffect, type CSSProperties } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { apiGet } from '@/lib/api-client';
import { DEFAULT_PAGE_SIZE, lastPage } from '@/lib/page-items';
import { useFillHeight } from '@/lib/use-fill-height';
import { useFloatingNotice } from '@/lib/use-floating-notice';
import { useSearchDraft } from '@/lib/use-search-draft';
import { cn } from '@/lib/utils';
import { DateRangeFilter } from '@/components/date-range-filter';
import { EmptyState } from '@/components/empty-state';
import { FilterBar, FilterSelect, SearchField } from '@/components/filter-bar';
import { FloatingNotice } from '@/components/floating-notice';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { SegmentedFilter } from '@/components/segmented-filter';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { isCalendarDate, todayIn } from '../turnos/shift-utils';
import { FlagChip, ReviewDetail } from './review-detail';
import {
  SEVERITY_LABELS,
  SEVERITY_ORDER,
  countSchema,
  flagSeverity,
  sitesSchema,
  dayTime,
  elapsed,
  flagLabel,
  queueSchema,
  type QueueItem,
} from './review-contracts';

type Estado = 'pendientes' | 'resueltas';
const SEVERITIES = ['grave', 'media', 'leve'] as const;
const DEFAULT_TIMEZONE = 'America/Argentina/Buenos_Aires';
const MAX_QUERY_TEXT = 100;

function useReviewQueue(filters: Record<string, string> & { estado: Estado }) {
  const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value));
  return useQuery({
    queryKey: ['revision', 'queue', query.toString()],
    queryFn: () => apiGet(`/ventanas-ronda/en-revision?${query.toString()}`, queueSchema),
    // Otro filtro de la misma lista no la vacía; pendientes y resueltas nunca se mezclan. Una página
    // vacía fuera de rango no sirve: al volver a la última, un "no hay" falso parpadearía.
    placeholderData: (previous, previousQuery) => {
      const shown = new URLSearchParams(previousQuery?.queryKey[2]);
      const usable = Boolean(previous?.items.length) || shown.get('pagina') === '1';
      return shown.get('estado') === filters.estado && usable ? previous : undefined;
    },
    refetchInterval: 30_000,
  });
}

/** Contador de la barra: pide solo la cifra, no arma la bandeja en cada sondeo. */
export function useReviewCount(enabled: boolean) {
  return useQuery({
    queryKey: ['revision', 'count'],
    queryFn: () => apiGet('/ventanas-ronda/en-revision/cantidad', countSchema),
    enabled,
    refetchInterval: 30_000,
  });
}

/**
 * Una ventana de la bandeja en tres renglones: qué ronda y cuánto espera, dónde y quién, y qué
 * marcas tiene (por nombre, que es lo que hace falta para decidir).
 */
function QueueRow({
  item,
  timezone,
  selected,
  onSelect,
}: {
  item: QueueItem;
  timezone: string;
  selected: boolean;
  onSelect: () => void;
}) {
  const types = [...item.flags.types].sort(
    (a, b) => SEVERITY_ORDER[flagSeverity(a)] - SEVERITY_ORDER[flagSeverity(b)],
  );
  // La gravedad de la ventana (la misma que usa el filtro), no la de un tipo de marca.
  const worst = item.severityLevel;
  return (
    <li>
      <button
        type="button"
        aria-current={selected ? 'true' : undefined}
        onClick={onSelect}
        className={cn(
          'block w-full space-y-1.5 border-b border-l-4 border-b-border px-4 py-3 text-left hover:bg-muted',
          worst === 'grave'
            ? 'border-l-danger'
            : worst === 'media'
              ? 'border-l-warning'
              : 'border-l-transparent',
          selected && 'bg-muted ring-2 ring-primary ring-inset',
        )}
      >
        <span className="flex items-baseline justify-between gap-3">
          <span className="truncate text-lg font-semibold">
            {item.round.name} · Ventana {item.windowIndex + 1}
          </span>
          {item.resolution ? (
            <span className="shrink-0 text-sm text-muted-foreground tabular-nums">
              {dayTime(item.resolution.decidedAt, timezone)}
            </span>
          ) : (
            item.inReviewSince && (
              <span
                className={cn(
                  'shrink-0 rounded-sm px-1.5 text-sm font-semibold tabular-nums',
                  item.overdue ? 'bg-warning-soft text-warning' : 'bg-muted text-muted-foreground',
                )}
              >
                hace {elapsed(item.inReviewSince)}
                {item.overdue && <span className="sr-only"> (más de 24 h)</span>}
              </span>
            )
          )}
        </span>
        <span className="block truncate text-muted-foreground">
          <span className="font-semibold text-foreground">{item.guardName ?? 'Sin vigilador'}</span>
          {' · '}
          <span className="tabular-nums">{dayTime(item.startsAt, timezone)}</span> ·{' '}
          {item.shift.site.name}
        </span>
        <span className="flex flex-wrap gap-1.5 text-sm">
          {item.resolution ? (
            <span>
              <span className="font-semibold">
                {item.resolution.kind === 'validate' ? 'Validada' : 'Recalculada'}
              </span>{' '}
              por {item.resolution.decidedBy}
            </span>
          ) : types.length ? (
            types.map((type) => (
              <FlagChip key={type} severity={flagSeverity(type)}>
                {flagLabel(type).label}
              </FlagChip>
            ))
          ) : (
            <span className="text-muted-foreground">Sin marcas vigentes</span>
          )}
        </span>
      </button>
    </li>
  );
}

/**
 * Bandeja de revisión de rondas: a la izquierda las ventanas con marcas graves, a la derecha la
 * elegida con la evidencia y la decisión. `/revision/:id` abre una ventana puntual (avisos).
 */
export function ReviewPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const estado: Estado = params.get('estado') === 'resueltas' ? 'resueltas' : 'pendientes';
  // La API rechaza con 400 un texto de más de 100 caracteres (también en la URL editada a mano).
  const search = (params.get('q') ?? '').slice(0, MAX_QUERY_TEXT);
  const site = (params.get('predio') ?? '').slice(0, MAX_QUERY_TEXT);
  const severity = SEVERITIES.find((value) => value === params.get('gravedad')) ?? '';
  // Una fecha mal escrita en la URL se ignora, igual que un rango invertido.
  const date = (key: string) => {
    const value = params.get(key) ?? '';
    return isCalendarDate(value) ? value : '';
  };
  const inverted = Boolean(date('desde') && date('hasta') && date('desde') > date('hasta'));
  const desde = inverted ? '' : date('desde');
  const hasta = inverted ? '' : date('hasta');
  const asked = Number(params.get('pagina'));
  const page = Number.isInteger(asked) && asked >= 1 && asked <= 100_000 ? asked : 1;
  const { notice, notify, close } = useFloatingNotice();
  const [measure, height] = useFillHeight<HTMLDivElement>(16, 520);
  const queue = useReviewQueue({
    estado,
    q: search.trim(),
    predio: site,
    gravedad: severity,
    desde,
    hasta,
    pagina: String(page),
    porPagina: String(DEFAULT_PAGE_SIZE),
  });
  const siteOptions = useQuery({
    // Todos, no solo activos: puede haber ventanas resueltas de un predio dado de baja.
    queryKey: ['predios', 'todos'],
    queryFn: () => apiGet('/predios', sitesSchema),
  });
  const hasFilters = Boolean(search || site || severity || desde || hasta);
  /** Cambia la búsqueda y suelta la ventana elegida: puede no estar en la lista nueva. */
  const apply = (next: URLSearchParams) => {
    if (id) void navigate({ pathname: '/revision', search: next.toString() }, { replace: true });
    else setParams(next, { replace: true });
  };
  const update = (changes: Record<string, string>) => {
    const next = new URLSearchParams(params);
    if (!('pagina' in changes)) next.delete('pagina');
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    apply(next);
  };
  const [searchInput, setSearchInput] = useSearchDraft(search, (q) => {
    update({ q });
  });
  const clearFilters = () => {
    setSearchInput('');
    apply(new URLSearchParams(estado === 'resueltas' ? { estado } : {}));
  };
  const select = (next: string | undefined) => {
    void navigate(
      { pathname: next ? `/revision/${next}` : '/revision', search: params.toString() },
      { replace: true },
    );
  };

  const data = queue.data;
  const items = data?.items ?? [];
  // Se resolvió lo último de la página: volver a la última que tenga ventanas.
  const last = lastPage(data?.total ?? 0, DEFAULT_PAGE_SIZE);
  const outOfRange = Boolean(data) && !queue.isPlaceholderData && page > last;
  useEffect(() => {
    if (!outOfRange) return;
    // Solo la página: no navega, así la ventana abierta (:id) y una decisión en curso se conservan.
    const next = new URLSearchParams(params);
    if (last > 1) next.set('pagina', String(last));
    else next.delete('pagina');
    setParams(next, { replace: true });
  }, [outOfRange, last, params, setParams]);
  // Sin ventana en la URL se abre la primera; una de la URL (un aviso) se respeta aunque no esté
  // en la lista. Mientras se pide otro filtro, la bandeja vieja no elige nada.
  const selectedId = id ?? (queue.isPlaceholderData ? undefined : items[0]?.id);

  return (
    <section className="space-y-4" aria-labelledby="review-title">
      <PageHeader
        id="review-title"
        title="Rondas en revisión"
        description="Rondas con marcas graves: decidí con la evidencia si cuentan para el cumplimiento."
        actions={
          data && (
            <p className="text-base text-muted-foreground">
              <span
                className={cn(
                  'font-semibold',
                  data.overdue > 0 ? 'text-warning' : 'text-foreground',
                )}
              >
                {data.overdue}
              </span>{' '}
              con más de 24 h ·{' '}
              <span className="font-semibold text-foreground">{data.resolvedLastDay}</span>{' '}
              resueltas en 24 h
            </p>
          )
        }
      />
      <FilterBar label="Filtrar ventanas" onClear={hasFilters ? clearFilters : undefined}>
        <SegmentedFilter<Estado>
          ariaLabel="Estado"
          value={estado}
          className="shrink-0 [&>button]:h-10"
          onChange={(value) => {
            // Cambiar de lista suelta la ventana elegida y los filtros.
            setSearchInput('');
            apply(new URLSearchParams(value === 'resueltas' ? { estado: value } : {}));
          }}
          options={[
            { value: 'pendientes', label: `Pendientes${data ? ` (${String(data.count)})` : ''}` },
            { value: 'resueltas', label: 'Resueltas' },
          ]}
        />
        <SearchField
          label="Buscar ventanas"
          placeholder="Ronda, predio o vigilador"
          value={searchInput}
          onChange={setSearchInput}
        />
        <FilterSelect
          label="Predio"
          value={site}
          options={(siteOptions.data ?? []).map((option) => [option.id, option.name])}
          onChange={(predio) => {
            update({ predio });
          }}
        />
        <FilterSelect
          label="Gravedad"
          all="Gravedad: todas"
          value={severity}
          className="sm:w-44"
          options={SEVERITIES.map((value) => [value, SEVERITY_LABELS[value]])}
          onChange={(gravedad) => {
            update({ gravedad });
          }}
        />
        {/* Fechas de la ronda; en Resueltas, sin fechas se ven los últimos 30 días. */}
        <DateRangeFilter
          desde={desde}
          hasta={hasta}
          max={todayIn(data?.timezone ?? DEFAULT_TIMEZONE)}
          fromLabel="Rondas desde"
          toLabel="Rondas hasta"
          onChange={(range) => {
            update({ ...range });
          }}
        />
      </FilterBar>
      {notice && (
        <FloatingNotice key={notice.id} text={notice.text} tone={notice.tone} onClose={close} />
      )}
      {queue.isPending && (
        <div role="status" className="space-y-2">
          <span className="sr-only">Cargando ventanas…</span>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-10 w-full" />
          ))}
        </div>
      )}
      {queue.isError && (
        <Alert variant="destructive">
          No pudimos cargar las ventanas.{' '}
          <Button variant="outline" size="sm" onClick={() => void queue.refetch()}>
            Reintentar
          </Button>
        </Alert>
      )}
      {data && !selectedId && !outOfRange && items.length === 0 && (
        <EmptyState
          action={
            hasFilters ? (
              <Button variant="outline" onClick={clearFilters}>
                Quitar los filtros
              </Button>
            ) : undefined
          }
          title={
            hasFilters
              ? 'Ninguna ventana coincide con los filtros'
              : estado === 'pendientes'
                ? 'No hay rondas en revisión'
                : 'No se resolvió ninguna ventana en los últimos 30 días'
          }
          description={
            !hasFilters && estado === 'pendientes'
              ? 'Cuando una ronda tenga marcas graves aparece acá para decidir si cuenta.'
              : undefined
          }
        />
      )}
      {data && (Boolean(selectedId) || (queue.isPlaceholderData && items.length > 0)) && (
        <div
          ref={measure}
          aria-busy={queue.isPlaceholderData}
          style={{ '--fill': `${String(height ?? 520)}px` } as CSSProperties}
          // Alto fijo solo en dos columnas; en pantallas angostas fluye y scrollea la página.
          className="grid min-h-0 border-[1.5px] border-input lg:h-(--fill) lg:grid-cols-[minmax(0,2fr)_minmax(0,5fr)]"
        >
          <div className="flex min-h-0 flex-col border-b-[1.5px] border-input bg-card lg:border-r-[1.5px] lg:border-b-0">
            {items.length === 0 ? (
              <p className="p-4 text-base text-muted-foreground">
                {estado === 'pendientes'
                  ? 'No quedan otras rondas en revisión.'
                  : 'No hay otras ventanas resueltas.'}
              </p>
            ) : (
              <>
                <ul
                  aria-label={
                    estado === 'pendientes' ? 'Ventanas en revisión' : 'Ventanas resueltas'
                  }
                  className="relative min-h-0 flex-1 overflow-y-auto"
                >
                  {items.map((item) => (
                    <QueueRow
                      key={item.id}
                      item={item}
                      timezone={data.timezone}
                      selected={item.id === selectedId}
                      onSelect={() => {
                        select(item.id);
                      }}
                    />
                  ))}
                </ul>
                {data.total > DEFAULT_PAGE_SIZE && (
                  <Pagination
                    className="border-t-[1.5px] border-input px-4 py-2"
                    page={page}
                    pageSize={DEFAULT_PAGE_SIZE}
                    total={data.total}
                    shown={items.length}
                    label="ventanas"
                    onPage={(next) => {
                      update({ pagina: next > 1 ? String(next) : '' });
                    }}
                  />
                )}
              </>
            )}
          </div>
          <div className="flex min-h-0 flex-col">
            {selectedId ? (
              <ReviewDetail
                key={selectedId}
                id={selectedId}
                onNotice={(text) => {
                  notify(text);
                }}
                onDeciding={() => {
                  // Sin :id, la ventana elegida depende de la bandeja, que se refresca sola.
                  if (!id) select(selectedId);
                }}
                onClosed={(text) => {
                  notify(text);
                  // Pasa a la que seguía en la lista (o a la anterior si era la última).
                  const index = items.findIndex((item) => item.id === selectedId);
                  const rest = items.filter((item) => item.id !== selectedId);
                  select(rest[Math.min(Math.max(index, 0), rest.length - 1)]?.id);
                }}
              />
            ) : (
              <div aria-hidden="true" className="space-y-3 p-5">
                <Skeleton className="h-8 w-2/3" />
                <Skeleton className="h-24 w-full" />
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
