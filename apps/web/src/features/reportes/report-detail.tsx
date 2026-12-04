import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { reportDetailResponseSchema } from '@garita/shared';
import type { z } from 'zod';
import { apiGet } from '@/lib/api-client';
import { clockTime, fullDate } from '@/lib/format-date';
import { DEFAULT_PAGE_SIZE, type PageSize } from '@/lib/page-items';
import { DataTable, type DataColumn } from '@/components/data-table';
import { EmptyState } from '@/components/empty-state';
import { Pagination } from '@/components/pagination';
import { StatusBadge, type StatusTone } from '@/components/status-badge';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';

type Item = z.infer<typeof reportDetailResponseSchema>['items'][number];

/**
 * Las ventanas detrás de una cifra (un predio, un día, un estado o un vigilador), en un panel al
 * costado: se ven sin perder de vista de dónde salieron. No repite la columna que ya dice el título.
 */
export function ReportDetail({
  title,
  query,
  fixed,
  timezone,
  onClose,
}: {
  title: string;
  query: string;
  /** Lo que tienen en común todas las ventanas: no hace falta su columna. */
  fixed: 'predio' | 'vigilador' | 'dia' | 'estado';
  timezone: string;
  onClose: () => void;
}) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<PageSize>(DEFAULT_PAGE_SIZE);
  const result = useQuery({
    queryKey: ['reports', 'detail', query, page, pageSize],
    queryFn: () =>
      apiGet(
        `/reportes/rondas/detalle?${query}&orden=desc&page=${String(page)}&pageSize=${String(pageSize)}`,
        reportDetailResponseSchema,
      ),
    placeholderData: keepPreviousData,
  });
  const hidden = { predio: 'site', vigilador: 'guard', dia: 'date', estado: 'status' }[fixed];
  const columns: DataColumn<Item>[] = [
    {
      id: 'date',
      header: 'Fecha',
      width: 120,
      className: 'tabular-nums',
      cell: (item) => fullDate(item.startsAt, timezone),
    },
    {
      id: 'window',
      header: 'Ventana',
      width: 128,
      className: 'tabular-nums',
      cell: (item) => `${clockTime(item.startsAt, timezone)}–${clockTime(item.endsAt, timezone)}`,
    },
    { id: 'round', header: 'Ronda', cell: (item) => item.roundName },
    { id: 'site', header: 'Predio', cell: (item) => item.site.name },
    {
      id: 'guard',
      header: 'Vigilador',
      cell: (item) =>
        item.guard
          ? `${item.guard.name}${item.guard.deactivated ? ' (desactivado)' : ''}`
          : 'Sin vigilador',
    },
    {
      id: 'status',
      header: 'Estado',
      width: 200,
      cell: (item) => {
        const state = states[item.status];
        return (
          <StatusBadge tone={state?.tone ?? 'neutral'}>{state?.label ?? item.status}</StatusBadge>
        );
      },
    },
    {
      id: 'detail',
      header: 'Detalle',
      hideHeader: true,
      width: 112,
      align: 'right',
      cell: (item) => (
        <Link
          className="font-semibold underline-offset-4 hover:underline"
          to={`/supervision/turnos/${item.shiftId}`}
        >
          Ver foja →
        </Link>
      ),
    },
  ];
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent className="w-full gap-4 overflow-y-auto p-6 data-[side=right]:sm:max-w-5xl">
        <SheetHeader className="p-0">
          <SheetTitle className="t-headline">{title}</SheetTitle>
          <SheetDescription className="text-base">
            {result.data
              ? `${result.data.total.toLocaleString('es-AR')} ${result.data.total === 1 ? 'ventana' : 'ventanas'} del período elegido, la más reciente primero.`
              : 'Ventanas del período elegido.'}
          </SheetDescription>
        </SheetHeader>
        {result.isPending && (
          <div role="status" aria-label="Cargando ventanas" className="space-y-2 p-4">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
        )}
        {result.isError && (
          <Alert role="alert" className="m-4 w-auto">
            No pudimos cargar el detalle.{' '}
            <Button variant="outline" onClick={() => void result.refetch()}>
              Reintentar
            </Button>
          </Alert>
        )}
        {result.data?.total === 0 && <EmptyState className="m-4" title="Sin ventanas" />}
        {result.data && result.data.total > 0 && (
          <>
            <div className="overflow-x-auto border-[1.5px] border-input">
              <DataTable
                label={title}
                sortable={false}
                rows={result.data.items}
                getRowId={(item) => item.id}
                columns={columns.filter((column) => column.id !== hidden)}
              />
            </div>

            <Pagination
              page={page}
              pageSize={pageSize}
              total={result.data.total}
              shown={result.data.items.length}
              label="ventanas"
              onPage={setPage}
              onPageSize={(size) => {
                setPageSize(size);
                setPage(1);
              }}
            />
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

const states: Record<string, { label: string; tone: StatusTone } | undefined> = {
  complete: { label: 'Completa', tone: 'success' },
  complete_late: { label: 'Con demora', tone: 'warning' },
  incomplete: { label: 'Incompleta', tone: 'danger' },
  not_done: { label: 'No realizada', tone: 'danger' },
  in_review: { label: 'En revisión', tone: 'neutral' },
  pending_sync: { label: 'Sin sincronizar', tone: 'neutral' },
  pending: { label: 'Pendiente', tone: 'neutral' },
  in_progress: { label: 'En curso', tone: 'neutral' },
  late: { label: 'Atrasada', tone: 'warning' },
};
