import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { apiGet } from '@/lib/api-client';
import { DataTable } from '@/components/data-table';
import { FilterBar, FilterSelect, SearchField } from '@/components/filter-bar';
import { PageHeader } from '@/components/page-header';
import { EmptyState } from '@/components/empty-state';
import { StatusBadge } from '@/components/status-badge';
import { WindowBar } from '@/components/window-bar';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { LiveMap } from '../mapa/live-map';
import type { LiveMapSite } from '../mapa/live-map';
import {
  isCompleteWindow,
  shiftListSchema,
  shortSyncLabel,
  syncLabel,
  time,
  windowBoxes,
} from './contracts';
import type { ShiftRow } from './contracts';
import { LiveLayout } from './live-layout';
import {
  compareByUrgency,
  isCritical,
  isLate,
  isOff,
  liveBadge,
  matchesFilter,
  type LiveFilter,
} from './live-shifts';
import { useSiteCoordinates } from './use-site-coordinates';

const FILTERS: { value: LiveFilter; label: string }[] = [
  { value: 'live', label: 'Vigentes' },
  { value: 'problems', label: 'Con problemas' },
  { value: 'upcoming', label: 'Próximos' },
  { value: 'finished', label: 'Terminados' },
];
const EMPTY: Record<LiveFilter, string> = {
  live: 'Ningún turno vigente ahora',
  problems: 'Ningún turno con problemas',
  upcoming: 'No quedan turnos por empezar hoy',
  finished: 'Todavía no terminó ningún turno',
};
const NO_GUARD = 'sin-vigilador';

const guardName = (row: ShiftRow) =>
  row.assignment?.guard
    ? `${row.assignment.guard.firstName} ${row.assignment.guard.lastName}`
    : 'Sin vigilador asignado';

// TODO(foja): la lista no trae puntos hechos/total ni la demora en minutos; hoy el sello del
// predio cuenta ventanas completas y "Tardía" sale de que haya ventanas atrasadas.
function windowCount(row: ShiftRow) {
  const entries = Object.entries(row.windows);
  const total = entries.reduce((sum, [, count]) => sum + count, 0);
  const done = entries.reduce(
    (sum, [status, count]) => sum + (isCompleteWindow(status) ? count : 0),
    0,
  );
  return { done, total };
}

/** Opciones sin repetir, por nombre. */
const unique = (entries: (readonly [string, string])[]) =>
  [...new Map(entries)].sort((a, b) => a[1].localeCompare(b[1], 'es'));

function RowsSkeleton() {
  return (
    <div role="status" aria-label="Cargando turnos" className="space-y-px">
      {Array.from({ length: 6 }, (_, i) => (
        <Skeleton key={i} className="h-16 rounded-none" />
      ))}
    </div>
  );
}

export function SupervisionPage() {
  const [filter, setFilter] = useState<LiveFilter>('live');
  const [siteId, setSiteId] = useState('');
  const [guardId, setGuardId] = useState('');
  const [search, setSearch] = useState('');
  // La hora decide qué está vigente: un turno empieza o termina aunque no llegue ningún evento.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const interval = setInterval(() => {
      setNow(Date.now());
    }, 30_000);
    return () => {
      clearInterval(interval);
    };
  }, []);
  // Por turno, no por predio: un predio puede tener varios turnos en la lista.
  const [hovered, setHovered] = useState<string | null>(null);
  const navigate = useNavigate();
  const coordinates = useSiteCoordinates();
  const {
    data: rows = [],
    isPending,
    isError,
    refetch,
  } = useQuery({
    queryKey: ['supervision', 'turnos'],
    queryFn: () => apiGet('/supervision/turnos', shiftListSchema),
  });
  // Los desplegables ofrecen lo que hay hoy en la lista.
  const siteOptions = unique(rows.map((row) => [row.site.id, row.site.name] as const));
  const guardOptions = unique(
    rows.flatMap((row) =>
      row.assignment?.guard && row.assignment.guardId
        ? [[row.assignment.guardId, guardName(row)] as const]
        : [],
    ),
  );
  // Una elección que ya no está en la lista no filtra ni se muestra, pero no se borra: vuelve si reaparece.
  const siteFilter = isPending || siteOptions.some(([id]) => id === siteId) ? siteId : '';
  const guardFilter =
    isPending || guardId === NO_GUARD || guardOptions.some(([id]) => id === guardId) ? guardId : '';
  const scoped = useMemo(() => {
    const term = search.trim().toLocaleLowerCase('es');
    return rows.filter(
      (row) =>
        (!siteFilter || row.site.id === siteFilter) &&
        (!guardFilter ||
          (guardFilter === NO_GUARD
            ? !row.assignment?.guard
            : row.assignment?.guardId === guardFilter)) &&
        (!term || `${row.site.name} ${guardName(row)}`.toLocaleLowerCase('es').includes(term)),
    );
  }, [rows, siteFilter, guardFilter, search]);
  const visible = useMemo(
    () =>
      scoped
        .filter((row) => matchesFilter(row, filter, now))
        .sort((a, b) => compareByUrgency(a, b, now)),
    [scoped, filter, now],
  );
  const filtered = Boolean(siteFilter || guardFilter || search.trim());
  const clear = () => {
    setSiteId('');
    setGuardId('');
    setSearch('');
  };

  // Un marcador por predio; si tiene varios turnos, gana el que está en curso.
  const { sites, shiftBySite } = useMemo(() => {
    const bySite = new Map<string, ShiftRow>();
    for (const row of visible) {
      const known = bySite.get(row.site.id);
      if (!known || (known.status !== 'in_progress' && row.status === 'in_progress'))
        bySite.set(row.site.id, row);
    }
    const list: LiveMapSite[] = [];
    for (const [siteId, row] of bySite) {
      const at = coordinates.get(siteId);
      if (!at) continue;
      const { done, total } = windowCount(row);
      list.push({
        id: siteId,
        name: row.site.name,
        ...at,
        label: total ? `${done}/${total}` : '–',
        description: `${done} de ${total} ventanas completas`,
        state:
          row.status !== 'in_progress'
            ? 'normal'
            : isOff(row)
              ? 'off'
              : isLate(row)
                ? 'late'
                : 'normal',
      });
    }
    return { sites: list, shiftBySite: bySite };
  }, [visible, coordinates]);

  const panel = (
    <>
      <div className="space-y-3 px-5 pt-4 pb-3">
        <PageHeader
          id="supervision-title"
          title="En vivo"
          description={
            isPending || isError
              ? undefined
              : `${String(visible.length)} de ${String(rows.length)} turnos de hoy · se actualiza solo`
          }
        />
        <FilterBar label="Filtrar turnos en vivo" className="[&>*]:min-w-0 xl:[&>*]:flex-1">
          <NativeSelect
            aria-label="Qué turnos ver"
            className="w-full sm:w-44"
            value={filter}
            onChange={(event) => {
              const next = FILTERS.find(({ value }) => value === event.target.value);
              if (next) setFilter(next.value);
            }}
          >
            {FILTERS.map(({ value, label }) => (
              <NativeSelectOption key={value} value={value}>
                {`${label} (${String(scoped.filter((row) => matchesFilter(row, value, now)).length)})`}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <SearchField
            label="Buscar predio o vigilador"
            placeholder="Buscar"
            value={search}
            onChange={setSearch}
          />
          <FilterSelect
            label="Predio"
            value={siteFilter}
            options={siteOptions}
            onChange={setSiteId}
          />
          <FilterSelect
            label="Vigilador"
            value={guardFilter}
            options={[...guardOptions, [NO_GUARD, 'Sin vigilador']]}
            onChange={setGuardId}
          />
        </FilterBar>
      </div>
      <div className="relative min-h-0 flex-1 overflow-y-auto border-t border-input">
        {isPending ? (
          <RowsSkeleton />
        ) : isError ? (
          <Alert variant="destructive" role="alert" className="m-5 w-auto">
            No pudimos cargar los turnos.{' '}
            <button
              type="button"
              className="font-semibold underline"
              onClick={() => void refetch()}
            >
              Reintentar
            </button>
          </Alert>
        ) : rows.length === 0 ? (
          <EmptyState
            className="m-5"
            title="Sin turnos en curso"
            description="Cuando empiece un turno, lo vas a ver acá con su ronda y sus ventanas."
          />
        ) : visible.length === 0 ? (
          <EmptyState
            className="m-5"
            title={filtered ? 'Ningún turno coincide con los filtros' : EMPTY[filter]}
            description={filtered ? undefined : 'Elegí otro estado para ver el resto del día.'}
            action={
              filtered ? (
                <Button variant="outline" onClick={clear}>
                  Quitar los filtros
                </Button>
              ) : undefined
            }
          />
        ) : (
          <DataTable<ShiftRow>
            label="Turnos en vivo"
            rows={visible}
            getRowId={(row) => row.id}
            rowClassName={(row) => (isCritical(row, now) ? 'relative bg-warning-soft' : 'relative')}
            rowProps={(row) => ({
              'data-state': hovered === row.id ? 'selected' : undefined,
              onMouseEnter: () => {
                setHovered(row.id);
              },
              onMouseLeave: () => {
                setHovered(null);
              },
            })}
            columns={[
              {
                id: 'site',
                header: 'Predio y vigilador',
                value: (row) => row.site.name,
                cell: (row) => (
                  <>
                    <Link
                      to={`/supervision/turnos/${row.id}`}
                      className="block truncate font-semibold after:absolute after:inset-0"
                    >
                      {row.site.name}
                    </Link>
                    <span className="block truncate text-muted-foreground">{guardName(row)}</span>
                  </>
                ),
              },
              {
                id: 'time',
                header: 'Turno',
                width: 136,
                value: (row) => row.startsAt,
                className: 'tabular-nums',
                cell: (row) => `${time(row.startsAt)}–${time(row.endsAt)}`,
              },
              {
                id: 'windows',
                header: 'Ventanas',
                width: 152,
                cell: (row) => {
                  const { done, total } = windowCount(row);
                  if (total === 0)
                    return (
                      <span aria-label="Sin ventanas" className="text-muted-foreground">
                        —
                      </span>
                    );
                  return (
                    <>
                      <span className="block tabular-nums">
                        {done} de {total}
                      </span>
                      {/* Se reparten el ancho: con doce ventanas siguen entrando. */}
                      <WindowBar
                        windows={windowBoxes(row.windows)}
                        className="mt-1 gap-0.5 [&>span]:h-3 [&>span]:w-auto [&>span]:max-w-4 [&>span]:min-w-1 [&>span]:flex-1"
                      />
                    </>
                  );
                },
              },
              {
                id: 'status',
                header: 'Estado',
                width: 176,
                cell: (row) => {
                  const badge = liveBadge(row, now);
                  // Si el sello no dice "Sin contacto" (lo tapa "Tardía"), el texto completo lo dice.
                  const sync =
                    row.syncStatus?.status === 'sin_contacto' && badge.label !== 'Sin contacto'
                      ? syncLabel(row.syncStatus)
                      : shortSyncLabel(row.syncStatus);
                  return (
                    <>
                      <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
                      {sync && sync !== badge.label && (
                        <span
                          className="block truncate text-muted-foreground"
                          title={syncLabel(row.syncStatus) ?? undefined}
                        >
                          {sync}
                        </span>
                      )}
                    </>
                  );
                },
              },
            ]}
          />
        )}
      </div>
    </>
  );

  return (
    <LiveLayout
      labelledBy="supervision-title"
      panel={panel}
      map={
        <LiveMap
          sites={sites}
          hoveredSiteId={visible.find((row) => row.id === hovered)?.site.id ?? null}
          onHoverSite={(siteId) => {
            setHovered(siteId ? (shiftBySite.get(siteId)?.id ?? null) : null);
          }}
          onSelectSite={(siteId) => {
            const shift = shiftBySite.get(siteId);
            if (shift) void navigate(`/supervision/turnos/${shift.id}`);
          }}
        />
      }
    />
  );
}
