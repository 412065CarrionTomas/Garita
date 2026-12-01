import { getToken } from 'firebase/messaging';
import { env } from '@/config/env';
import { apiPost } from '@/lib/api-client';
import { activateNotifications } from './notifications';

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

beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
  env.VITE_FIREBASE_MESSAGING_SENDER_ID = 'sender';
  env.VITE_FIREBASE_VAPID_KEY = 'vapid';
  jest.mocked(apiPost).mockResolvedValue({ id: 'd1' });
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
  const activation = activateNotifications();
  await new Promise((resolve) => {
    setTimeout(resolve, 20);
  });
  expect(register).toHaveBeenCalled();
  expect(getToken).not.toHaveBeenCalled();
  worker.state = 'activated';
  worker.dispatchEvent(new Event('statechange'));
  await activation;
  expect(getToken).toHaveBeenCalled();
});
