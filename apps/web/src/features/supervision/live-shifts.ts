import type { StatusTone } from '@/components/status-badge';
import { shiftLabels, shiftTones, type ShiftRow } from './contracts';

/** En qué momento está un turno de hoy: define qué se ve al entrar a En vivo. */
export type LiveStage = 'live' | 'upcoming' | 'finished';
export type LiveFilter = 'live' | 'problems' | 'upcoming' | 'finished';

const FINISHED = new Set<ShiftRow['status']>([
  'closed',
  'auto_closed',
  'no_show',
  'cancelled',
  'cancelled_by_suspension',
]);

export const isLate = (row: ShiftRow) => (row.windows.late ?? 0) > 0;
/** Debería estar comunicado y no lo está. */
const isLost = (row: ShiftRow) => row.syncStatus?.status === 'sin_contacto';
/** Nunca llegó a sincronizar: tampoco está comunicado. */
const isUnsynced = (row: ShiftRow) => row.syncStatus?.status === 'sin_sincronizar';
/** Sin datos al momento; en un predio sin señal es lo esperable hasta que sincroniza. */
export const isOff = (row: ShiftRow) =>
  isLost(row) || isUnsynced(row) || row.syncStatus?.status === 'esperando_hasta';

/** Como la API al pasar el horario: lo programado no se presentó y lo descubierto quedó cerrado. */
function effectiveStatus(row: ShiftRow, now: number): ShiftRow['status'] {
  if (Date.parse(row.endsAt) > now) return row.status;
  if (row.status === 'scheduled') return 'no_show';
  return row.status === 'uncovered' ? 'closed' : row.status;
}

export function liveStage(row: ShiftRow, now: number): LiveStage {
  if (FINISHED.has(row.status)) return 'finished';
  // En curso sigue vigente aunque se haya pasado de hora: todavía no cerró.
  if (row.status === 'in_progress') return 'live';
  if (Date.parse(row.endsAt) <= now) return 'finished';
  return Date.parse(row.startsAt) > now ? 'upcoming' : 'live';
}

const withoutGuard = (row: ShiftRow) =>
  row.status === 'without_guard' || row.status === 'unassigned';

/** Qué tan urgente es, de más a menos; null si el turno viene bien. */
function urgency(row: ShiftRow, now: number): number | null {
  const status = effectiveStatus(row, now);
  if (status === 'uncovered') return 0;
  const stage = liveStage(row, now);
  if (withoutGuard(row)) return stage === 'live' ? 1 : 5;
  // En hora y sin iniciar.
  if (status === 'scheduled' && stage === 'live') return 2;
  if (status === 'in_progress' && isLate(row)) return 3;
  if (status === 'in_progress' && (isLost(row) || isUnsynced(row))) return 4;
  return status === 'no_show' ? 6 : null;
}

export const hasProblem = (row: ShiftRow, now: number) => urgency(row, now) !== null;

/** Hay que hacer algo ya: nadie en el predio. Es lo único que pinta la fila. */
export const isCritical = (row: ShiftRow, now: number) => (urgency(row, now) ?? 9) <= 2;

export function matchesFilter(row: ShiftRow, filter: LiveFilter, now: number) {
  return filter === 'problems' ? hasProblem(row, now) : liveStage(row, now) === filter;
}

/** Lo urgente arriba; a igual urgencia, lo que termina antes (lo terminado, lo último primero). */
export function compareByUrgency(a: ShiftRow, b: ShiftRow, now: number) {
  const rank = (row: ShiftRow) => urgency(row, now) ?? 9;
  const byEnd = Date.parse(a.endsAt) - Date.parse(b.endsAt);
  const finished = liveStage(a, now) === 'finished' && liveStage(b, now) === 'finished';
  return rank(a) - rank(b) || (finished ? -byEnd : byEnd);
}

/** El sello de la fila: lo más importante que hay que saber del turno ahora. */
export function liveBadge(row: ShiftRow, now: number): { label: string; tone: StatusTone } {
  const status = effectiveStatus(row, now);
  if (status === 'in_progress' && isLate(row)) return { label: 'Tardía', tone: 'warning' };
  if (status === 'in_progress' && isLost(row)) return { label: 'Sin contacto', tone: 'warning' };
  if (status === 'in_progress' && isUnsynced(row))
    return { label: 'Sin sincronizar', tone: 'warning' };
  if (status === 'in_progress' && isOff(row)) return { label: 'Sin señal', tone: 'neutral' };
  // "No iniciado" antes de hora es lo normal: todavía es un turno programado.
  if (status === 'scheduled' && liveStage(row, now) === 'upcoming')
    return { label: 'Programado', tone: 'neutral' };
  if (status === 'scheduled') return { label: shiftLabels.scheduled, tone: 'warning' };
  return { label: shiftLabels[status], tone: shiftTones[status] };
}
