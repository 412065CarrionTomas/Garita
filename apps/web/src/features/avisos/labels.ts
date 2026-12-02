import type { NoticeKind, NoticeResolution } from '@garita/shared';

export const noticeLabels: Record<NoticeKind, string> = {
  round_missed: 'Ronda incumplida',
  shift_unsynced: 'Turno sin sincronizar',
  shift_not_started: 'Turno no iniciado',
  shift_closed_early: 'Turno cerrado antes de hora',
  shift_without_guard: 'Turno sin vigilador',
};
// Rojo = falla de cobertura, ámbar = demora, punteado = falta de datos (no es una falla comprobada).
export const noticeTone: Record<NoticeKind, 'danger' | 'warning' | 'neutral'> = {
  round_missed: 'danger',
  shift_unsynced: 'neutral',
  shift_not_started: 'warning',
  shift_closed_early: 'danger',
  shift_without_guard: 'danger',
};
export const resolutionLabels: Record<NoticeResolution, string> = {
  data_arrived: 'Llegaron los datos',
  late_start: 'Inicio tardío',
  reassigned: 'Reasignado',
  covered: 'Cubierto',
  guard_assigned: 'Vigilador asignado',
  closed_without_data: 'Cerrado sin datos',
};
/** La forma acompaña al color: la gravedad del tipo de aviso se distingue sin él. */
export const noticeMark: Record<
  'danger' | 'warning' | 'neutral',
  { shape: string; className: string; label: string }
> = {
  danger: { shape: '▲', className: 'text-danger', label: 'Grave' },
  warning: { shape: '◆', className: 'text-warning', label: 'Demora' },
  neutral: { shape: '●', className: 'text-muted-foreground', label: 'Faltan datos' },
};
