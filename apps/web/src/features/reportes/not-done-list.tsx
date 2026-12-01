import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { reportDetailResponseSchema } from '@garita/shared';
import { apiGet } from '@/lib/api-client';
import { EmptyState } from '@/components/empty-state';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Panel } from '@/components/panel';
import { DataTable } from '@/components/data-table';
import { Pagination } from '@/components/pagination';
import { clockTime } from '@/lib/format-date';
import { DEFAULT_PAGE_SIZE, type PageSize } from '@/lib/page-items';

/** Las ventanas no realizadas del período, la más reciente primero, siempre debajo de la vista elegida. */
export function NotDoneList({ query, timezone }: { query: string; timezone: string }) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<PageSize>(DEFAULT_PAGE_SIZE);
  // Otros filtros: vuelve a la primera página.
  const [shownQuery, setShownQuery] = useState(query);
  if (shownQuery !== query) {
    setShownQuery(query);
    setPage(1);
  }
  const result = useQuery({
    queryKey: ['reports', 'not-done', query, page, pageSize],
    queryFn: () =>
      apiGet(
        `/reportes/rondas/detalle?${query}&estado=not_done&orden=desc&page=${String(page)}&pageSize=${String(pageSize)}`,
        reportDetailResponseSchema,
      ),
    placeholderData: keepPreviousData,
  });
  const items = result.data?.items ?? [];
  const hour = (value: string) => clockTime(value, timezone);
  return (
    <Panel
      title={
        <>
          No realizadas
          {result.data && result.data.total > 0 && (
            <span className="ml-2 font-sans text-sm font-normal tracking-normal normal-case text-muted-foreground">
              {result.data.total} en el período, la más reciente primero
            </span>
          )}
        </>
      }
      className="h-full"
    >
      {result.isPending && (
        <div role="status" aria-label="Cargando no realizadas" className="space-y-2 p-4">
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      )}
      {result.isError && (
        <Alert variant="destructive" className="m-4 w-auto">
          No pudimos cargar las ventanas no realizadas.{' '}
          <Button variant="outline" size="sm" onClick={() => void result.refetch()}>
            Reintentar
          </Button>
        </Alert>
      )}
      {result.data && items.length === 0 && (
        <EmptyState
          title="Sin ventanas no realizadas"
          description="En este período se cumplieron todas."
        />
      )}
      {items.length > 0 && (
        <DataTable
          label="No realizadas"
          sortable={false}
          rows={items}
          getRowId={(item) => item.id}
          columns={[
            {
              id: 'date',
              header: 'Fecha',
              type: 'date',
              width: 96,
              value: (item) => item.startsAt,
              cell: (item) =>
                new Date(item.startsAt).toLocaleDateString('es-AR', {
                  timeZone: timezone,
                  day: '2-digit',
                  month: '2-digit',
                }),
              className: 'tabular-nums',
            },
            {
              id: 'window',
              header: 'Ventana',
              width: 128,
              // Por horario del día ("08:00" < "22:00"), no por fecha: para eso está "Fecha".
              value: (item) => hour(item.startsAt),
              cell: (item) => `${hour(item.startsAt)}–${hour(item.endsAt)}`,
              className: 'tabular-nums',
            },
            {
              id: 'site',
              header: 'Predio',
              value: (item) => item.site.name,
              className: 'font-semibold',
            },
            {
              id: 'guard',
              header: 'Vigilador',
              value: (item) =>
                item.guard
                  ? `${item.guard.name}${item.guard.deactivated ? ' (desactivado)' : ''}`
                  : 'Sin vigilador',
              cell: (item) =>
                item.guard ? (
                  `${item.guard.name}${item.guard.deactivated ? ' (desactivado)' : ''}`
                ) : (
                  <span className="text-danger">Sin vigilador</span>
                ),
            },
            {
              id: 'detail',
              header: 'Detalle',
              hideHeader: true,
              width: 112,
              align: 'right',
              // TODO(foja): falta el motivo ("Sin señal: sin registros" / "Sin explicación"); la API no lo trae.
              cell: (item) => (
                <Link
                  className="font-semibold underline-offset-4 hover:underline"
                  to={`/supervision/turnos/${item.shiftId}`}
                  aria-label={`Ver foja: ${item.site.name} ${hour(item.startsAt)}`}
                >
                  Ver foja →
                </Link>
              ),
            },
          ]}
        />
      )}
      {result.data && items.length > 0 && (
        <Pagination
          className="border-t border-border px-3 py-2"
          page={page}
          pageSize={pageSize}
          total={result.data.total}
          shown={items.length}
          label="no realizadas"
          onPage={setPage}
          onPageSize={(size) => {
            setPageSize(size);
            setPage(1);
          }}
        />
      )}
    </Panel>
  );
}
