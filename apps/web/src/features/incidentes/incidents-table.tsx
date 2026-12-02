import {
  INCIDENT_CLASSIFICATION_LABELS,
  INCIDENT_FOLLOW_UP_LABELS,
  INCIDENT_FOLLOW_UP_STATUSES,
  INCIDENT_SEVERITIES,
  INCIDENT_SEVERITY_LABELS,
  INCIDENT_TYPE_LABELS,
  INCIDENT_TYPES,
  incidentListResponseSchema,
  incidentSortSchema,
  type IncidentListItem,
} from '@garita/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Camera } from 'lucide-react';
import { useEffect } from 'react';
import { Link, useSearchParams } from 'react-router';
import { z } from 'zod';
import { DataTable, type DataSort } from '@/components/data-table';
import {
  FilterBar,
  FilterCounter,
  FilterSelect,
  MoreFilters,
  SearchField,
} from '@/components/filter-bar';
import { DateRangeFilter } from '@/components/date-range-filter';
import { EmptyState } from '@/components/empty-state';
import { Pagination } from '@/components/pagination';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { apiGet } from '@/lib/api-client';
import { useSearchDraft } from '@/lib/use-search-draft';
import { lastPage, parsePageSize } from '@/lib/page-items';
import { isCalendarDate, todayIn } from '../turnos/shift-utils';
import {
  ClassificationBadge,
  FollowUpBadge,
  RowsSkeleton,
  SeverityBadge,
  fullDateTime,
  shortDateTime,
} from './incident-ui';

const FILTER_KEYS = [
  'q',
  'predio',
  'desde',
  'hasta',
  'tipo',
  'gravedad',
  'clasificacion',
  'seguimiento',
] as const;
type FilterKey = (typeof FILTER_KEYS)[number];
// Tipo y vigilador no se ordenan: el tipo quedaría en el orden del enum (en inglés).
const SORT_IDS: Record<string, string> = {
  occurred: 'fecha',
  site: 'predio',
  severity: 'gravedad',
};
// Lo que la API acepta en cada filtro de lista: otro valor en la URL se ignora, no responde 400.
const FILTER_VALUES: Partial<Record<FilterKey, readonly string[]>> = {
  tipo: INCIDENT_TYPES,
  gravedad: INCIDENT_SEVERITIES,
  clasificacion: Object.keys(INCIDENT_CLASSIFICATION_LABELS),
  seguimiento: INCIDENT_FOLLOW_UP_STATUSES,
};

/** Archivo de incidentes: una barra de filtros, la tabla y la paginación. Todo vive en la URL. */
export function IncidentsTable() {
  const [params, setParams] = useSearchParams();
  const value = (key: FilterKey) => params.get(key) ?? '';
  const asked = Number(params.get('pagina'));
  const page = Number.isInteger(asked) && asked >= 1 && asked <= 100_000 ? asked : 1;
  const pageSize = parsePageSize(params.get('porPagina'));
  const rawOrden = params.get('orden') ?? '';
  const orden = incidentSortSchema.safeParse(rawOrden).success ? rawOrden : 'fecha:desc';
  const update = (changes: Record<string, string | number | null>, resetPage = true) => {
    setParams(
      (old) => {
        const next = new URLSearchParams(old);
        for (const [key, raw] of Object.entries(changes)) {
          const v = raw === null ? '' : String(raw);
          if (v) next.set(key, v);
          else next.delete(key);
        }
        if (resetPage) next.delete('pagina');
        return next;
      },
      { replace: true },
    );
  };
  // Una fecha mal escrita o un rango invertido en la URL no filtran, igual que en Revisión.
  const dateValue = (key: 'desde' | 'hasta') => (isCalendarDate(value(key)) ? value(key) : '');
  const invertedDates = Boolean(
    dateValue('desde') && dateValue('hasta') && dateValue('desde') > dateValue('hasta'),
  );
  // Lo que se aplica: un valor inválido en la URL no filtra ni cuenta como filtro.
  const active = (key: FilterKey) => {
    if (key === 'desde' || key === 'hasta') return invertedDates ? '' : dateValue(key);
    if (key === 'q') return value('q').trim().slice(0, 100);
    const allowed = FILTER_VALUES[key];
    return !allowed || allowed.includes(value(key)) ? value(key) : '';
  };
  const [searchInput, setSearchInput] = useSearchDraft(active('q'), (q) => {
    update({ q });
  });

  const query = new URLSearchParams({
    pagina: String(page),
    porPagina: String(pageSize),
    orden,
  });
  for (const key of FILTER_KEYS) if (active(key)) query.set(key, active(key));
  const list = useQuery({
    queryKey: ['incidents', 'list', query.toString()],
    queryFn: () => apiGet(`/incidentes?${query}`, incidentListResponseSchema),
    placeholderData: keepPreviousData,
  });
  const sites = useQuery({
    queryKey: ['sites'],
    queryFn: () => apiGet('/predios', z.array(z.looseObject({ id: z.string(), name: z.string() }))),
  });
  // Se quitó lo último de la página o la URL pide una que no existe: volver a la última que tenga.
  const last = lastPage(list.data?.total ?? 0, pageSize);
  const outOfRange = Boolean(list.data) && !list.isPlaceholderData && page > last;
  useEffect(() => {
    if (outOfRange) update({ pagina: last > 1 ? last : null }, false);
    // `update` cambia en cada render; alcanza con reaccionar al rango.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outOfRange, last]);
  const [sortField, sortDir] = orden.split(':');
  const sortId = Object.entries(SORT_IDS).find(([, field]) => field === sortField)?.[0];
  const sort: DataSort = sortId ? { id: sortId, dir: sortDir === 'asc' ? 'asc' : 'desc' } : null;
  const hasFilters = FILTER_KEYS.some((key) => active(key));
  const counts = list.data?.counts;
  const timezone = list.data?.timezone ?? 'America/Argentina/Buenos_Aires';

  const counter = (
    label: string,
    count: number,
    key: FilterKey,
    target: string,
    tone: 'danger' | 'warning',
  ) => (
    <FilterCounter
      count={count}
      label={label}
      tone={tone}
      pressed={active(key) === target}
      onToggle={() => {
        update({ [key]: active(key) === target ? null : target });
      }}
    />
  );
  const more = (['gravedad', 'clasificacion', 'seguimiento'] as const).filter((key) => active(key));

  return (
    <div className="space-y-4">
      <FilterBar
        label="Filtrar incidentes"
        onClear={
          hasFilters
            ? () => {
                setSearchInput('');
                update(Object.fromEntries(FILTER_KEYS.map((key) => [key, null])));
              }
            : undefined
        }
        counters={
          counts && (
            <>
              {counter('gravedad alta', counts.high, 'gravedad', 'high', 'danger')}
              {counter('con seguimiento', counts.followUpOpen, 'seguimiento', 'open', 'warning')}
            </>
          )
        }
      >
        <SearchField
          label="Buscar incidentes"
          placeholder="Descripción o vigilador"
          value={searchInput}
          onChange={setSearchInput}
          className="sm:w-52"
        />
        <FilterSelect
          label="Predio"
          value={value('predio')}
          options={(sites.data ?? []).map((site) => [site.id, site.name])}
          onChange={(predio) => {
            update({ predio });
          }}
          className="sm:w-44"
        />
        <FilterSelect
          label="Tipo"
          value={active('tipo')}
          options={INCIDENT_TYPES.map((type) => [type, INCIDENT_TYPE_LABELS[type]])}
          onChange={(tipo) => {
            update({ tipo });
          }}
          className="sm:w-40"
        />
        <DateRangeFilter
          desde={active('desde')}
          hasta={active('hasta')}
          max={todayIn(timezone)}
          onChange={(range) => {
            update({ ...range });
          }}
        />
        <MoreFilters count={more.length}>
          <FilterSelect
            label="Gravedad"
            all="Gravedad: todas"
            className="sm:w-full"
            value={active('gravedad')}
            options={INCIDENT_SEVERITIES.map((s) => [s, INCIDENT_SEVERITY_LABELS[s]])}
            onChange={(gravedad) => {
              update({ gravedad });
            }}
          />
          <FilterSelect
            label="Clasificación"
            all="Clasificación: todas"
            className="sm:w-full"
            value={active('clasificacion')}
            options={Object.entries(INCIDENT_CLASSIFICATION_LABELS)}
            onChange={(clasificacion) => {
              update({ clasificacion });
            }}
          />
          <FilterSelect
            label="Seguimiento"
            className="sm:w-full"
            value={active('seguimiento')}
            options={INCIDENT_FOLLOW_UP_STATUSES.map((s) => [s, INCIDENT_FOLLOW_UP_LABELS[s]])}
            onChange={(seguimiento) => {
              update({ seguimiento });
            }}
          />
        </MoreFilters>
      </FilterBar>
      {list.isPending ? (
        <RowsSkeleton label="Cargando incidentes…" rows={10} />
      ) : list.isError ? (
        <Alert variant="destructive">
          No se pudieron cargar los incidentes.{' '}
          <Button variant="outline" size="sm" onClick={() => void list.refetch()}>
            Reintentar
          </Button>
        </Alert>
      ) : list.data.total === 0 ? (
        <EmptyState
          title={
            hasFilters ? 'Ningún incidente coincide con los filtros' : 'Todavía no hay incidentes'
          }
          description={
            hasFilters
              ? 'Probá ampliar el período o quitar algún filtro.'
              : 'Cuando un vigilador reporte uno desde la app, aparece acá.'
          }
        />
      ) : (
        <>
          <div
            aria-busy={list.isPlaceholderData}
            className="overflow-x-auto border-[1.5px] border-input"
          >
            <DataTable<IncidentListItem>
              label="Incidentes"
              rows={list.data.items}
              getRowId={(row) => row.id}
              sort={sort}
              onSortChange={(next) => {
                // Sin orden vuelve la fecha descendente: desde ahí el clic en Fecha pasa a ascendente.
                const picked =
                  next ??
                  (sort?.id === 'occurred' && sort.dir === 'desc'
                    ? { id: 'occurred', dir: 'asc' as const }
                    : null);
                update(
                  { orden: picked ? `${SORT_IDS[picked.id] ?? 'fecha'}:${picked.dir}` : null },
                  true,
                );
              }}
              rowClassName={(row) =>
                row.severity === 'high' && row.followUpStatus === 'open'
                  ? 'bg-danger-soft'
                  : undefined
              }
              columns={[
                {
                  id: 'occurred',
                  header: 'Fecha',
                  type: 'date',
                  width: 120,
                  value: (row) => row.occurredAt,
                  cell: (row) => (
                    <time
                      dateTime={row.occurredAt.toISOString()}
                      title={fullDateTime(row.occurredAt, timezone)}
                      className="tabular-nums"
                    >
                      {shortDateTime(row.occurredAt, timezone)}
                    </time>
                  ),
                },
                {
                  id: 'type',
                  header: 'Incidente',
                  cell: (row) => (
                    <span className="block min-w-0">
                      <Link
                        to={`/incidentes/${row.id}`}
                        className="block truncate font-semibold underline-offset-4 hover:underline"
                      >
                        {INCIDENT_TYPE_LABELS[row.type]}
                      </Link>
                      {row.description && (
                        <span className="block truncate text-sm text-muted-foreground">
                          {row.description}
                        </span>
                      )}
                    </span>
                  ),
                },
                { id: 'site', header: 'Predio', width: 220, value: (row) => row.site.name },
                {
                  id: 'guard',
                  header: 'Vigilador',
                  width: 170,
                  cell: (row) => <span className="truncate">{row.guardName}</span>,
                },
                {
                  id: 'severity',
                  header: 'Gravedad',
                  type: 'number',
                  width: 110,
                  value: (row) => (row.severity ? INCIDENT_SEVERITIES.indexOf(row.severity) : -1),
                  cell: (row) => <SeverityBadge severity={row.severity} />,
                },
                {
                  id: 'classification',
                  header: 'Clasificación',
                  width: 180,
                  cell: (row) => <ClassificationBadge status={row.classificationStatus} />,
                },
                {
                  id: 'followUp',
                  header: 'Seguimiento',
                  width: 130,
                  cell: (row) => <FollowUpBadge status={row.followUpStatus} />,
                },
                {
                  id: 'photos',
                  header: 'Fotos',
                  align: 'right',
                  width: 80,
                  cell: (row) =>
                    row.photoCount ? (
                      <span className="inline-flex items-center gap-1 tabular-nums">
                        <Camera aria-hidden="true" className="size-4" />
                        {row.photoCount}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    ),
                },
              ]}
            />
          </div>
          <Pagination
            page={page}
            pageSize={pageSize}
            total={list.data.total}
            shown={list.data.items.length}
            label="incidentes"
            onPage={(pagina) => {
              update({ pagina }, false);
            }}
            onPageSize={(porPagina) => {
              update({ porPagina });
            }}
          />
        </>
      )}
    </div>
  );
}
