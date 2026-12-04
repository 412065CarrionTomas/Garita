import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import type { z } from 'zod';
import type { noticeSchema } from '@garita/shared';
import { deleteToken } from 'firebase/messaging';
import { env } from '@/config/env';
import { apiDelete, apiGet, apiPut, apiPost } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import { fullDateTime } from '@/lib/format-date';
import { NoticeActions } from './notice-actions';
import { NoticeRow } from './notice-row';
import { NotificationPreferencesPage } from '../notificaciones/notification-preferences-page';
import { STATUS_EVENT } from '../notificaciones/notifications';

jest.mock('firebase/messaging', () => ({
  deleteToken: jest.fn().mockResolvedValue(true),
  getMessaging: jest.fn(),
  isSupported: jest.fn().mockResolvedValue(true),
}));
jest.mock('@/lib/api-client', () => ({
  apiGet: jest.fn(),
  apiPut: jest.fn(),
  apiPost: jest.fn(),
  apiDelete: jest.fn(),
  ApiError: class extends Error {},
}));
const notice: z.infer<typeof noticeSchema> = {
  id: 'notice',
  companyId: 'company',
  siteId: 'site',
  shiftId: 'shift',
  kind: 'shift_not_started',
  subjectId: 'assignment',
  key: 'shift_not_started:assignment',
  status: 'open',
  resolution: null,
  resolvedAt: null,
  seenAt: '2030-01-01T22:00:00Z',
  createdAt: '2030-01-01T22:15:00Z',
  details: null,
  site: { name: 'Depósito', minutesToSignal: 200 },
  shift: { startsAt: '2030-01-01T22:00:00Z', endsAt: '2035-01-02T06:00:00Z' },
};
const { VITE_FIREBASE_MESSAGING_SENDER_ID, VITE_FIREBASE_VAPID_KEY } = env;
afterEach(() => {
  Object.assign(env, { VITE_FIREBASE_MESSAGING_SENDER_ID, VITE_FIREBASE_VAPID_KEY });
  localStorage.clear();
});
beforeEach(() => {
  jest.clearAllMocks();
  // Los mocks con factory conservan su implementación: se reinician los de la API y el almacenamiento.
  jest.mocked(apiGet).mockReset();
  jest.mocked(apiPost).mockReset();
  jest.mocked(apiPut).mockReset();
  jest.mocked(apiDelete).mockReset();
  localStorage.clear();
  // GET /turnos/:id lo pide el diálogo de reasignación para avisar si el reemplazo parte una vuelta.
  jest
    .mocked(apiGet)
    .mockImplementation((path) =>
      Promise.resolve(
        (/^\/turnos\/[^/]+$/.test(path)
          ? { site: { company: { timezone: 'America/Argentina/Buenos_Aires' } }, rounds: [] }
          : []) as never,
      ),
    );
});
it.each([
  ['shift_not_started', 'Reasignar turno'],
  ['shift_closed_early', 'Cubrir el resto'],
  ['shift_without_guard', 'Asignar vigilador'],
] as const)(
  '%s abre el diálogo reutilizable y oculta la acción al resolver',
  async (kind, label) => {
    const user = userEvent.setup();
    const { unmount } = renderWithQueryClient(<NoticeActions notice={{ ...notice, kind }} />);
    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveTextContent(label);
    await user.click(screen.getByRole('button', { name: label }));
    expect(await screen.findByRole('dialog')).toHaveTextContent(
      kind === 'shift_closed_early' ? 'Cubrir el resto' : 'Reasignar turno',
    );
    unmount();
    renderWithQueryClient(<NoticeActions notice={{ ...notice, kind, status: 'resolved' }} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  },
);
it('el interruptor tiene etiqueta, aria-checked y confirmación anunciada al guardar', async () => {
  const user = userEvent.setup();
  jest
    .mocked(apiGet)
    .mockImplementation((path) =>
      Promise.resolve((path === '/dispositivos' ? [] : { shift_not_started: true }) as never),
    );
  jest.mocked(apiPut).mockResolvedValue({ shift_not_started: false });
  renderWithQueryClient(
    <MemoryRouter>
      <NotificationPreferencesPage />
    </MemoryRouter>,
  );
  const toggle = await screen.findByRole('switch', { name: 'Notificarme los turnos no iniciados' });
  expect(toggle).toHaveAttribute('aria-checked', 'true');
  await user.click(toggle);
  expect(await screen.findByText('Silenciaste los turnos no iniciados.')).toBeInTheDocument();
  expect(toggle).toHaveAttribute('aria-checked', 'false');
  expect(apiPut).toHaveBeenCalledWith(
    '/mis-preferencias/notificaciones',
    { shift_not_started: false },
    expect.anything(),
    expect.anything(),
  );
});
it('muestra motivo, actor y las dos horas reales del cierre recibido tarde', () => {
  const closedAt = '2030-01-01T17:00:00Z',
    receivedAt = '2030-01-01T20:20:00Z';
  jest.mocked(apiPost).mockResolvedValue(notice);
  renderWithQueryClient(
    <MemoryRouter>
      <NoticeRow
        notice={{
          ...notice,
          kind: 'shift_closed_early',
          details: {
            reason: 'Me descompuse',
            closedByName: 'Pedro Díaz',
            late: true,
            closedAt,
            receivedAt,
          },
        }}
      />
    </MemoryRouter>,
  );
  const time = (value: string) =>
    new Date(value).toLocaleTimeString('es-AR', {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
  expect(
    screen.getByText(`Cerrado a las ${time(closedAt)}, recibido a las ${time(receivedAt)}`),
  ).toBeInTheDocument();
  expect(screen.getByText('Cerrado por').nextElementSibling).toHaveTextContent('Pedro Díaz');
  expect(screen.getByText('Motivo').nextElementSibling).toHaveTextContent('Me descompuse');
});
it('conserva el estado del interruptor si guardar falla', async () => {
  const user = userEvent.setup();
  jest
    .mocked(apiGet)
    .mockImplementation((path) =>
      Promise.resolve((path === '/dispositivos' ? [] : { shift_not_started: true }) as never),
    );
  jest.mocked(apiPut).mockRejectedValue(new Error('offline'));
  renderWithQueryClient(
    <MemoryRouter>
      <NotificationPreferencesPage />
    </MemoryRouter>,
  );
  const toggle = await screen.findByRole('switch');
  await user.click(toggle);
  expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos guardar');
  expect(toggle).toHaveAttribute('aria-checked', 'true');
});

it('lista los dispositivos, marca el actual y lo quita', async () => {
  const user = userEvent.setup();
  localStorage.setItem('garita-notification-device-id', 'd1');
  const device = {
    id: 'd1',
    kind: 'web',
    platform: 'web',
    label: 'Chrome en Windows' as string | null,
    createdAt: '2026-11-01T10:00:00Z',
    lastSeenAt: '2026-11-20T10:00:00Z',
  };
  let devices = [device, { ...device, id: 'd2', label: null, platform: 'android' }];
  jest
    .mocked(apiGet)
    .mockImplementation((path) =>
      Promise.resolve((path === '/dispositivos' ? devices : { shift_not_started: true }) as never),
    );
  jest.mocked(apiDelete).mockImplementation(() => {
    devices = devices.slice(1);
    return Promise.resolve({ ok: true } as never);
  });
  renderWithQueryClient(
    <MemoryRouter>
      <NotificationPreferencesPage />
    </MemoryRouter>,
  );
  expect(await screen.findByText('Este dispositivo', { selector: 'span' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /^Quitar Android,/ })).toBeInTheDocument();
  expect(screen.getAllByText('Obligatoria')).toHaveLength(7);
  await user.click(screen.getByRole('button', { name: /^Quitar Chrome en Windows,/ }));
  expect(await screen.findByText(/Dispositivo quitado/)).toBeInTheDocument();
  expect(apiDelete).toHaveBeenCalledWith('/dispositivos/d1', expect.anything());
  expect(localStorage.getItem('garita-notification-device-id')).toBeNull();
  await waitFor(() => {
    expect(
      screen.queryByRole('button', { name: /^Quitar Chrome en Windows,/ }),
    ).not.toBeInTheDocument();
  });
});

it('si la lista no trae este equipo, lo olvida', async () => {
  localStorage.setItem('garita-notification-device-id', 'd1');
  jest
    .mocked(apiGet)
    .mockImplementation((path) =>
      Promise.resolve((path === '/dispositivos' ? [] : { shift_not_started: true }) as never),
    );
  renderWithQueryClient(
    <MemoryRouter>
      <NotificationPreferencesPage />
    </MemoryRouter>,
  );
  await waitFor(() => {
    expect(localStorage.getItem('garita-notification-device-id')).toBeNull();
  });
});

it('un equipo activado mientras se pedía la lista no se borra con esa respuesta', async () => {
  localStorage.setItem('garita-notification-device-id', 'd1');
  const answers: ((list: unknown) => void)[] = [];
  jest.mocked(apiGet).mockImplementation((path) =>
    path === '/dispositivos'
      ? new Promise((resolve) => {
          answers.push(resolve);
        })
      : Promise.resolve({ shift_not_started: true } as never),
  );
  renderWithQueryClient(
    <MemoryRouter>
      <NotificationPreferencesPage />
    </MemoryRouter>,
  );
  await waitFor(() => {
    expect(answers).toHaveLength(1);
  });
  // Se activa otro equipo y la lista que se pidió antes llega sin él.
  localStorage.setItem('garita-notification-device-id', 'd2');
  act(() => {
    window.dispatchEvent(new Event(STATUS_EVENT));
  });
  answers[0]?.([]);
  // Recién acá terminó de procesarse la respuesta.
  expect(await screen.findByText(/Todavía no activaste/)).toBeInTheDocument();
  expect(localStorage.getItem('garita-notification-device-id')).toBe('d2');
});

it('al quitar este equipo también borra su token push y la lista se pide una sola vez más', async () => {
  env.VITE_FIREBASE_MESSAGING_SENDER_ID = 'sender';
  env.VITE_FIREBASE_VAPID_KEY = 'vapid';
  localStorage.setItem('garita-notification-device-id', 'd1');
  const device = {
    id: 'd1',
    kind: 'web',
    platform: 'web',
    label: 'Chrome en Windows',
    createdAt: '2026-11-01T10:00:00Z',
    lastSeenAt: '2026-11-20T10:00:00Z',
  };
  let devices = [device];
  jest
    .mocked(apiGet)
    .mockImplementation((path) =>
      Promise.resolve((path === '/dispositivos' ? devices : { shift_not_started: true }) as never),
    );
  jest.mocked(apiDelete).mockImplementation(() => {
    devices = [];
    return Promise.resolve({ ok: true } as never);
  });
  const listRequests = () =>
    jest.mocked(apiGet).mock.calls.filter(([path]) => path === '/dispositivos').length;
  renderWithQueryClient(
    <MemoryRouter>
      <NotificationPreferencesPage />
    </MemoryRouter>,
  );
  await userEvent
    .setup()
    .click(await screen.findByRole('button', { name: /^Quitar Chrome en Windows,/ }));
  await waitFor(() => {
    expect(
      screen.queryByRole('button', { name: /^Quitar Chrome en Windows,/ }),
    ).not.toBeInTheDocument();
  });
  await waitFor(() => {
    expect(deleteToken).toHaveBeenCalled();
  });
  expect(listRequests()).toBe(2);
});

it('un turno no iniciado muestra su inicio programado y, sin dato propio, el del turno', () => {
  const { unmount } = renderWithQueryClient(
    <MemoryRouter>
      <NoticeRow
        notice={{
          ...notice,
          kind: 'shift_not_started',
          details: { startsAt: '2030-01-01T21:30:00Z', missingPoints: [] },
        }}
      />
    </MemoryRouter>,
  );
  expect(screen.getByText('Inicio programado').nextElementSibling).toHaveTextContent(
    fullDateTime('2030-01-01T21:30:00Z'),
  );
  // Una lista de puntos faltantes vacía no deja la línea en blanco.
  expect(screen.getByText('Puntos faltantes').nextElementSibling).toHaveTextContent('Ninguno');
  unmount();

  renderWithQueryClient(
    <MemoryRouter>
      <NoticeRow notice={{ ...notice, kind: 'shift_not_started', details: null }} />
    </MemoryRouter>,
  );
  expect(screen.getByText('Inicio programado').nextElementSibling).toHaveTextContent(
    fullDateTime(notice.shift.startsAt),
  );
});

it('un aviso resuelto dice cómo y cuándo se resolvió, o que no tiene motivo', () => {
  const resolvedAt = '2030-01-02T03:00:00Z';
  const { unmount } = renderWithQueryClient(
    <MemoryRouter>
      <NoticeRow
        notice={{
          ...notice,
          status: 'resolved',
          resolution: 'closed_without_data',
          resolvedAt,
          seenAt: '2030-01-02T02:00:00Z',
        }}
      />
    </MemoryRouter>,
  );
  expect(screen.getByText('Resuelto')).toBeInTheDocument();
  expect(screen.getByText('Resolución').nextElementSibling).toHaveTextContent(
    `Cerrado sin datos · ${fullDateTime(resolvedAt)}`,
  );
  unmount();

  renderWithQueryClient(
    <MemoryRouter>
      <NoticeRow
        notice={{
          ...notice,
          status: 'resolved',
          resolution: null,
          resolvedAt: null,
          seenAt: '2030-01-02T02:00:00Z',
        }}
      />
    </MemoryRouter>,
  );
  expect(screen.getByText('Resolución').nextElementSibling).toHaveTextContent(
    'Sin motivo registrado',
  );
});

it('si no se puede marcar como visto, avisa y reintenta', async () => {
  const user = userEvent.setup();
  jest.mocked(apiPost).mockRejectedValueOnce(new Error('red')).mockResolvedValueOnce(notice);
  renderWithQueryClient(
    <MemoryRouter>
      <NoticeRow notice={{ ...notice, seenAt: null }} />
    </MemoryRouter>,
  );
  expect(await screen.findByText('No pudimos marcar el aviso como visto.')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Reintentar' }));
  await waitFor(() => {
    expect(screen.queryByText('No pudimos marcar el aviso como visto.')).not.toBeInTheDocument();
  });
  expect(apiPost).toHaveBeenCalledTimes(2);
});

it('sin minutos de aviso configurados no advierte que el reemplazo llega tarde', async () => {
  const user = userEvent.setup();
  // El turno termina en una hora: con 200 minutos de aviso el reemplazo llega tarde.
  const shift = {
    startsAt: notice.shift.startsAt,
    endsAt: new Date(Date.now() + 60 * 60_000).toISOString(),
  };
  const { unmount } = renderWithQueryClient(
    <NoticeActions
      notice={{ ...notice, kind: 'shift_not_started', site: { name: 'Depósito' }, shift }}
    />,
  );
  await user.click(screen.getByRole('button', { name: 'Reasignar turno' }));
  expect(await screen.findByRole('dialog')).toBeInTheDocument();
  expect(screen.queryByText(/podría no llegar/)).not.toBeInTheDocument();
  unmount();

  renderWithQueryClient(
    <NoticeActions
      notice={{
        ...notice,
        kind: 'shift_not_started',
        site: { name: 'Depósito', minutesToSignal: 200 },
        shift,
      }}
    />,
  );
  await user.click(screen.getByRole('button', { name: 'Reasignar turno' }));
  expect(await screen.findByText(/podría no llegar/)).toBeInTheDocument();
});

it('"Cerrar sin datos" se cancela sin enviar nada', async () => {
  const user = userEvent.setup();
  renderWithQueryClient(<NoticeActions notice={{ ...notice, kind: 'shift_unsynced' }} />);
  await user.click(screen.getByRole('button', { name: 'Cerrar sin datos' }));
  const dialog = await screen.findByRole('dialog');
  await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
  await waitFor(() => {
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  expect(apiPost).not.toHaveBeenCalled();
});
