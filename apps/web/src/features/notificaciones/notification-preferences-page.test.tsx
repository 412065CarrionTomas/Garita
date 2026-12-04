import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { deleteToken, isSupported } from 'firebase/messaging';
import { env } from '@/config/env';
import { apiDelete, apiGet, apiPost, apiPut } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import { NotificationPreferencesPage } from './notification-preferences-page';

jest.mock('firebase/messaging', () => ({
  deleteToken: jest.fn().mockResolvedValue(true),
  getMessaging: jest.fn(),
  getToken: jest.fn().mockResolvedValue('token-nuevo'),
  isSupported: jest.fn().mockResolvedValue(true),
}));
jest.mock('@/lib/api-client', () => ({
  apiGet: jest.fn(),
  apiPut: jest.fn(),
  apiPost: jest.fn(),
  apiDelete: jest.fn(),
  ApiError: class extends Error {},
}));

const DEVICE_ID_KEY = 'garita-notification-device-id';
const device = (overrides: Record<string, unknown>) => ({
  kind: 'web',
  platform: 'web',
  label: 'Chrome en Windows',
  createdAt: '2030-01-01T10:00:00Z',
  lastSeenAt: '2030-01-02T10:00:00Z',
  ...overrides,
});
const windowsPc = device({ id: 'd1' });
const androidPhone = device({ id: 'd2', platform: 'android', label: null });
const preferences = { shift_not_started: true };

const setPermission = (permission: NotificationPermission, requestPermission = jest.fn()) => {
  Object.defineProperty(window, 'Notification', {
    configurable: true,
    value: { permission, requestPermission },
  });
};

/** Respuestas de la API del usuario; `devices` y `prefs` se pueden cambiar por test. */
function mockApi({
  devices = [windowsPc],
  prefs = preferences,
}: {
  devices?: unknown[];
  prefs?: unknown;
} = {}) {
  jest
    .mocked(apiGet)
    .mockImplementation((path) => Promise.resolve(path === '/dispositivos' ? devices : prefs));
}

function renderPage() {
  return renderWithQueryClient(
    <MemoryRouter>
      <NotificationPreferencesPage />
    </MemoryRouter>,
  );
}

const { VITE_FIREBASE_MESSAGING_SENDER_ID, VITE_FIREBASE_VAPID_KEY } = env;
beforeEach(() => {
  // Reinstala cada default: clearAllMocks dejaría colas y rechazos de un test en el siguiente.
  jest.mocked(apiPut).mockReset();
  jest.mocked(apiGet).mockReset();
  jest.mocked(apiPost).mockReset();
  jest.mocked(apiDelete).mockReset();
  jest.mocked(deleteToken).mockReset().mockResolvedValue(true);
  jest.mocked(isSupported).mockReset().mockResolvedValue(true);
  localStorage.clear();
  Object.assign(env, {
    VITE_FIREBASE_MESSAGING_SENDER_ID: 'sender',
    VITE_FIREBASE_VAPID_KEY: 'vapid',
  });
  // Sin registro de service worker: la baja de este equipo no tiene nada que cortar.
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { getRegistration: jest.fn().mockResolvedValue(undefined) },
  });
  Object.defineProperty(navigator, 'userAgent', {
    configurable: true,
    value: 'Mozilla/5.0 (Windows NT 10.0) Chrome/150.0 Safari/537.36',
  });
  setPermission('granted');
  localStorage.setItem(DEVICE_ID_KEY, 'd1');
  mockApi();
});
afterEach(() => {
  Object.assign(env, {
    VITE_FIREBASE_MESSAGING_SENDER_ID,
    VITE_FIREBASE_VAPID_KEY,
  });
});

it('lista qué notificaciones llegan, con las obligatorias y el interruptor del turno no iniciado', async () => {
  renderPage();
  const table = await screen.findByRole('table', { name: 'Qué te notificamos' });
  expect(within(table).getByText('Alerta de pánico')).toBeInTheDocument();
  expect(within(table).getAllByText('Obligatoria')).toHaveLength(7);
  expect(
    within(table).getByRole('switch', { name: 'Notificarme los turnos no iniciados' }),
  ).toBeChecked();
  expect(within(table).getByText('Activada')).toBeInTheDocument();
});

it('cambiar el interruptor guarda la preferencia y lo confirma', async () => {
  const user = userEvent.setup();
  jest.mocked(apiPut).mockImplementation((_path, input) => Promise.resolve(input));
  renderPage();
  await user.click(
    await screen.findByRole('switch', { name: 'Notificarme los turnos no iniciados' }),
  );
  expect(await screen.findByText('Silenciaste los turnos no iniciados.')).toBeInTheDocument();
  expect(apiPut).toHaveBeenCalledWith(
    '/mis-preferencias/notificaciones',
    { shift_not_started: false },
    expect.anything(),
    expect.anything(),
  );
  await user.click(screen.getByRole('switch', { name: 'Notificarme los turnos no iniciados' }));
  expect(
    await screen.findByText('Te vamos a notificar los turnos no iniciados.'),
  ).toBeInTheDocument();
});

it('si no se puede guardar la preferencia, lo dice', async () => {
  const user = userEvent.setup();
  jest.mocked(apiPut).mockRejectedValue(new Error('sin red'));
  renderPage();
  await user.click(
    await screen.findByRole('switch', { name: 'Notificarme los turnos no iniciados' }),
  );
  expect(
    await screen.findByText('No pudimos guardar la preferencia. Volvé a intentar.'),
  ).toBeInTheDocument();
});

it('mientras cargan, avisa; si fallan las preferencias, reintenta', async () => {
  const user = userEvent.setup();
  jest
    .mocked(apiGet)
    .mockImplementation((path) =>
      path === '/dispositivos' ? Promise.resolve([windowsPc]) : new Promise(() => undefined),
    );
  const { unmount } = renderPage();
  expect(screen.getByText('Cargando preferencias…')).toBeInTheDocument();
  unmount();
  let fail = true;
  jest.mocked(apiGet).mockImplementation((path) => {
    if (path === '/dispositivos') return Promise.resolve([windowsPc]);
    return fail ? Promise.reject(new Error('sin red')) : Promise.resolve(preferences);
  });
  renderPage();
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('No pudimos cargar tus preferencias.');
  fail = false;
  await user.click(within(alert).getByRole('button', { name: 'Reintentar' }));
  expect(
    await screen.findByRole('switch', { name: 'Notificarme los turnos no iniciados' }),
  ).toBeInTheDocument();
});

it('en este equipo lo activado se ve como tal y no ofrece activar de nuevo', async () => {
  renderPage();
  expect(await screen.findByText('Activadas en este dispositivo')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Activar notificaciones' })).not.toBeInTheDocument();
  const devices = await screen.findByRole('table', { name: 'Tus dispositivos' });
  expect(within(devices).getByText('Este dispositivo')).toBeInTheDocument();
});

it('bloqueadas en este equipo, lo explica y no ofrece el botón de activar', async () => {
  setPermission('denied');
  renderPage();
  expect(
    await screen.findByText('Acá no te llega ninguna, ni siquiera las obligatorias.'),
  ).toBeInTheDocument();
  expect(screen.getByText('Bloqueadas en este dispositivo')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Activar notificaciones' })).not.toBeInTheDocument();
});

it('sin dispositivos registrados lo dice', async () => {
  mockApi({ devices: [] });
  localStorage.clear();
  renderPage();
  expect(
    await screen.findByText('Todavía no activaste las notificaciones en ningún dispositivo.'),
  ).toBeInTheDocument();
});

it('un dispositivo sin nombre se muestra por su plataforma', async () => {
  mockApi({ devices: [windowsPc, androidPhone] });
  renderPage();
  expect(await screen.findByRole('row', { name: /Android/ })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /^Quitar Android, activado el / })).toBeEnabled();
});

it('quitar otro dispositivo lo saca de la lista sin tocar este navegador', async () => {
  const user = userEvent.setup();
  mockApi({ devices: [windowsPc, androidPhone] });
  jest.mocked(apiDelete).mockImplementation(() => {
    mockApi({ devices: [windowsPc] });
    return Promise.resolve({ ok: true });
  });
  renderPage();
  await user.click(await screen.findByRole('button', { name: /^Quitar Android, activado el / }));
  expect(
    await screen.findByText('Dispositivo quitado: ya no le llegan notificaciones.'),
  ).toBeInTheDocument();
  expect(apiDelete).toHaveBeenCalledWith('/dispositivos/d2', expect.anything());
  await waitFor(() => {
    expect(screen.queryByRole('row', { name: /Android/ })).not.toBeInTheDocument();
  });
  expect(localStorage.getItem(DEVICE_ID_KEY)).toBe('d1');
  expect(deleteToken).not.toHaveBeenCalled();
});

it('quitar este dispositivo corta su suscripción y olvida el registro local', async () => {
  const user = userEvent.setup();
  const unsubscribe = jest.fn().mockResolvedValue(true);
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      getRegistration: jest.fn().mockResolvedValue({
        pushManager: { getSubscription: jest.fn().mockResolvedValue({ unsubscribe }) },
      }),
    },
  });
  // Al quitarlo, la lista se vuelve a pedir y ya no trae el dispositivo.
  jest.mocked(apiDelete).mockImplementation(() => {
    mockApi({ devices: [] });
    return Promise.resolve({ ok: true });
  });
  renderPage();
  await user.click(await screen.findByRole('button', { name: /^Quitar Chrome en Windows/ }));
  await waitFor(() => {
    expect(localStorage.getItem(DEVICE_ID_KEY)).toBeNull();
  });
  expect(apiDelete).toHaveBeenCalledWith('/dispositivos/d1', expect.anything());
  await waitFor(() => {
    expect(unsubscribe).toHaveBeenCalled();
  });
  expect(deleteToken).toHaveBeenCalled();
  await waitFor(() => {
    expect(
      screen.queryByRole('button', { name: /^Quitar Chrome en Windows/ }),
    ).not.toBeInTheDocument();
  });
  expect(
    jest.mocked(apiGet).mock.calls.filter(([path]) => path === '/dispositivos').length,
  ).toBeGreaterThan(1);
});

it('si no se puede quitar el dispositivo, lo dice', async () => {
  const user = userEvent.setup();
  mockApi({ devices: [windowsPc, androidPhone] });
  jest.mocked(apiDelete).mockRejectedValue(new Error('sin red'));
  renderPage();
  await user.click(await screen.findByRole('button', { name: /^Quitar Android, activado el / }));
  expect(
    await screen.findByText('No pudimos quitar el dispositivo. Volvé a intentar.'),
  ).toBeInTheDocument();
});

it('si el dispositivo de este navegador ya se quitó desde otro equipo, lo olvida al cargar', async () => {
  mockApi({ devices: [androidPhone] });
  localStorage.setItem(DEVICE_ID_KEY, 'd-viejo');
  renderPage();
  expect(await screen.findByRole('row', { name: /Android/ })).toBeInTheDocument();
  await waitFor(() => {
    expect(localStorage.getItem(DEVICE_ID_KEY)).toBeNull();
  });
});

it('si falla la lista de dispositivos, reintenta', async () => {
  const user = userEvent.setup();
  let fail = true;
  jest.mocked(apiGet).mockImplementation((path) => {
    if (path !== '/dispositivos') return Promise.resolve(preferences);
    return fail ? Promise.reject(new Error('sin red')) : Promise.resolve([windowsPc]);
  });
  renderPage();
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('No pudimos cargar tus dispositivos.');
  fail = false;
  await user.click(within(alert).getByRole('button', { name: 'Reintentar' }));
  expect(await screen.findByRole('table', { name: 'Tus dispositivos' })).toBeInTheDocument();
});

it('sin activar, el botón pide permiso y registra este navegador', async () => {
  const user = userEvent.setup();
  localStorage.clear();
  mockApi({ devices: [] });
  // Como en el servidor: al registrar, la lista ya incluye el dispositivo nuevo.
  jest.mocked(apiPost).mockImplementation(() => {
    const created = device({ id: 'd9' });
    mockApi({ devices: [created] });
    return Promise.resolve(created);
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
  renderPage();
  await user.click(await screen.findByRole('button', { name: 'Activar notificaciones' }));
  expect(
    await screen.findByText('Notificaciones activadas en este dispositivo.'),
  ).toBeInTheDocument();
  expect(apiPost).toHaveBeenCalledWith(
    '/dispositivos',
    expect.objectContaining({ token: 'token-nuevo', kind: 'web', platform: 'web' }),
    expect.anything(),
    expect.anything(),
  );
  expect(await screen.findByRole('row', { name: /Chrome en Windows/ })).toBeInTheDocument();
  expect(localStorage.getItem(DEVICE_ID_KEY)).toBe('d9');
});

it('mientras se activa, el botón dice que está en curso', async () => {
  const user = userEvent.setup();
  localStorage.clear();
  mockApi({ devices: [] });
  setPermission(
    'default',
    jest.fn(() => Promise.resolve('granted')),
  );
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { register: jest.fn(() => new Promise(() => undefined)) },
  });
  renderPage();
  await user.click(await screen.findByRole('button', { name: 'Activar notificaciones' }));
  expect(await screen.findByRole('button', { name: 'Activando…' })).toBeDisabled();
});

it('si el navegador no admite notificaciones web, lo explica con su propio texto', async () => {
  const user = userEvent.setup();
  localStorage.clear();
  mockApi({ devices: [] });
  jest.mocked(isSupported).mockResolvedValueOnce(false);
  setPermission(
    'default',
    jest.fn(() => Promise.resolve('granted')),
  );
  const register = jest.fn();
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { register } });
  renderPage();
  await user.click(await screen.findByRole('button', { name: 'Activar notificaciones' }));
  expect(
    await screen.findByText('Este navegador no admite notificaciones web.'),
  ).toBeInTheDocument();
  expect(register).not.toHaveBeenCalled();
});

it('si la activación falla por otra causa, no muestra el detalle técnico', async () => {
  const user = userEvent.setup();
  localStorage.clear();
  mockApi({ devices: [] });
  setPermission(
    'default',
    jest.fn(() => Promise.resolve('granted')),
  );
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { register: jest.fn(() => Promise.reject(new Error('Failed to register'))) },
  });
  renderPage();
  await user.click(await screen.findByRole('button', { name: 'Activar notificaciones' }));
  expect(
    await screen.findByText(
      'No pudimos activar las notificaciones en este dispositivo. Volvé a intentar.',
    ),
  ).toBeInTheDocument();
  expect(screen.queryByText(/Failed to register/)).not.toBeInTheDocument();
});
