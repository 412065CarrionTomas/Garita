import { useSyncExternalStore } from 'react';
import { STATUS_EVENT, notificationStatus } from './notifications';

/** El permiso se puede cambiar desde el navegador, otra pestaña o el sistema: se escuchan todos. */
function subscribe(onChange: () => void) {
  let permission: PermissionStatus | undefined;
  let stopped = false;
  window.addEventListener(STATUS_EVENT, onChange);
  window.addEventListener('focus', onChange);
  window.addEventListener('storage', onChange);
  document.addEventListener('visibilitychange', onChange);
  if ('permissions' in navigator)
    navigator.permissions.query({ name: 'notifications' }).then(
      (result) => {
        if (stopped) return;
        permission = result;
        result.addEventListener('change', onChange);
      },
      () => {
        // Sin aviso del navegador alcanza con mirar al volver a la pestaña.
      },
    );
  return () => {
    stopped = true;
    window.removeEventListener(STATUS_EVENT, onChange);
    window.removeEventListener('focus', onChange);
    window.removeEventListener('storage', onChange);
    document.removeEventListener('visibilitychange', onChange);
    permission?.removeEventListener('change', onChange);
  };
}

/** Estado de las notificaciones en este dispositivo: el mismo para la campana, el menú y la pantalla. */
export const useNotificationStatus = () => useSyncExternalStore(subscribe, notificationStatus);
