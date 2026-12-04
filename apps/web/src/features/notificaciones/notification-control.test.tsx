import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { isSupported } from 'firebase/messaging';
import { env } from '@/config/env';
import { apiPost } from '@/lib/api-client';
import { NotificationControl } from './notification-control';
import { deviceLabel } from './notifications';

jest.mock('firebase/messaging', () => ({
  getMessaging: jest.fn(),
  getToken: jest.fn().mockResolvedValue('token-nuevo'),
  isSupported: jest.fn().mockResolvedValue(true),
}));
jest.mock('@/lib/api-client', () => ({ apiPost: jest.fn(), apiDelete: jest.fn() }));

const originalUserAgent = navigator.userAgent;
const setUserAgent = (value: string) => {
  Object.defineProperty(navigator, 'userAgent', { configurable: true, value });
};
const setPermission = (permission: NotificationPermission, requestPermission = jest.fn()) => {
  Object.defineProperty(window, 'Notification', {
    configurable: true,
    value: { permission, requestPermission },
  });
};

beforeEach(() => {
  jest.mocked(apiPost).mockReset();
  jest.mocked(isSupported).mockReset().mockResolvedValue(true);
  localStorage.clear();
  env.VITE_FIREBASE_MESSAGING_SENDER_ID = 'sender';
  env.VITE_FIREBASE_VAPID_KEY = 'vapid';
  setUserAgent(originalUserAgent);
  window.matchMedia = jest.fn().mockReturnValue({ matches: false }) as typeof window.matchMedia;
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: {} });
  setPermission('default');
});

afterEach(() => {
  window.history.replaceState({}, '', '/');
});

it('sin configuración o ya activas, no muestra la campana', () => {
  env.VITE_FIREBASE_VAPID_KEY = '';
  const { unmount } = render(<NotificationControl />);
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  unmount();
  env.VITE_FIREBASE_VAPID_KEY = 'vapid';
  setPermission('granted');
  localStorage.setItem('garita-notification-device-id', 'd1');
  render(<NotificationControl />);
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});

it('explica cómo instalar el panel en iPhone antes de pedir permiso', async () => {
  const user = userEvent.setup();
  setUserAgent('iPhone');
  render(<NotificationControl />);
  await user.click(screen.getByRole('button', { name: /falta instalar el panel/ }));
  expect(screen.getByRole('dialog')).toHaveTextContent('agregá el panel a la pantalla de inicio');
});

it('bloqueadas: explica solo este equipo y el globo se cierra', async () => {
  const user = userEvent.setup();
  setPermission('denied');
  render(<NotificationControl />);
  await user.click(screen.getByRole('button', { name: /bloqueadas/ }));
  const help = screen.getByRole('dialog');
  expect(help).toHaveTextContent('a la izquierda de la dirección');
  expect(help).not.toHaveTextContent('Ajustes');
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: /bloqueadas/ }));
  await user.click(screen.getByRole('button', { name: 'Cerrar' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

it('si el permiso cambia en el navegador, el globo y la campana se van solos', async () => {
  const user = userEvent.setup();
  setPermission('denied');
  render(<NotificationControl />);
  await user.click(screen.getByRole('button', { name: /bloqueadas/ }));
  setPermission('granted');
  localStorage.setItem('garita-notification-device-id', 'd1');
  act(() => {
    window.dispatchEvent(new Event('focus'));
  });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});

it('si se rechaza el permiso al pedirlo, muestra cómo permitirlas', async () => {
  const user = userEvent.setup();
  const request = jest.fn(() => {
    setPermission('denied');
    return Promise.resolve('denied');
  });
  setPermission('default', request);
  render(<NotificationControl />);
  await user.click(screen.getByRole('button', { name: 'Activar notificaciones' }));
  expect(request).toHaveBeenCalledTimes(1);
  await waitFor(() => {
    expect(screen.getByRole('dialog')).toHaveTextContent('elegí Permitir');
  });
});

it.each([
  ['Mozilla/5.0 (Windows NT 10.0) Chrome/150.0 Safari/537.36', 'Chrome en Windows'],
  ['Mozilla/5.0 (Windows NT 10.0) Chrome/150.0 Safari/537.36 Edg/150.0', 'Edge en Windows'],
  ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1', 'Safari en iPhone'],
  ['Mozilla/5.0 (Linux; Android 15) Chrome/150.0 Safari/537.36', 'Chrome en Android'],
  [
    'Mozilla/5.0 (Linux; Android 15) Chrome/150.0 Mobile Safari/537.36 EdgA/150.0',
    'Edge en Android',
  ],
  [
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148 EdgiOS/150.0',
    'Edge en iPhone',
  ],
  [
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148 FxiOS/150.0',
    'Firefox en iPhone',
  ],
])('reconoce el equipo para la lista de dispositivos (%s)', (userAgent, label) => {
  expect(deviceLabel(userAgent)).toBe(label);
});

it('un iPad con el modo de escritorio se reconoce como iPad', () => {
  Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 5 });
  try {
    expect(
      deviceLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/18.0 Safari/605.1.15'),
    ).toBe('Safari en iPad');
  } finally {
    Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 0 });
  }
});

it('en su propia pantalla no repite la campana', () => {
  setPermission('denied');
  window.history.pushState({}, '', '/preferencias');
  render(<NotificationControl />);
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});

it('si falla el registro no muestra el error técnico del navegador', async () => {
  const user = userEvent.setup();
  setPermission(
    'default',
    jest.fn(() => Promise.reject(new Error('Failed to register a ServiceWorker'))),
  );
  render(<NotificationControl />);
  await user.click(screen.getByRole('button', { name: 'Activar notificaciones' }));
  expect(await screen.findByText(/No pudimos activar las notificaciones/)).toBeInTheDocument();
  expect(screen.queryByText(/ServiceWorker/)).not.toBeInTheDocument();
});

it('si se descarta el permiso, la ayuda no se abre sola cuando después queda bloqueado', async () => {
  const user = userEvent.setup();
  setPermission(
    'default',
    jest.fn(() => Promise.resolve('default')),
  );
  render(<NotificationControl />);
  await user.click(screen.getByRole('button', { name: 'Activar notificaciones' }));
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Activar notificaciones' })).toBeEnabled();
  });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  setPermission('denied');
  act(() => {
    window.dispatchEvent(new Event('focus'));
  });
  expect(await screen.findByRole('button', { name: /bloqueadas/ })).toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

it('en una Mac con pantalla táctil (iPad en modo escritorio) pide instalar el panel como en iPad', () => {
  setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/18.0 Safari/605.1.15');
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' });
  Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 5 });
  try {
    render(<NotificationControl />);
    expect(screen.getByRole('button', { name: /falta instalar el panel/ })).toBeInTheDocument();
  } finally {
    Object.defineProperty(navigator, 'platform', { configurable: true, value: '' });
    Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 0 });
  }
});

it('una Mac sin pantalla táctil no se trata como iPad', () => {
  setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/18.0 Safari/605.1.15');
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' });
  Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 0 });
  try {
    render(<NotificationControl />);
    expect(screen.getByRole('button', { name: 'Activar notificaciones' })).toBeInTheDocument();
  } finally {
    Object.defineProperty(navigator, 'platform', { configurable: true, value: '' });
  }
});

it('en la barra de pantalla angosta (variante sheet) la campana trae su texto', () => {
  setPermission('default');
  const { unmount } = render(<NotificationControl variant="sheet" />);
  expect(screen.getByRole('button', { name: 'Activar notificaciones' })).toHaveTextContent(
    'Activar notificaciones',
  );
  unmount();
  setPermission('denied');
  render(<NotificationControl variant="sheet" />);
  expect(screen.getByRole('button', { name: /bloqueadas/ })).toHaveTextContent(
    'Bloqueadas en este dispositivo',
  );
});

it('al cambiar de pantalla, la ayuda abierta se cierra y la campana sigue', async () => {
  const user = userEvent.setup();
  setPermission('denied');
  const { rerender } = render(<NotificationControl />);
  await user.click(screen.getByRole('button', { name: /bloqueadas/ }));
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  window.history.pushState({}, '', '/avisos');
  rerender(<NotificationControl />);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: /bloqueadas/ })).toBeInTheDocument();
});

it('al activar, avisa y la campana se va', async () => {
  const user = userEvent.setup();
  jest.mocked(apiPost).mockResolvedValue({
    id: 'd9',
    kind: 'web',
    platform: 'web',
    label: 'Chrome en Windows',
    createdAt: '2030-01-01T10:00:00Z',
    lastSeenAt: '2030-01-02T10:00:00Z',
  });
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { register: jest.fn().mockResolvedValue({ active: { state: 'activated' } }) },
  });
  setPermission(
    'default',
    jest.fn(() => {
      setPermission('granted');
      return Promise.resolve('granted');
    }),
  );
  render(<NotificationControl />);
  await user.click(screen.getByRole('button', { name: 'Activar notificaciones' }));
  expect(
    await screen.findByText('Notificaciones activadas en este dispositivo.'),
  ).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Activar notificaciones' })).not.toBeInTheDocument();
  expect(localStorage.getItem('garita-notification-device-id')).toBe('d9');
});

it('si el navegador no admite notificaciones web, lo dice en el aviso', async () => {
  const user = userEvent.setup();
  jest.mocked(isSupported).mockResolvedValueOnce(false);
  const register = jest.fn();
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { register } });
  setPermission(
    'default',
    jest.fn(() => {
      setPermission('granted');
      return Promise.resolve('granted');
    }),
  );
  render(<NotificationControl />);
  await user.click(screen.getByRole('button', { name: 'Activar notificaciones' }));
  expect(
    await screen.findByText('Este navegador no admite notificaciones web.'),
  ).toBeInTheDocument();
  expect(register).not.toHaveBeenCalled();
});
