import { useState } from 'react';
import type { NoticeTone } from '@/lib/use-floating-notice';
import { NotificationSetupError, activateNotifications, notificationStatus } from './notifications';

/** Activa las notificaciones y cuenta cómo salió. Devuelve si quedaron activas. */
export function useActivateNotifications(notify: (text: string, tone?: NoticeTone) => void) {
  const [busy, setBusy] = useState(false);
  const activate = async () => {
    setBusy(true);
    try {
      await activateNotifications();
      const active = notificationStatus() === 'active';
      if (active) notify('Notificaciones activadas en este dispositivo.');
      return active;
    } catch (error) {
      notify(
        // Los errores del navegador y de Firebase vienen en inglés y con detalle técnico.
        error instanceof NotificationSetupError
          ? error.message
          : 'No pudimos activar las notificaciones en este dispositivo. Volvé a intentar.',
        'danger',
      );
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, activate };
}
