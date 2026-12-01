import { useEffect } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { noticeSchema } from '@garita/shared';
import { z } from 'zod';
import { apiPost } from '@/lib/api-client';
import { StatusBadge } from '@/components/status-badge';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/alert';
import { NoticeActions } from './notice-actions';
import { clockTime, fullDateTime, shortRange } from '@/lib/format-date';
import { cn } from '@/lib/utils';
import { noticeLabels, noticeMark, noticeTone, resolutionLabels } from './labels';

const detailsSchema = z.object({
  missingPoints: z.array(z.string()).optional(),
  severityLevel: z.enum(['grave', 'media', 'leve']).nullable().optional(),
  occurredAt: z.iso.datetime().optional(),
  closedAt: z.iso.datetime().optional(),
  reason: z.string().nullable().optional(),
  closedByName: z.string().nullable().optional(),
  receivedAt: z.iso.datetime().optional(),
  startsAt: z.iso.datetime().optional(),
  late: z.boolean().optional(),
});
/** El aviso completo: qué pasó, en qué turno y qué se puede hacer. Verlo lo marca como visto. */
export function NoticeRow({
  notice,
  suspended = false,
}: {
  notice: z.infer<typeof noticeSchema>;
  suspended?: boolean;
}) {
  const client = useQueryClient();
  const seen = useMutation({
    mutationFn: () =>
      apiPost(
        `/avisos/${encodeURIComponent(notice.id)}/marcar-visto`,
        {},
        z.object({}),
        noticeSchema,
      ),
    onSuccess: () => client.invalidateQueries({ queryKey: ['avisos'] }),
  });
  const markSeen = seen.mutate;
  useEffect(() => {
    if (!notice.seenAt) markSeen();
  }, [notice.seenAt, markSeen]);
  const parsed = detailsSchema.safeParse(notice.details);
  const details = parsed.success ? parsed.data : null;
  const occurredAt = details?.occurredAt ?? details?.closedAt ?? notice.createdAt;
  const mark = noticeMark[noticeTone[notice.kind]];
  const facts: [label: string, value: string][] = [
    ['Turno', shortRange(notice.shift.startsAt, notice.shift.endsAt)],
    ['Evento', fullDateTime(occurredAt)],
  ];
  if (Date.parse(occurredAt) !== Date.parse(notice.createdAt))
    facts.push(['Recibido', fullDateTime(notice.createdAt)]);
  if (notice.kind === 'shift_not_started')
    facts.push(['Inicio programado', fullDateTime(details?.startsAt ?? notice.shift.startsAt)]);
  if (details?.missingPoints)
    facts.push(['Puntos faltantes', details.missingPoints.join(', ') || 'Ninguno']);
  if (details?.severityLevel) facts.push(['Gravedad', details.severityLevel]);
  if (details?.reason) facts.push(['Motivo', details.reason]);
  if (details?.closedByName) facts.push(['Cerrado por', details.closedByName]);
  if (details?.late && details.closedAt && details.receivedAt)
    facts.push([
      'Cierre',
      `Cerrado a las ${clockTime(details.closedAt)}, recibido a las ${clockTime(details.receivedAt)}`,
    ]);
  if (notice.status === 'resolved')
    facts.push([
      'Resolución',
      `${notice.resolution ? resolutionLabels[notice.resolution] : 'Sin motivo registrado'}${notice.resolvedAt ? ` · ${fullDateTime(notice.resolvedAt)}` : ''}`,
    ]);
  return (
    <article className="border-[1.5px] border-input bg-card">
      <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b-[1.5px] border-input px-5 py-4">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <h2 className="t-headline">
            <span aria-hidden="true" title={mark.label} className={cn('mr-2', mark.className)}>
              {mark.shape}
            </span>
            <span className="sr-only">{mark.label}: </span>
            {noticeLabels[notice.kind]} en {notice.site.name}
          </h2>
          <StatusBadge tone={notice.status === 'open' ? 'info' : 'success'}>
            {notice.status === 'open' ? 'Abierto' : 'Resuelto'}
          </StatusBadge>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild variant="outline">
            <Link to={`/supervision/turnos/${encodeURIComponent(notice.shiftId)}`}>Ver turno</Link>
          </Button>
          <NoticeActions notice={notice} suspended={suspended} />
        </div>
      </header>
      <dl className="grid gap-x-8 gap-y-4 px-5 py-4 text-base sm:grid-cols-2 xl:grid-cols-3">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt className="t-label text-muted-foreground">{label}</dt>
            <dd className="tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {seen.isError && (
        <div className="px-5 pb-4">
          <Alert variant="destructive">
            No pudimos marcar el aviso como visto.{' '}
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                seen.mutate();
              }}
            >
              Reintentar
            </Button>
          </Alert>
        </div>
      )}
    </article>
  );
}
