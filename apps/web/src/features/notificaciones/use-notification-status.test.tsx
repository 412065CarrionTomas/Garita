import { act, renderHook } from '@testing-library/react';
import { env } from '@/config/env';
import { useNotificationStatus } from './use-notification-status';

const setPermission = (permission: NotificationPermission) => {
  Object.defineProperty(window, 'Notification', {
    configurable: true,
    value: { permission, requestPermission: jest.fn() },
  });
};
const setPermissionsApi = (query: jest.Mock) => {
  Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query } });
};

const { VITE_FIREBASE_MESSAGING_SENDER_ID, VITE_FIREBASE_VAPID_KEY } = env;
beforeEach(() => {
  localStorage.clear();
  Object.assign(env, {
    VITE_FIREBASE_MESSAGING_SENDER_ID: 'sender',
    VITE_FIREBASE_VAPID_KEY: 'vapid',
  });
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: {} });
  Object.defineProperty(navigator, 'userAgent', {
    configurable: true,
    value: 'Mozilla/5.0 (Windows NT 10.0) Chrome/150.0 Safari/537.36',
  });
  setPermission('default');
});
afterEach(() => {
  Object.assign(env, {
    VITE_FIREBASE_MESSAGING_SENDER_ID,
    VITE_FIREBASE_VAPID_KEY,
  });
  Reflect.deleteProperty(navigator, 'permissions');
});

it('si el navegador avisa del cambio de permiso, el estado se actualiza solo y se deja de escuchar al salir', async () => {
  const status = Object.assign(new EventTarget(), { state: 'prompt' });
  const query = jest.fn().mockResolvedValue(status);
  setPermissionsApi(query);
  const removeListener = jest.spyOn(status, 'removeEventListener');
  const { result, unmount } = renderHook(() => useNotificationStatus());
  expect(result.current).toBe('prompt');
  expect(query).toHaveBeenCalledWith({ name: 'notifications' });
  await act(async () => {
    await Promise.resolve();
  });
  setPermission('denied');
  act(() => {
    status.dispatchEvent(new Event('change'));
  });
  expect(result.current).toBe('blocked');
  unmount();
  expect(removeListener).toHaveBeenCalledWith('change', expect.any(Function));
});

it('sin aviso del navegador, igual se actualiza al volver a la pestaña', async () => {
  setPermissionsApi(jest.fn().mockRejectedValue(new Error('sin permisos')));
  const { result } = renderHook(() => useNotificationStatus());
  expect(result.current).toBe('prompt');
  await act(async () => {
    await Promise.resolve();
  });
  setPermission('denied');
  act(() => {
    window.dispatchEvent(new Event('focus'));
  });
  expect(result.current).toBe('blocked');
});

it('si se desmonta antes de que responda el navegador, no queda suscrito al aviso', async () => {
  const status = new EventTarget();
  const subscribe = jest.spyOn(status, 'addEventListener');
  let answer: (value: PermissionStatus) => void = () => undefined;
  const query = jest.fn(
    () =>
      new Promise<PermissionStatus>((resolve) => {
        answer = resolve;
      }),
  );
  setPermissionsApi(query);
  const { unmount } = renderHook(() => useNotificationStatus());
  expect(query).toHaveBeenCalledWith({ name: 'notifications' });
  unmount();
  await act(async () => {
    answer(status as unknown as PermissionStatus);
    await Promise.resolve();
  });
  expect(subscribe).not.toHaveBeenCalled();
});
