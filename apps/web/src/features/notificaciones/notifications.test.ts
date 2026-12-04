import { waitFor } from '@testing-library/react';
import { deleteToken, getMessaging, getToken, isSupported } from 'firebase/messaging';
import { env } from '@/config/env';
import { auth } from '@/lib/firebase';
import { apiDelete, apiGet, apiPost } from '@/lib/api-client';
import {
  STATUS_EVENT,
  activateNotifications,
  currentDeviceId,
  deviceLabel,
  describeStatus,
  forgetCurrentDevice,
  isInstalledPwa,
  notificationStatus,
  releasePushSubscription,
  unregisterCurrentDevice,
} from './notifications';

jest.mock('@/lib/api-client', () => ({
  apiGet: jest.fn(),
  apiPost: jest.fn(),
  apiDelete: jest.fn(),
  ApiError: class extends Error {},
}));
jest.mock('firebase/messaging', () => ({
  deleteToken: jest.fn(),
  getMessaging: jest.fn(),
  getToken: jest.fn().mockResolvedValue('token'),
  isSupported: jest.fn().mockResolvedValue(true),
}));

const DEVICE_ID_KEY = 'garita-notification-device-id';
const DEVICE_OWNER_KEY = 'garita-notification-device-owner';

beforeEach(() => {
  // Reinstala cada default: clearAllMocks dejaría colas y rechazos de un test en el siguiente.
  jest.mocked(apiGet).mockReset();
  jest.mocked(apiDelete).mockReset();
  jest.mocked(apiPost).mockReset().mockResolvedValue({ id: 'd1' });
  jest.mocked(deleteToken).mockReset();
  jest.mocked(getMessaging).mockReset();
  jest.mocked(getToken).mockReset().mockResolvedValue('token');
  jest.mocked(isSupported).mockReset().mockResolvedValue(true);
  localStorage.clear();
  env.VITE_FIREBASE_MESSAGING_SENDER_ID = 'sender';
  env.VITE_FIREBASE_VAPID_KEY = 'vapid';
});

it('no pide el token hasta que el service worker quede activado, no solo "activating"', async () => {
  // Mientras "activating" ya aparece como `active`, pero todavía no sirve para push.
  const worker = Object.assign(new EventTarget(), { state: 'activating' });
  const register = jest.fn().mockResolvedValue({ installing: null, waiting: null, active: worker });
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { register, getRegistration: jest.fn() },
  });
  Object.defineProperty(window, 'Notification', {
    configurable: true,
    value: { permission: 'granted', requestPermission: jest.fn().mockResolvedValue('granted') },
  });
  const listen = jest.spyOn(worker, 'addEventListener');
  const activation = activateNotifications();
  await waitFor(() => {
    expect(listen).toHaveBeenCalledWith('statechange', expect.any(Function));
  });
  expect(register).toHaveBeenCalled();
  expect(getToken).not.toHaveBeenCalled();
  worker.state = 'activated';
  worker.dispatchEvent(new Event('statechange'));
  await activation;
  expect(getToken).toHaveBeenCalled();
});

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Mobile Safari/537.36';
const WINDOWS_CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36';

function setUserAgent(userAgent: string, touchPoints = 0) {
  Object.defineProperty(navigator, 'userAgent', { configurable: true, value: userAgent });
  Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: touchPoints });
}
// Mock de `Notification.requestPermission`, guardado aparte para no leer el método desde la clase.
let requestPermission = jest.fn<Promise<NotificationPermission>, []>();
function setNotificationPermission(permission: NotificationPermission | 'unsupported') {
  if (permission === 'unsupported') {
    Reflect.deleteProperty(window, 'Notification');
    return;
  }
  requestPermission = jest.fn<Promise<NotificationPermission>, []>().mockResolvedValue(permission);
  Object.defineProperty(window, 'Notification', {
    configurable: true,
    value: { permission, requestPermission },
  });
}
function setServiceWorker(serviceWorker: Partial<ServiceWorkerContainer> | null) {
  if (serviceWorker === null) {
    Reflect.deleteProperty(navigator, 'serviceWorker');
    return;
  }
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: serviceWorker });
}
function setStandalone(matches: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches }),
  });
}

const storageSpies: jest.SpyInstance[] = [];
function failStorage(method: 'getItem' | 'setItem' | 'removeItem') {
  const spy = jest.spyOn(Storage.prototype, method).mockImplementation(() => {
    throw new Error('datos bloqueados');
  });
  storageSpies.push(spy);
}

const statusListeners: jest.Mock[] = [];
function listenStatus() {
  const listener = jest.fn();
  window.addEventListener(STATUS_EVENT, listener);
  statusListeners.push(listener);
  return listener;
}

afterEach(() => {
  for (const listener of statusListeners.splice(0))
    window.removeEventListener(STATUS_EVENT, listener);
  Object.assign(auth, { currentUser: null });
  Reflect.deleteProperty(navigator, 'userAgent');
  Reflect.deleteProperty(navigator, 'maxTouchPoints');
  setServiceWorker(null);
  setNotificationPermission('unsupported');
  Reflect.deleteProperty(window, 'matchMedia');
  Reflect.deleteProperty(navigator, 'standalone');
  for (const spy of storageSpies.splice(0)) spy.mockRestore();
});

describe('estado de las notificaciones en este navegador', () => {
  it('sin claves de mensajería el panel no ofrece notificaciones', () => {
    env.VITE_FIREBASE_VAPID_KEY = '';
    expect(notificationStatus()).toBe('unconfigured');
  });

  it('en iPhone sin instalar el panel pide agregarlo a la pantalla de inicio', () => {
    setUserAgent(IPHONE_UA);
    setStandalone(false);
    expect(notificationStatus()).toBe('needs-install');
  });

  it('en iPhone ya instalado el estado depende del permiso y del registro', () => {
    setUserAgent(IPHONE_UA);
    setStandalone(true);
    setServiceWorker({});
    setNotificationPermission('granted');
    expect(notificationStatus()).toBe('unregistered');
    localStorage.setItem(DEVICE_OWNER_KEY, '');
    localStorage.setItem(DEVICE_ID_KEY, 'd1');
    expect(notificationStatus()).toBe('active');
  });

  it('en un navegador sin notificaciones web o sin service worker no las admite', () => {
    setUserAgent(WINDOWS_CHROME_UA);
    setNotificationPermission('unsupported');
    expect(notificationStatus()).toBe('unsupported');
    setNotificationPermission('granted');
    setServiceWorker(null);
    expect(notificationStatus()).toBe('unsupported');
  });

  it('con permiso denegado las marca como bloqueadas y sin decidir todavía pide permiso', () => {
    setUserAgent(WINDOWS_CHROME_UA);
    setServiceWorker({});
    setNotificationPermission('denied');
    expect(notificationStatus()).toBe('blocked');
    setNotificationPermission('default');
    expect(notificationStatus()).toBe('prompt');
  });

  it('describe cada estado con un resumen y, cuando hace falta, cómo resolverlo', () => {
    expect(describeStatus('active').summary).toBe('Activadas en este dispositivo');
    expect(describeStatus('prompt').summary).toBe('Sin activar en este dispositivo');
    expect(describeStatus('unregistered').help).toMatch(/falta registrar este dispositivo/);
    expect(describeStatus('needs-install').summary).toBe('Falta instalar el panel');
    expect(describeStatus('unsupported').summary).toBe('Este navegador no las admite');
    expect(describeStatus('unconfigured').summary).toBe('No disponibles en este panel');
  });

  it('indica dónde desbloquear las notificaciones según el equipo', () => {
    setUserAgent(IPHONE_UA);
    expect(describeStatus('blocked').help).toMatch(/Ajustes/);
    setUserAgent(ANDROID_UA);
    expect(describeStatus('blocked').help).toMatch(/Permisos/);
    setUserAgent(WINDOWS_CHROME_UA);
    expect(describeStatus('blocked').help).toMatch(/ícono/);
  });

  it('reconoce el navegador y el sistema para la lista de dispositivos', () => {
    expect(deviceLabel(WINDOWS_CHROME_UA)).toBe('Chrome en Windows');
    expect(deviceLabel(ANDROID_UA)).toBe('Chrome en Android');
    expect(deviceLabel(IPHONE_UA)).toBe('Safari en iPhone');
    expect(deviceLabel(`${WINDOWS_CHROME_UA} Edg/125.0`)).toBe('Edge en Windows');
    expect(
      deviceLabel('Mozilla/5.0 (X11; Linux x86_64; rv:127.0) Gecko/20100101 Firefox/127.0'),
    ).toBe('Firefox en Linux');
    expect(
      deviceLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/125.0 OPR/110'),
    ).toBe('Opera en Mac');
    expect(deviceLabel('Algo raro sin sistema conocido')).toBe('Navegador');
  });

  it('en iPadOS, que se presenta como Mac, lo reconoce por la pantalla táctil', () => {
    const ipadUa =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15';
    setUserAgent(ipadUa, 5);
    expect(deviceLabel(ipadUa)).toBe('Safari en iPad');
    setUserAgent(ipadUa, 0);
    expect(deviceLabel(ipadUa)).toBe('Safari en Mac');
  });
});

describe('dispositivo registrado en este navegador', () => {
  it('no reconoce un registro de otra cuenta', () => {
    localStorage.setItem(DEVICE_OWNER_KEY, 'otra-cuenta');
    localStorage.setItem(DEVICE_ID_KEY, 'd1');
    Object.assign(auth, { currentUser: { uid: 'mi-cuenta' } });
    expect(currentDeviceId()).toBeNull();
    Object.assign(auth, { currentUser: { uid: 'otra-cuenta' } });
    expect(currentDeviceId()).toBe('d1');
  });

  it('acepta un registro anterior sin dueño y no lee nada si el almacenamiento falla', () => {
    localStorage.setItem(DEVICE_ID_KEY, 'viejo');
    expect(currentDeviceId()).toBe('viejo');
    failStorage('getItem');
    expect(currentDeviceId()).toBeNull();
  });

  it('olvidar el dispositivo borra el registro y avisa del cambio', () => {
    localStorage.setItem(DEVICE_OWNER_KEY, '');
    localStorage.setItem(DEVICE_ID_KEY, 'd1');
    const listener = listenStatus();
    forgetCurrentDevice();
    expect(localStorage.getItem(DEVICE_ID_KEY)).toBeNull();
    expect(localStorage.getItem(DEVICE_OWNER_KEY)).toBeNull();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('olvidar sin almacenamiento igual avisa del cambio', () => {
    failStorage('removeItem');
    const listener = listenStatus();
    forgetCurrentDevice();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('reconoce el navegador instalado en iPhone como PWA por la propiedad standalone', () => {
    Object.defineProperty(navigator, 'standalone', { configurable: true, value: true });
    expect(isInstalledPwa()).toBe(true);
    Reflect.deleteProperty(navigator, 'standalone');
    setStandalone(true);
    expect(isInstalledPwa()).toBe(true);
    setStandalone(false);
    expect(isInstalledPwa()).toBe(false);
  });

  it('desregistrar sin dispositivo no llama a la API', async () => {
    await unregisterCurrentDevice();
    expect(apiDelete).not.toHaveBeenCalled();
  });

  it('desregistrar borra el dispositivo y libera la suscripción push', async () => {
    localStorage.setItem(DEVICE_OWNER_KEY, '');
    localStorage.setItem(DEVICE_ID_KEY, 'd1');
    const unsubscribe = jest.fn().mockResolvedValue(undefined);
    const getRegistration = jest.fn().mockResolvedValue({
      pushManager: { getSubscription: jest.fn().mockResolvedValue({ unsubscribe }) },
    });
    setServiceWorker({ getRegistration });
    jest.mocked(apiDelete).mockResolvedValue({ ok: true });
    await unregisterCurrentDevice();
    expect(apiDelete).toHaveBeenCalledWith('/dispositivos/d1', expect.anything());
    expect(localStorage.getItem(DEVICE_ID_KEY)).toBeNull();
    expect(deleteToken).toHaveBeenCalled();
    expect(getRegistration).toHaveBeenCalledWith('/firebase-messaging-scope/');
    expect(unsubscribe).toHaveBeenCalled();
  });

  it('si la API no puede borrar el dispositivo, igual olvida el registro local', async () => {
    localStorage.setItem(DEVICE_OWNER_KEY, '');
    localStorage.setItem(DEVICE_ID_KEY, 'd1');
    jest.mocked(apiDelete).mockRejectedValue(new Error('sin conexión'));
    await expect(unregisterCurrentDevice()).rejects.toThrow('sin conexión');
    expect(localStorage.getItem(DEVICE_ID_KEY)).toBeNull();
  });
});

describe('pedir permiso y registrar el navegador', () => {
  function registeredWorker(state: ServiceWorkerState) {
    return Object.assign(new EventTarget(), { state }) as unknown as ServiceWorker;
  }

  it('si el usuario no concede el permiso no registra nada y avisa del estado', async () => {
    setUserAgent(WINDOWS_CHROME_UA);
    setNotificationPermission('denied');
    requestPermission.mockResolvedValue('denied');
    const listener = listenStatus();
    await activateNotifications();
    expect(getToken).not.toHaveBeenCalled();
    expect(apiPost).not.toHaveBeenCalled();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('en un navegador que no admite mensajería falla con un mensaje para el usuario', async () => {
    setUserAgent(WINDOWS_CHROME_UA);
    setNotificationPermission('granted');
    setServiceWorker({});
    requestPermission.mockResolvedValue('granted');
    jest.mocked(isSupported).mockResolvedValueOnce(false);
    await expect(activateNotifications()).rejects.toThrow(
      'Este navegador no admite notificaciones web.',
    );
    expect(apiPost).not.toHaveBeenCalled();
  });

  it('registra el dispositivo con su plataforma y recuerda su id y dueño', async () => {
    setUserAgent(IPHONE_UA);
    setNotificationPermission('granted');
    const worker = registeredWorker('activated');
    const register = jest.fn().mockResolvedValue({ active: worker });
    setServiceWorker({ register });
    requestPermission.mockResolvedValue('granted');
    Object.assign(auth, { currentUser: { uid: 'mi-cuenta' } });
    await activateNotifications();
    expect(register).toHaveBeenCalledWith('/firebase-messaging-sw.js', {
      scope: '/firebase-messaging-scope/',
    });
    expect(apiPost).toHaveBeenCalledWith(
      '/dispositivos',
      { token: 'token', kind: 'web', platform: 'ios', label: 'Safari en iPhone' },
      expect.anything(),
      expect.anything(),
    );
    expect(localStorage.getItem(DEVICE_ID_KEY)).toBe('d1');
    expect(localStorage.getItem(DEVICE_OWNER_KEY)).toBe('mi-cuenta');
  });

  it('en Android lo registra como tal y sin esperar si el worker ya está activo', async () => {
    setUserAgent(ANDROID_UA);
    setNotificationPermission('granted');
    setServiceWorker({
      register: jest.fn().mockResolvedValue({ active: registeredWorker('activated') }),
    });
    requestPermission.mockResolvedValue('granted');
    await activateNotifications();
    expect(apiPost).toHaveBeenCalledWith(
      '/dispositivos',
      expect.objectContaining({ platform: 'android' }),
      expect.anything(),
      expect.anything(),
    );
  });

  it('si el service worker queda redundante avisa que no se pudo preparar', async () => {
    setUserAgent(WINDOWS_CHROME_UA);
    setNotificationPermission('granted');
    const worker = registeredWorker('installing');
    setServiceWorker({
      register: jest.fn().mockResolvedValue({ installing: worker }),
    });
    requestPermission.mockResolvedValue('granted');
    const listen = jest.spyOn(worker, 'addEventListener');
    const activation = activateNotifications();
    await waitFor(() => {
      expect(listen).toHaveBeenCalledWith('statechange', expect.any(Function));
    });
    Object.defineProperty(worker, 'state', { value: 'redundant' });
    worker.dispatchEvent(new Event('statechange'));
    await expect(activation).rejects.toThrow('No pudimos preparar las notificaciones.');
    expect(getToken).not.toHaveBeenCalled();
  });

  it('sin service worker que esperar pide el token igual', async () => {
    setUserAgent(WINDOWS_CHROME_UA);
    setNotificationPermission('granted');
    setServiceWorker({ register: jest.fn().mockResolvedValue({}) });
    requestPermission.mockResolvedValue('granted');
    await activateNotifications();
    expect(getToken).toHaveBeenCalled();
  });

  it('si la API rechaza el registro no guarda nada local', async () => {
    setUserAgent(WINDOWS_CHROME_UA);
    setNotificationPermission('granted');
    setServiceWorker({
      register: jest.fn().mockResolvedValue({ active: registeredWorker('activated') }),
    });
    requestPermission.mockResolvedValue('granted');
    jest.mocked(apiPost).mockRejectedValueOnce(new Error('cupo lleno'));
    await expect(activateNotifications()).rejects.toThrow('cupo lleno');
    expect(localStorage.getItem(DEVICE_ID_KEY)).toBeNull();
  });

  it('si el almacenamiento local está bloqueado el registro igual cuenta como hecho', async () => {
    setUserAgent(WINDOWS_CHROME_UA);
    setNotificationPermission('granted');
    setServiceWorker({
      register: jest.fn().mockResolvedValue({ active: registeredWorker('activated') }),
    });
    requestPermission.mockResolvedValue('granted');
    failStorage('setItem');
    const listener = listenStatus();
    await activateNotifications();
    expect(apiPost).toHaveBeenCalled();
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe('liberar la suscripción push', () => {
  it('sin claves de mensajería no toca Firebase', async () => {
    env.VITE_FIREBASE_VAPID_KEY = '';
    await releasePushSubscription();
    expect(deleteToken).not.toHaveBeenCalled();
  });

  it('en un navegador sin mensajería no hace nada', async () => {
    jest.mocked(isSupported).mockResolvedValueOnce(false);
    await releasePushSubscription();
    expect(deleteToken).not.toHaveBeenCalled();
  });

  it('borra el token y corta la suscripción push', async () => {
    const unsubscribe = jest.fn().mockResolvedValue(undefined);
    setServiceWorker({
      getRegistration: jest.fn().mockResolvedValue({
        pushManager: { getSubscription: jest.fn().mockResolvedValue({ unsubscribe }) },
      }),
    });
    await releasePushSubscription();
    expect(deleteToken).toHaveBeenCalled();
    expect(unsubscribe).toHaveBeenCalled();
  });

  it('si no hay registro del service worker no falla', async () => {
    setServiceWorker({ getRegistration: jest.fn().mockResolvedValue(undefined) });
    await expect(releasePushSubscription()).resolves.toBeUndefined();
    expect(deleteToken).toHaveBeenCalled();
  });

  it('si borrar el token falla, igual corta la suscripción y no lanza error', async () => {
    const unsubscribe = jest.fn().mockResolvedValue(undefined);
    jest.mocked(deleteToken).mockRejectedValueOnce(new Error('FCM caído'));
    setServiceWorker({
      getRegistration: jest.fn().mockResolvedValue({
        pushManager: { getSubscription: jest.fn().mockResolvedValue({ unsubscribe }) },
      }),
    });
    await expect(releasePushSubscription()).resolves.toBeUndefined();
    expect(unsubscribe).toHaveBeenCalled();
  });
});
