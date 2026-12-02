import { z } from 'zod';
import { deviceSchema, registerDeviceRequestSchema } from '@garita/shared';
import { env } from '@/config/env';
import { apiDelete, apiPost } from '@/lib/api-client';
import { auth } from '@/lib/firebase';

const deletedSchema = z.object({ ok: z.literal(true) });
const DEVICE_ID_KEY = 'garita-notification-device-id';
/** Cuenta (uid de Firebase) que registró el navegador: otra que entre no hereda ese registro. */
const DEVICE_OWNER_KEY = 'garita-notification-device-owner';
/** Alcance del service worker de notificaciones: no el de la PWA. */
const FCM_SCOPE = '/firebase-messaging-scope/';

/** Avisa a quien muestra el estado que cambió por una acción del panel (no del navegador). */
export const STATUS_EVENT = 'garita:notificaciones';
const statusChanged = () => {
  window.dispatchEvent(new Event(STATUS_EVENT));
};

export function isAppleMobile(): boolean {
  return (
    /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

export function isInstalledPwa(): boolean {
  const standalone = navigator as Navigator & { standalone?: boolean };
  return standalone.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
}

/** Id con que este navegador quedó registrado; null si no lo está, no se puede leer o es de otra cuenta. */
export function currentDeviceId(): string | null {
  try {
    const owner = localStorage.getItem(DEVICE_OWNER_KEY);
    // Un registro sin dueño (anterior a este control) se acepta como antes.
    if (owner && owner !== auth.currentUser?.uid) return null;
    return localStorage.getItem(DEVICE_ID_KEY);
  } catch {
    return null;
  }
}

/** Olvida el registro de este navegador (se quitó desde otro equipo o desde la lista). */
export function forgetCurrentDevice() {
  try {
    localStorage.removeItem(DEVICE_ID_KEY);
    localStorage.removeItem(DEVICE_OWNER_KEY);
  } catch {
    // Sin almacenamiento no había nada guardado.
  }
  statusChanged();
}

export type NotificationStatus =
  | 'unconfigured'
  | 'needs-install'
  | 'unsupported'
  | 'blocked'
  | 'prompt'
  | 'unregistered'
  | 'active';

export function notificationStatus(): NotificationStatus {
  if (!env.VITE_FIREBASE_MESSAGING_SENDER_ID || !env.VITE_FIREBASE_VAPID_KEY) return 'unconfigured';
  if (isAppleMobile() && !isInstalledPwa()) return 'needs-install';
  if (!('Notification' in window) || !('serviceWorker' in navigator)) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  if (Notification.permission !== 'granted') return 'prompt';
  return currentDeviceId() ? 'active' : 'unregistered';
}

/** Cómo desbloquearlas en este equipo, no en todos. */
function blockedHelp() {
  if (isAppleMobile())
    return 'Las rechazaste. Abrí Ajustes, entrá a Notificaciones, elegí Garita y permitilas.';
  if (/Android/i.test(navigator.userAgent))
    return 'Las rechazaste. Tocá el ícono que está a la izquierda de la dirección, entrá a Permisos, elegí Notificaciones y permitilas.';
  return 'Las rechazaste. Hacé clic en el ícono que está a la izquierda de la dirección, buscá Notificaciones y elegí Permitir.';
}

/** Qué decir de cada estado: `summary` en el menú, `help` para poder resolverlo. */
export function describeStatus(status: NotificationStatus): { summary: string; help: string } {
  switch (status) {
    case 'active':
      return {
        summary: 'Activadas en este dispositivo',
        help: 'Te llegan los avisos aunque el panel esté cerrado.',
      };
    case 'prompt':
      return {
        summary: 'Sin activar en este dispositivo',
        help: 'Activalas para enterarte de un pánico aunque el panel esté cerrado. El navegador te va a pedir permiso.',
      };
    case 'unregistered':
      return {
        summary: 'Sin activar en este dispositivo',
        help: 'El navegador ya las permite: falta registrar este dispositivo para que te lleguen.',
      };
    case 'blocked':
      return { summary: 'Bloqueadas en este dispositivo', help: blockedHelp() };
    case 'needs-install':
      return {
        summary: 'Falta instalar el panel',
        help: 'En iPhone y iPad (iOS 16.4 o posterior) primero agregá el panel a la pantalla de inicio: tocá Compartir, elegí “Agregar a inicio” y abrilo desde ahí.',
      };
    case 'unsupported':
      return {
        summary: 'Este navegador no las admite',
        help: 'Este navegador no admite notificaciones web. Probá con Chrome, Edge o Firefox actualizados.',
      };
    case 'unconfigured':
      return {
        summary: 'No disponibles en este panel',
        help: 'Este panel no tiene configuradas las notificaciones. Los avisos se ven igual dentro del panel.',
      };
  }
}

const BROWSERS: [RegExp, string][] = [
  // Edge en Android (EdgA/) y en iPhone (EdgiOS/); Firefox en iPhone (FxiOS/).
  [/Edg(A|iOS)?\//, 'Edge'],
  [/OPR\//, 'Opera'],
  [/Firefox\/|FxiOS\//, 'Firefox'],
  [/Chrome\/|CriOS\//, 'Chrome'],
  [/Safari\//, 'Safari'],
];
// El orden importa: un iPhone también dice "Mac OS X" y un Android también dice "Linux".
const SYSTEMS: [RegExp, string][] = [
  [/Android/i, 'Android'],
  [/iPhone|iPod/, 'iPhone'],
  [/iPad/, 'iPad'],
  [/Windows/, 'Windows'],
  [/Mac OS X/, 'Mac'],
  [/Linux/, 'Linux'],
];

/** Nombre con que se reconoce este equipo en la lista de dispositivos, ej. "Chrome en Windows". */
export function deviceLabel(userAgent = navigator.userAgent): string {
  const find = (list: [RegExp, string][]) => list.find(([test]) => test.test(userAgent))?.[1];
  // iPadOS 13+ se presenta como Mac: lo delata la pantalla táctil.
  const ipad = userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1;
  const system = ipad ? 'iPad' : find(SYSTEMS);
  const browser = find(BROWSERS) ?? 'Navegador';
  return system ? `${browser} en ${system}` : browser;
}

/** Un problema que el usuario puede entender; cualquier otro no se muestra tal cual. */
export class NotificationSetupError extends Error {}

/** getToken falla mientras el service worker se instala: espera a que quede activo. */
function whenActive(registration: ServiceWorkerRegistration): Promise<void> {
  // `active` ya existe mientras el worker está "activating": hay que esperar a "activated".
  if (registration.active?.state === 'activated') return Promise.resolve();
  const worker = registration.installing ?? registration.waiting ?? registration.active;
  if (!worker) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const settle = () => {
      if (worker.state !== 'activated' && worker.state !== 'redundant') return;
      worker.removeEventListener('statechange', settle);
      if (worker.state === 'activated') resolve();
      else
        reject(
          new NotificationSetupError('No pudimos preparar las notificaciones. Volvé a intentar.'),
        );
    };
    worker.addEventListener('statechange', settle);
    settle();
  });
}

/** Corta la suscripción push del service worker de notificaciones (tras recargar, deleteToken no lo encuentra). */
async function unsubscribePush(): Promise<void> {
  const registration = await navigator.serviceWorker.getRegistration(FCM_SCOPE);
  const subscription = await registration?.pushManager.getSubscription();
  await subscription?.unsubscribe();
}

/** Pide permiso (si falta) y registra este navegador. Solo en `prompt` y `unregistered`. */
export async function activateNotifications(): Promise<void> {
  // Se pide antes de cargar nada: el navegador exige que sea en el mismo gesto del usuario.
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    statusChanged();
    return;
  }
  const { getMessaging, getToken, isSupported } = await import('firebase/messaging');
  if (!(await isSupported()))
    throw new NotificationSetupError('Este navegador no admite notificaciones web.');
  const registration = await navigator.serviceWorker.register('/firebase-messaging-sw.js', {
    scope: FCM_SCOPE,
  });
  await whenActive(registration);
  const token = await getToken(getMessaging(auth.app), {
    vapidKey: env.VITE_FIREBASE_VAPID_KEY,
    serviceWorkerRegistration: registration,
  });
  const platform = /Android/i.test(navigator.userAgent)
    ? 'android'
    : isAppleMobile()
      ? 'ios'
      : 'web';
  const device = await apiPost(
    '/dispositivos',
    { token, kind: 'web', platform, label: deviceLabel() },
    registerDeviceRequestSchema,
    deviceSchema,
  );
  try {
    localStorage.setItem(DEVICE_OWNER_KEY, auth.currentUser?.uid ?? '');
    localStorage.setItem(DEVICE_ID_KEY, device.id);
  } catch {
    // El backend aún controla la vida útil si el almacenamiento local está bloqueado.
  }
  statusChanged();
}

/** Quita el token y la suscripción push de este navegador. Si falla, FCM invalida el token solo. */
export async function releasePushSubscription(): Promise<void> {
  if (!env.VITE_FIREBASE_MESSAGING_SENDER_ID || !env.VITE_FIREBASE_VAPID_KEY) return;
  try {
    const { deleteToken, getMessaging, isSupported } = await import('firebase/messaging');
    if (await isSupported()) {
      try {
        await deleteToken(getMessaging(auth.app));
      } finally {
        await unsubscribePush();
      }
    }
  } catch {
    // El dispositivo ya se eliminó de la API; un token local fallido quedará inválido en FCM.
  }
}

export async function unregisterCurrentDevice(): Promise<void> {
  const id = currentDeviceId();
  if (!id) return;
  try {
    await apiDelete(`/dispositivos/${encodeURIComponent(id)}`, deletedSchema);
  } finally {
    forgetCurrentDevice();
    await releasePushSubscription();
  }
}
