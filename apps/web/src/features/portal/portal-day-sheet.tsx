import { PORTAL_STATUS_LABELS, type portalDaySchema } from '@garita/shared';
import type { z } from 'zod';
import type { UseQueryResult } from '@tanstack/react-query';
import { DataTable } from '@/components/data-table';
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
import { shortRange } from '@/lib/format-date';
import type { ServerPage } from './portal-novedades';

const STATUS_TONE: Record<keyof typeof PORTAL_STATUS_LABELS, StatusTone> = {
  completa: 'success',
  incompleta: 'danger',
  no_realizada: 'danger',
  en_verificacion: 'neutral',
};
const dayText = (day: string) => day.split('-').reverse().join('/');
const numbered = <T,>(rows: T[]) => rows.map((row, index) => ({ ...row, id: String(index) }));

/** Las rondas de un día, al costado: se ven sin perder de vista el gráfico de donde salieron. */
export function PortalDaySheet({
  day,
  onClose,
  detail,
  paging,
  timezone,
}: {
  day: string | null;
  onClose: () => void;
  detail: UseQueryResult<z.infer<typeof portalDaySchema>>;
  paging: ServerPage;
  timezone: string;
}) {
  const title = day ? `Rondas del ${dayText(day)}` : 'Rondas del día';
  return (
    <Sheet
      open={day !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent
        aria-label={title}
        className="w-full gap-4 overflow-y-auto p-6 data-[side=right]:sm:max-w-3xl"
      >
        <SheetHeader className="p-0">
          <SheetTitle className="t-headline">{title}</SheetTitle>
          <SheetDescription className="text-base">
            {detail.data
              ? `${detail.data.total.toLocaleString('es-AR')} ${detail.data.total === 1 ? 'ronda' : 'rondas'}, en orden de horario.`
              : 'Horario y estado de cada ronda.'}
          </SheetDescription>
        </SheetHeader>
        {detail.isPending && (
          <div role="status" aria-label="Cargando rondas" className="space-y-2">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        )}
        {detail.error && (
          <Alert role="alert">
            No se pudieron cargar las rondas.{' '}
            <Button variant="outline" onClick={() => void detail.refetch()}>
              Reintentar rondas
            </Button>
          </Alert>
        )}
        {detail.data?.total === 0 && (
          <EmptyState
            title="Sin rondas para este día"
            description="Elegí otro día en el gráfico de evolución."
          />
        )}
        {detail.data && detail.data.total > 0 && (
          <>
            <div className="overflow-x-auto border-[1.5px] border-input">
              <DataTable
                label={title}
                sortable={false}
                rows={numbered(detail.data.items)}
                getRowId={(row) => row.id}
                columns={[
                  {
                    id: 'window',
                    header: 'Horario',
                    width: 200,
                    className: 'tabular-nums',
                    cell: (row) => shortRange(row.startsAt, row.endsAt, timezone),
                  },
                  { id: 'site', header: 'Predio', cell: (row) => row.site.name },
                  {
                    id: 'status',
                    header: 'Estado',
                    width: 180,
                    cell: (row) => (
                      <StatusBadge tone={STATUS_TONE[row.status]}>
                        {PORTAL_STATUS_LABELS[row.status]}
                      </StatusBadge>
                    ),
                  },
                ]}
              />
            </div>
            <Pagination
              {...paging}
              total={detail.data.total}
              shown={detail.data.items.length}
              label="rondas"
            />
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
