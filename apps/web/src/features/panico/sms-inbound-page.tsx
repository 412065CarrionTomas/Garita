import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { smsInboundListSchema } from '@garita/shared';
import { DataTable, type DataSort } from '@/components/data-table';
import { FilterBar, FilterCounter, SearchField } from '@/components/filter-bar';
import { fullDateTime } from '@/lib/format-date';
import { formatPhone } from '@/lib/format-phone';
import { PageHeader } from '@/components/page-header';
import { EmptyState } from '@/components/empty-state';
import { Pagination } from '@/components/pagination';
import { StatusBadge } from '@/components/status-badge';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { DEFAULT_PAGE_SIZE, lastPage, type PageSize } from '@/lib/page-items';
import { apiGet } from '@/lib/api-client';
import { useDebouncedSearch } from '@/lib/use-debounced-search';

const results = { valid: 'Válido', unverified: 'No verificado', unknown: 'Desconocido' };
const SUMMARY = [
  { value: 'valid', label: 'Válidos' },
  { value: 'unverified', label: 'No verificados' },
  { value: 'unknown', label: 'Desconocidos' },
] as const;
/** La hora de la pasarela solo se muestra si el SMS tardó más que esto en llegar. */
const GATEWAY_DELAY_MS = 60_000;
export function SmsInboundPage() {
  const [estado, setEstado] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<PageSize>(DEFAULT_PAGE_SIZE);
  // Lo más nuevo primero, salvo que se elija otro orden en el encabezado.
  const [sort, setSort] = useState<DataSort>({ id: 'recibido', dir: 'desc' });
  // Busca solo cuando se deja de tipear, sin botón de buscar.
  const {
    input: searchInput,
    setInput: setSearchInput,
    search,
    clear: clearSearch,
  } = useDebouncedSearch(setPage);
  const params = new URLSearchParams({ pagina: String(page), porPagina: String(pageSize) });
  if (estado) params.set('estado', estado);
  if (search) params.set('buscar', search);
  if (sort) {
    params.set('orden', sort.id);
    params.set('sentido', sort.dir);
  }
  const list = useQuery({
    queryKey: ['sms-recibidos', estado, search, sort, page, pageSize],
    queryFn: () => apiGet(`/sms-recibidos?${params.toString()}`, smsInboundListSchema),
    // Mantiene la tabla mientras llega la página nueva: buscar no parpadea.
    placeholderData: keepPreviousData,
  });
  // Se quitó lo último de la página (p. ej. una baja): volver a la última que tenga resultados.
  const total = list.data?.total;
  if (total !== undefined && !list.isPlaceholderData && page > lastPage(total, pageSize)) {
    setPage(lastPage(total, pageSize));
  }
  const changeEstado = (value: string) => {
    setEstado(value);
    setPage(1);
  };
  return (
    <section className="space-y-4" aria-label="SMS recibidos">
      <PageHeader
        title="SMS recibidos"
        description="Revisá los mensajes de tu empresa y su autenticación"
      />
      <FilterBar
        label="Filtrar SMS"
        onClear={
          estado || searchInput
            ? () => {
                clearSearch();
                changeEstado('');
              }
            : undefined
        }
        counters={
          list.data && (
            <div role="group" aria-label="Resumen de SMS" className="flex flex-wrap gap-2">
              {SUMMARY.map(({ value, label }) => (
                <FilterCounter
                  key={value}
                  count={list.data.resumen[value]}
                  label={label}
                  tone={value === 'unknown' ? 'danger' : undefined}
                  pressed={estado === value}
                  onToggle={() => {
                    changeEstado(estado === value ? '' : value);
                  }}
                />
              ))}
            </div>
          )
        }
      >
        <SearchField
          label="Buscar SMS"
          placeholder="Número o texto"
          value={searchInput}
          onChange={setSearchInput}
        />
      </FilterBar>
      {list.isPending ? (
        <div role="status" className="space-y-3">
          <span className="sr-only">Cargando SMS…</span>
          {[0, 1, 2].map((row) => (
            <Skeleton key={row} className="h-12 w-full" />
          ))}
        </div>
      ) : list.isError ? (
        <Alert variant="destructive">
          No se pudieron cargar los SMS.{' '}
          <Button variant="outline" onClick={() => void list.refetch()}>
            Reintentar
          </Button>
        </Alert>
      ) : (
        <div className="space-y-4">
          {list.data.total > 0 ? (
            <div className="overflow-x-auto border-[1.5px] border-input">
              <DataTable
                label="SMS recibidos"
                sort={sort}
                onSortChange={(next) => {
                  // Quitar un orden vuelve a lo más nuevo; si ya era ese, pasa a lo más viejo.
                  const newestFirst = sort?.id === 'recibido' && sort.dir === 'desc';
                  setSort(next ?? { id: 'recibido', dir: newestFirst ? 'asc' : 'desc' });
                  setPage(1);
                }}
                rows={list.data.items}
                getRowId={(sms) => sms.id}
                columns={[
                  {
                    id: 'recibido',
                    value: (sms) => sms.receivedAt,
                    header: 'Recibido',
                    width: 168,
                    cell: (sms) => (
                      <>
                        <span className="block truncate tabular-nums">
                          {fullDateTime(sms.receivedAt)}
                        </span>
                        {Date.parse(sms.receivedAt) - Date.parse(sms.gatewayReceivedAt) >
                          GATEWAY_DELAY_MS && (
                          <span className="block truncate text-sm text-muted-foreground">
                            Pasarela: {fullDateTime(sms.gatewayReceivedAt)}
                          </span>
                        )}
                      </>
                    ),
                  },
                  {
                    id: 'origen',
                    value: (sms) => sms.fromNormalized,
                    header: 'Origen',
                    width: 184,
                    className: 'tabular-nums',
                    cell: (sms) => formatPhone(sms.fromOriginal),
                  },
                  {
                    id: 'guard',
                    header: 'Vigilador',
                    width: 176,
                    cell: (sms) => (sms.sender ? (sms.sender.guardName ?? 'Sin vigilador') : '—'),
                  },
                  {
                    id: 'site',
                    header: 'Predio',
                    width: 264,
                    cell: (sms) => sms.sender?.siteName ?? '—',
                  },
                  {
                    id: 'text',
                    header: 'Mensaje',
                    // El mensaje es lo que se revisa: se lee completo en lugar de cortarse.
                    className: 'whitespace-pre-wrap break-words py-2',
                    cell: (sms) => sms.text,
                  },
                  {
                    id: 'estado',
                    value: (sms) => sms.result,
                    header: 'Estado',
                    width: 160,
                    cell: (sms) => (
                      <StatusBadge tone={sms.result === 'valid' ? 'info' : 'danger'}>
                        {results[sms.result]}
                      </StatusBadge>
                    ),
                  },
                  {
                    id: 'alert',
                    header: 'Alerta',
                    width: 120,
                    cell: (sms) =>
                      sms.alertId ? (
                        <Link
                          to={`/alertas-panico/${sms.alertId}`}
                          className="font-semibold underline-offset-4 hover:underline"
                        >
                          Ver alerta
                        </Link>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      ),
                  },
                ]}
              />
            </div>
          ) : (
            <EmptyState title="No hay SMS para estos filtros" />
          )}
          <Pagination
            page={page}
            pageSize={pageSize}
            total={list.data.total}
            shown={list.data.items.length}
            label="SMS"
            onPage={setPage}
            onPageSize={(size) => {
              setPageSize(size);
              setPage(1);
            }}
          />
        </div>
      )}
    </section>
  );
}
