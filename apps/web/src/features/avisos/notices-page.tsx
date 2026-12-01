import { Link, useSearchParams } from 'react-router';
import { useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCheck } from 'lucide-react';
import {
  markNoticesSeenRequestSchema,
  markNoticesSeenResponseSchema,
  NOTICE_KINDS,
  NOTICE_STATUSES,
  noticesListResponseSchema,
  type MarkNoticesSeenRequest,
  type NoticeKind,
  type noticeSchema,
} from '@garita/shared';
import { z } from 'zod';
import { apiGet, apiPost } from '@/lib/api-client';
import { DataTable } from '@/components/data-table';
import { FilterBar, FilterSelect } from '@/components/filter-bar';
import { FloatingNotice } from '@/components/floating-notice';
import { PageHeader } from '@/components/page-header';
import { EmptyState } from '@/components/empty-state';
import { Pagination } from '@/components/pagination';
import { SegmentedFilter } from '@/components/segmented-filter';
import { StatusBadge } from '@/components/status-badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { errorMessage } from '@/lib/error-message';
import { clockTime, fullDateTime, shortDateTime, shortRange } from '@/lib/format-date';
import { useFloatingNotice } from '@/lib/use-floating-notice';
import { cn } from '@/lib/utils';
import { DEFAULT_PAGE_SIZE, lastPage } from '@/lib/page-items';
import { useAccountSuspension } from '../cuenta/suspendida/use-account-suspension';
import { noticeLabels, noticeMark, noticeTone, resolutionLabels } from './labels';

type Notice = z.infer<typeof noticeSchema>;
type Status = 'unseen' | 'open' | 'resolved' | '';

const detailsSchema = z.object({
  missingPoints: z.array(z.string()).optional(),
  occurredAt: z.iso.datetime().optional(),
  closedAt: z.iso.datetime().optional(),
  reason: z.string().nullable().optional(),
  closedByName: z.string().nullable().optional(),
  startsAt: z.iso.datetime().optional(),
});
const details = (notice: Notice) => {
  const parsed = detailsSchema.safeParse(notice.details);
  return parsed.success ? parsed.data : null;
};
const occurredAt = (notice: Notice) => {
  const d = details(notice);
  return d?.occurredAt ?? d?.closedAt ?? notice.createdAt;
};
/** Lo que explica el aviso en una línea, según su tipo; resuelto, cómo se resolvió. */
function summary(notice: Notice): string {
  if (notice.status === 'resolved')
    return `Resuelto: ${notice.resolution ? resolutionLabels[notice.resolution] : 'sin motivo registrado'}`;
  const d = details(notice);
  switch (notice.kind) {
    case 'round_missed':
      return d?.missingPoints?.length
        ? `Faltan: ${d.missingPoints.join(', ')}`
        : 'No se registró la ronda';
    case 'shift_not_started':
      return `Debía empezar a las ${clockTime(d?.startsAt ?? notice.shift.startsAt)} y no hay inicio`;
    case 'shift_unsynced':
      return `Terminó a las ${clockTime(notice.shift.endsAt)} y faltan sus datos`;
    case 'shift_without_guard':
      return 'No tiene vigilador asignado';
    case 'shift_closed_early':
      return [
        d?.closedAt ? `Cerrado a las ${clockTime(d.closedAt)}` : 'Cerrado antes de hora',
        d?.closedByName ? `por ${d.closedByName}` : '',
        d?.reason ? `: ${d.reason}` : '',
      ]
        .filter(Boolean)
        .join(' ')
        .replace(' :', ':');
  }
}
// Lo que venga en la URL se valida: un valor inválido haría fallar el pedido a la API.
const urlFiltersSchema = z.object({
  // "sin-ver" es una vista de los abiertos, no un estado de la API.
  estado: z
    .enum(NOTICE_STATUSES)
    .or(z.enum(['sin-ver', '']))
    .catch('open'),
  tipo: z.enum(NOTICE_KINDS).or(z.literal('')).catch(''),
  predio: z.string().catch(''),
});
function filtersFromUrl(search: URLSearchParams) {
  const url = urlFiltersSchema.parse(Object.fromEntries(search));
  const kind: NoticeKind | '' = url.tipo;
  const status: Status = url.estado === 'sin-ver' ? 'unseen' : url.estado;
  return {
    status,
    kind,
    siteId: url.predio,
    page: 1,
    pageSize: DEFAULT_PAGE_SIZE,
  };
}

export function NoticesPage() {
  // Se puede llegar filtrado desde otras pantallas (ej. /avisos?tipo=shift_unsynced).
  const [search] = useSearchParams();
  const [filters, setFilters] = useState(() => filtersFromUrl(search));
  // Si cambia la URL con la pantalla abierta (otro enlace, atrás/adelante), se toman sus filtros.
  const [shownUrl, setShownUrl] = useState(search.toString());
  const urlChanged = shownUrl !== search.toString();
  if (urlChanged) {
    setShownUrl(search.toString());
    setFilters(filtersFromUrl(search));
  }
  const update = (change: Partial<typeof filters>) => {
    setFilters((old) => ({ ...old, page: 1, ...change }));
  };
  const params = new URLSearchParams();
  if (filters.status === 'unseen') {
    params.set('estado', 'open');
    params.set('visto', 'no');
  } else if (filters.status) params.set('estado', filters.status);
  if (filters.kind) params.set('tipo', filters.kind);
  if (filters.siteId) params.set('predio', filters.siteId);
  params.set('pagina', String(filters.page));
  params.set('porPagina', String(filters.pageSize));
  const notices = useQuery({
    queryKey: ['avisos', 'list', filters],
    queryFn: () => apiGet(`/avisos?${params}`, noticesListResponseSchema),
    // Cambiar un filtro no vacía la pantalla mientras llega la respuesta.
    placeholderData: keepPreviousData,
  });
  const suspended = useAccountSuspension();
  // Con la cuenta suspendida la API no da predios: el filtro queda deshabilitado, sin error.
  const sites = useQuery({
    queryKey: ['sites'],
    queryFn: () => apiGet('/predios', z.array(z.object({ id: z.string(), name: z.string() }))),
    enabled: !suspended,
  });
  const open = notices.data?.openCount ?? 0;
  const unseen = notices.data?.unseenOpenCount ?? 0;
  const client = useQueryClient();
  const { notice: result, notify, close } = useFloatingNotice();
  const [confirming, setConfirming] = useState(false);
  const markSeen = useMutation({
    mutationFn: (request: MarkNoticesSeenRequest) =>
      apiPost(
        '/avisos/marcar-vistos',
        request,
        markNoticesSeenRequestSchema,
        markNoticesSeenResponseSchema,
      ),
    onSuccess: async ({ count }) => {
      setConfirming(false);
      notify(
        count === 0
          ? 'No quedaban avisos sin ver para marcar.'
          : count === 1
            ? 'Marcamos 1 aviso como visto.'
            : `Marcamos ${String(count)} avisos como vistos.`,
      );
      await client.invalidateQueries({ queryKey: ['avisos'] });
    },
  });
  const hasFilters = Boolean(filters.kind || filters.siteId);
  const siteName = sites.data?.find((site) => site.id === filters.siteId)?.name;
  const scope = [
    filters.kind && `de tipo “${noticeLabels[filters.kind]}”`,
    // Mientras cargan los predios no se sabe el nombre, pero el filtro igual acota.
    filters.siteId && (siteName ? `de ${siteName}` : 'del predio elegido'),
  ]
    .filter(Boolean)
    .join(' ');
  // Se resolvió lo último de la página (ej. en vivo): volver a la última que tenga avisos.
  const total = notices.data?.total;
  // Si además cambió la URL, manda la URL (y `total` es de los filtros anteriores).
  if (
    !urlChanged &&
    total !== undefined &&
    !notices.isPlaceholderData &&
    filters.page > lastPage(total, filters.pageSize)
  ) {
    setFilters({ ...filters, page: lastPage(total, filters.pageSize) });
  }

  return (
    <section aria-labelledby="notices-title" className="space-y-4">
      <PageHeader
        id="notices-title"
        title="Avisos"
        description="Avisos de tus predios y su historial de resolución."
      />
      <FilterBar
        label="Filtrar avisos"
        onClear={
          hasFilters
            ? () => {
                update({ kind: '', siteId: '' });
              }
            : undefined
        }
        counters={
          // Con la cuenta suspendida la API solo deja marcar de a uno.
          unseen > 0 &&
          !suspended && (
            <Button
              variant="outline"
              className="h-10"
              onClick={() => {
                markSeen.reset();
                setConfirming(true);
              }}
            >
              <CheckCheck aria-hidden="true" />
              Marcar como vistos
            </Button>
          )
        }
      >
        <SegmentedFilter<Status>
          ariaLabel="Estado"
          options={[
            // Estos dos se cuentan siempre, filtre lo que filtre; "Sin ver" es el número del menú.
            { value: 'unseen', label: unseen > 0 ? `Sin ver (${String(unseen)})` : 'Sin ver' },
            { value: 'open', label: open > 0 ? `Abiertos (${String(open)})` : 'Abiertos' },
            { value: 'resolved', label: 'Resueltos' },
            { value: '', label: 'Todos' },
          ]}
          value={filters.status}
          onChange={(status) => {
            update({ status });
          }}
          className="shrink-0 [&>button]:h-10"
        />
        <FilterSelect
          label="Tipo"
          value={filters.kind}
          options={NOTICE_KINDS.map((value) => [value, noticeLabels[value]])}
          onChange={(value) => {
            update({ kind: NOTICE_KINDS.find((kind) => kind === value) ?? '' });
          }}
        />
        <FilterSelect
          label="Predio"
          value={filters.siteId}
          disabled={sites.isPending || sites.isError}
          options={(sites.data ?? []).map((site) => [site.id, site.name])}
          onChange={(siteId) => {
            update({ siteId });
          }}
        />
      </FilterBar>
      {result && (
        <FloatingNotice key={result.id} text={result.text} tone={result.tone} onClose={close} />
      )}
      <AlertDialog
        open={confirming}
        onOpenChange={(next) => {
          if (!markSeen.isPending) setConfirming(next);
        }}
      >
        <AlertDialogContent className="space-y-4">
          <AlertDialogTitle>Marcar como vistos</AlertDialogTitle>
          <AlertDialogDescription>
            {`Los avisos abiertos que todavía no viste${scope ? ` ${scope}` : ''} dejan de contar en el menú. Siguen abiertos hasta que se resuelvan, y solo cambia para vos.`}
          </AlertDialogDescription>
          {markSeen.error && <Alert variant="destructive">{errorMessage(markSeen.error)}</Alert>}
          <div className="flex flex-wrap justify-end gap-2">
            <AlertDialogCancel asChild>
              <Button variant="outline" disabled={markSeen.isPending}>
                Cancelar
              </Button>
            </AlertDialogCancel>
            <Button
              disabled={markSeen.isPending}
              onClick={() => {
                markSeen.mutate({
                  ...(filters.kind ? { kind: filters.kind } : {}),
                  ...(filters.siteId ? { siteId: filters.siteId } : {}),
                });
              }}
            >
              {markSeen.isPending ? 'Marcando…' : 'Marcar como vistos'}
            </Button>
          </div>
        </AlertDialogContent>
      </AlertDialog>
      {sites.isError && !suspended && (
        <Alert variant="destructive">
          No pudimos cargar los predios.{' '}
          <Button variant="outline" size="sm" onClick={() => void sites.refetch()}>
            Reintentar
          </Button>
        </Alert>
      )}
      {notices.isPending ? (
        <div role="status" className="space-y-2">
          <span className="sr-only">Cargando avisos…</span>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-10 w-full" />
          ))}
        </div>
      ) : notices.isError ? (
        <Alert variant="destructive">
          No pudimos cargar los avisos.{' '}
          <Button variant="outline" size="sm" onClick={() => void notices.refetch()}>
            Reintentar
          </Button>
        </Alert>
      ) : (notices.data.total ?? notices.data.items.length) === 0 ? (
        <EmptyState
          title={
            filters.status === 'unseen' && !hasFilters
              ? 'No te queda ningún aviso por ver'
              : 'No hay avisos para estos filtros'
          }
        />
      ) : (
        <>
          <div
            aria-busy={notices.isPlaceholderData}
            className="overflow-x-auto border-[1.5px] border-input"
          >
            <DataTable
              label="Avisos"
              sortable={false}
              rows={notices.data.items}
              getRowId={(notice) => notice.id}
              columns={[
                {
                  id: 'status',
                  header: 'Estado',
                  width: 124,
                  // Abierto se ve siempre igual: lo grave del aviso lo dice su tipo.
                  cell: (notice) => (
                    <StatusBadge tone={notice.status === 'open' ? 'info' : 'success'}>
                      {notice.status === 'open' ? 'Abierto' : 'Resuelto'}
                    </StatusBadge>
                  ),
                },
                {
                  id: 'kind',
                  header: 'Aviso',
                  width: 300,
                  // Los no vistos van en negrita y con la marca "Nuevo" (no solo el peso).
                  cell: (notice) => {
                    const mark = noticeMark[noticeTone[notice.kind]];
                    return (
                      <Link
                        to={`/avisos/${encodeURIComponent(notice.id)}`}
                        className={cn(
                          'underline-offset-4 hover:underline',
                          !notice.seenAt && 'font-semibold',
                        )}
                      >
                        <span
                          aria-hidden="true"
                          title={mark.label}
                          className={cn('mr-2', mark.className)}
                        >
                          {mark.shape}
                        </span>
                        <span className="sr-only">{mark.label}: </span>
                        {noticeLabels[notice.kind]}
                        {!notice.seenAt && <span className="t-label ml-2 text-info">Nuevo</span>}
                      </Link>
                    );
                  },
                },
                { id: 'site', header: 'Predio', value: (notice) => notice.site.name },
                {
                  id: 'detail',
                  header: 'Detalle',
                  value: summary,
                  cell: (notice) => (
                    <span className="text-muted-foreground">{summary(notice)}</span>
                  ),
                },
                {
                  id: 'shift',
                  header: 'Turno',
                  type: 'date',
                  width: 248,
                  value: (notice) => new Date(notice.shift.startsAt),
                  cell: (notice) => (
                    <span
                      className="tabular-nums"
                      title={`${fullDateTime(notice.shift.startsAt)} – ${fullDateTime(notice.shift.endsAt)}`}
                    >
                      {shortRange(notice.shift.startsAt, notice.shift.endsAt)}
                    </span>
                  ),
                },
                {
                  id: 'event',
                  header: 'Evento',
                  type: 'date',
                  width: 128,
                  value: (notice) => new Date(occurredAt(notice)),
                  cell: (notice) => (
                    <time
                      dateTime={occurredAt(notice)}
                      title={`Evento: ${fullDateTime(occurredAt(notice))} · Recibido: ${fullDateTime(notice.createdAt)}`}
                      className="tabular-nums"
                    >
                      {shortDateTime(occurredAt(notice))}
                    </time>
                  ),
                },
              ]}
            />
          </div>
          <Pagination
            page={filters.page}
            pageSize={filters.pageSize}
            total={notices.data.total ?? notices.data.items.length}
            shown={notices.data.items.length}
            label="avisos"
            onPage={(page) => {
              setFilters((old) => ({ ...old, page }));
            }}
            onPageSize={(pageSize) => {
              update({ pageSize });
            }}
          />
        </>
      )}
    </section>
  );
}
