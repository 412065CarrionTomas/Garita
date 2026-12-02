import type { Tone } from '@/ui';
import type { ScanActionResult } from './scan-action';

/** Éxito en verde, demora en ámbar, repetido en azul; lo rechazado o fallido, en rojo. */
export function resultTone(status: ScanActionResult['status']): Tone {
  if (status === 'counted') return 'success';
  if (status === 'out_of_window' || status === 'too_soon') return 'warning';
  if (status === 'already_recorded') return 'info';
  return 'danger';
}
