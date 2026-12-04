import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { apiGet, apiPost } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import {
  avisosState,
  failUntilRecovered,
  installAvisosApi,
  notice,
  unsynced,
} from '@/test/avisos-fixtures';
import { ThemeProvider } from '@/lib/theme';
import { RoleLayout } from '@/features/auth/routes';
import { NoticesPage } from './notices-page';

jest.mock('react-router', () => ({
  ...jest.requireActual<Record<string, unknown>>('@/test/react-router'),
  useParams: () => ({ id: 'n2' }),
  Outlet: () => <NoticesPage />,
}));
const mockListeners = new Map<string, (value?: unknown) => void>();
const mockSocket = {
  on: jest.fn((name: string, listener: (value?: unknown) => void) => {
    mockListeners.set(name, listener);
  }),
  connect: jest.fn(),
  disconnect: jest.fn(),
  removeAllListeners: jest.fn(),
};
jest.mock('socket.io-client', () => ({ io: jest.fn(() => mockSocket) }));
jest.mock('@/features/auth/auth-context', () => ({
  useAuth: () => ({
    user: { role: 'supervisor', firstName: 'Ana', lastName: 'López', company: { name: 'Norte' } },
    loading: false,
    logout: jest.fn(),
  }),
}));
jest.mock('@/features/notificaciones/notification-control', () => ({
  NotificationControl: () => null,
}));
jest.mock('@/lib/api-client', () => ({
  apiGet: jest.fn(),
  apiPost: jest.fn(),
  ApiError: class extends Error {
    status?: number;
    body: unknown;
    constructor(message: string, status?: number, body?: unknown) {
      super(message);
      this.status = status;
      this.body = body;
    }
  },
}));

beforeEach(() => {
  // Solo se reinician los mocks de la API: los jest.mock con factory conservan sus implementaciones.
  jest.mocked(apiGet).mockReset();
  jest.mocked(apiPost).mockReset();
  mockListeners.clear();
  installAvisosApi();
});

afterEach(() => {
  window.history.replaceState({}, '', '/');
});

it('muestra tipo, predio, detalle y fechas; filtra e incluye historial', async () => {
  const user = userEvent.setup();
  renderWithQueryClient(
    <MemoryRouter>
      <NoticesPage />
    </MemoryRouter>,
  );
  const table = await screen.findByRole('table', { name: 'Avisos' });
  const row = within(table)
    .getByRole('link', { name: /Ronda incumplida/ })
    .closest('tr');
  if (!row) throw new Error('Falta la fila del aviso');
  expect(row).toHaveTextContent('Depósito Ruta 9');
  expect(row).toHaveTextContent('Faltan: Portón norte');
  expect(within(row).getByText('Nuevo')).toBeInTheDocument();
  expect(within(row).getByRole('link', { name: /Ronda incumplida/ })).toHaveAttribute(
    'href',
    '/avisos/n1',
  );
  expect(screen.getByRole('button', { name: 'Abiertos (2)' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await user.selectOptions(screen.getByRole('combobox', { name: 'Tipo' }), 'shift_unsynced');
  await waitFor(() => {
    expect(screen.queryByRole('link', { name: /Ronda incumplida/ })).not.toBeInTheDocument();
  });
  expect(await screen.findByRole('link', { name: /Turno sin sincronizar/ })).toBeInTheDocument();
  await user.selectOptions(screen.getByRole('combobox', { name: 'Predio' }), 'p1');
  expect(await screen.findByText('No hay avisos para estos filtros')).toBeInTheDocument();
  avisosState.current = [
    {
      ...unsynced,
      status: 'resolved',
      resolution: 'closed_without_data',
      resolvedAt: '2030-01-02T03:00:00Z',
    },
  ];
  await user.selectOptions(screen.getByRole('combobox', { name: 'Predio' }), '');
  await user.click(screen.getByRole('button', { name: 'Resueltos' }));
  expect(await screen.findByText('Resuelto: Cerrado sin datos')).toBeInTheDocument();
  expect(apiGet).toHaveBeenCalledWith(
    '/avisos?estado=resolved&tipo=shift_unsynced&pagina=1&porPagina=10',
    expect.anything(),
  );
});

it('cuenta los sin ver y los marca juntos, con los filtros elegidos', async () => {
  const user = userEvent.setup();
  avisosState.current = [{ ...notice, seenAt: '2030-01-02T02:00:00Z' }, unsynced];
  jest.mocked(apiPost).mockImplementation(() => {
    avisosState.current = avisosState.current.map((item) => ({
      ...item,
      seenAt: '2030-01-02T02:00:00Z',
    }));
    return Promise.resolve({ count: 1 } as never);
  });
  renderWithQueryClient(
    <MemoryRouter>
      <NoticesPage />
    </MemoryRouter>,
  );
  await user.click(await screen.findByRole('button', { name: 'Sin ver (1)' }));
  await waitFor(() => {
    expect(screen.queryByRole('link', { name: /Ronda incumplida/ })).not.toBeInTheDocument();
  });
  expect(apiGet).toHaveBeenCalledWith(
    '/avisos?estado=open&visto=no&pagina=1&porPagina=10',
    expect.anything(),
  );
  await user.selectOptions(screen.getByRole('combobox', { name: 'Predio' }), 'p2');
  await user.click(screen.getByRole('button', { name: 'Marcar como vistos' }));
  const dialog = screen.getByRole('alertdialog');
  expect(dialog).toHaveTextContent('de Campo Los Álamos');
  await user.click(within(dialog).getByRole('button', { name: 'Marcar como vistos' }));
  await waitFor(() => {
    expect(apiPost).toHaveBeenCalledWith(
      '/avisos/marcar-vistos',
      { siteId: 'p2' },
      expect.anything(),
      expect.anything(),
    );
  });
  expect(await screen.findByText('Marcamos 1 aviso como visto.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Marcar como vistos' })).not.toBeInTheDocument();
});

it('llega filtrado desde otra pantalla', async () => {
  // El router de prueba lee los parámetros de la URL de la ventana.
  window.history.pushState({}, '', '/avisos?tipo=shift_unsynced');
  renderWithQueryClient(
    <MemoryRouter initialEntries={['/avisos?tipo=shift_unsynced']}>
      <NoticesPage />
    </MemoryRouter>,
  );
  expect(await screen.findByRole('link', { name: /Turno sin sincronizar/ })).toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: 'Tipo' })).toHaveValue('shift_unsynced');
});

it('si la página queda vacía (se resolvió lo último), vuelve a la última con avisos', async () => {
  // La página 1 todavía cuenta 4 avisos; al pedir la 2, el último ya se resolvió y quedan 3.
  jest.mocked(apiGet).mockImplementation((path) => {
    if (path === '/predios') return Promise.resolve([] as never);
    const second = new URLSearchParams(path.split('?')[1]).get('pagina') === '2';
    return Promise.resolve({
      items: second ? [] : [notice],
      total: second ? 3 : 14,
      openCount: 3,
      unseenOpenCount: 0,
    } as never);
  });
  renderWithQueryClient(
    <MemoryRouter initialEntries={['/avisos']}>
      <NoticesPage />
    </MemoryRouter>,
  );
  await screen.findByRole('link', { name: /Ronda incumplida/ });
  fireEvent.click(await screen.findByRole('button', { name: 'Página 2' }));
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Página 1' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });
  expect(screen.getByRole('link', { name: /Ronda incumplida/ })).toBeInTheDocument();
});

it('ignora filtros inválidos de la URL en vez de pedirlos a la API', async () => {
  window.history.pushState({}, '', '/avisos?estado=abierto&tipo=invalido');
  renderWithQueryClient(
    <MemoryRouter initialEntries={['/avisos?estado=abierto&tipo=invalido']}>
      <NoticesPage />
    </MemoryRouter>,
  );
  await screen.findByRole('link', { name: /Ronda incumplida/ });
  const requested = jest.mocked(apiGet).mock.calls.map(([url]) => url);
  expect(requested).toContain('/avisos?estado=open&pagina=1&porPagina=10');
  expect(screen.getByRole('combobox', { name: 'Tipo' })).toHaveValue('');
});

it('refresca y anuncia un aviso nuevo sin recargar; actualizado mueve al historial', async () => {
  avisosState.current = [];
  renderWithQueryClient(
    <MemoryRouter initialEntries={['/avisos']}>
      <ThemeProvider>
        <RoleLayout />
      </ThemeProvider>
    </MemoryRouter>,
  );
  await screen.findByText('No hay avisos para estos filtros');
  await waitFor(() => {
    expect(mockListeners.has('aviso.nuevo')).toBe(true);
  });
  avisosState.current = [notice];
  act(() => {
    mockListeners.get('aviso.nuevo')?.({ kind: 'round_missed', siteId: 'p1', shiftId: 's1' });
  });
  expect(await screen.findByRole('link', { name: /Ronda incumplida/ })).toBeInTheDocument();
  expect(screen.getByText('Aviso nuevo: ronda incumplida en Depósito Ruta 9')).toHaveAttribute(
    'aria-live',
    'polite',
  );
  expect(await screen.findByRole('button', { name: 'Pendientes (1)' })).toBeInTheDocument();
  avisosState.current = [];
  act(() => {
    mockListeners.get('aviso.actualizado')?.({ noticeId: 'n1', siteId: 'p1' });
  });
  expect(await screen.findByText('No hay avisos para estos filtros')).toBeInTheDocument();
  expect(await screen.findByRole('button', { name: 'Pendientes' })).toBeInTheDocument();
});

it('la URL con estado "sin-ver" muestra los abiertos que no se vieron', async () => {
  window.history.pushState({}, '', '/avisos?estado=sin-ver');
  renderWithQueryClient(
    <MemoryRouter>
      <NoticesPage />
    </MemoryRouter>,
  );
  await screen.findByRole('link', { name: /Ronda incumplida/ });
  expect(screen.getByRole('button', { name: /^Sin ver/ })).toHaveAttribute('aria-pressed', 'true');
  expect(apiGet).toHaveBeenCalledWith(
    '/avisos?estado=open&visto=no&pagina=1&porPagina=10',
    expect.anything(),
  );
});

it('"Todos" no manda estado a la API', async () => {
  const user = userEvent.setup();
  renderWithQueryClient(
    <MemoryRouter>
      <NoticesPage />
    </MemoryRouter>,
  );
  await user.click(await screen.findByRole('button', { name: 'Todos' }));
  await waitFor(() => {
    expect(apiGet).toHaveBeenCalledWith('/avisos?pagina=1&porPagina=10', expect.anything());
  });
});

it('al marcar como vistos, el aviso dice cuántos marcó', async () => {
  const user = userEvent.setup();
  jest.mocked(apiPost).mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 3 });
  renderWithQueryClient(
    <MemoryRouter>
      <NoticesPage />
    </MemoryRouter>,
  );
  await user.click(await screen.findByRole('button', { name: 'Marcar como vistos' }));
  await user.click(
    within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Marcar como vistos' }),
  );
  expect(await screen.findByText('No quedaban avisos sin ver para marcar.')).toBeInTheDocument();
  await waitFor(() => {
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
  await user.click(screen.getByRole('button', { name: 'Marcar como vistos' }));
  await user.click(
    within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Marcar como vistos' }),
  );
  expect(await screen.findByText('Marcamos 3 avisos como vistos.')).toBeInTheDocument();
});

it('el diálogo de marcar se cierra con Cancelar, pero no mientras se envía', async () => {
  const user = userEvent.setup();
  const resolvers: ((value: unknown) => void)[] = [];
  jest.mocked(apiPost).mockImplementation(
    () =>
      new Promise((resolve) => {
        resolvers.push(resolve);
      }),
  );
  renderWithQueryClient(
    <MemoryRouter>
      <NoticesPage />
    </MemoryRouter>,
  );
  await user.click(await screen.findByRole('button', { name: 'Marcar como vistos' }));
  await user.click(
    within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancelar' }),
  );
  await waitFor(() => {
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  await user.click(screen.getByRole('button', { name: 'Marcar como vistos' }));
  const dialog = screen.getByRole('alertdialog');
  await user.click(within(dialog).getByRole('button', { name: 'Marcar como vistos' }));
  expect(within(dialog).getByRole('button', { name: 'Marcando…' })).toBeDisabled();
  await user.keyboard('{Escape}');
  expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  act(() => {
    resolvers[0]?.({ count: 2 });
  });
  expect(await screen.findByText('Marcamos 2 avisos como vistos.')).toBeInTheDocument();
});

it('marcar como vistos manda el tipo elegido; con un predio sin nombre lo dice así', async () => {
  const user = userEvent.setup();
  jest.mocked(apiPost).mockResolvedValue({ count: 1 });
  const first = renderWithQueryClient(
    <MemoryRouter>
      <NoticesPage />
    </MemoryRouter>,
  );
  await user.selectOptions(await screen.findByRole('combobox', { name: 'Tipo' }), 'shift_unsynced');
  await user.click(await screen.findByRole('button', { name: 'Marcar como vistos' }));
  expect(screen.getByRole('alertdialog')).toHaveTextContent('de tipo “Turno sin sincronizar”');
  await user.click(
    within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Marcar como vistos' }),
  );
  await waitFor(() => {
    expect(apiPost).toHaveBeenCalledWith(
      '/avisos/marcar-vistos',
      { kind: 'shift_unsynced' },
      expect.anything(),
      expect.anything(),
    );
  });
  // "Tipo: todos" vuelve a pedir la lista sin tipo.
  // El diálogo tapa la página mientras se cierra: se espera a que se vaya antes de elegir otro tipo.
  await waitFor(() => {
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
  await user.selectOptions(screen.getByRole('combobox', { name: 'Tipo' }), 'Tipo: todos');
  await waitFor(() => {
    expect(apiGet).toHaveBeenLastCalledWith(
      '/avisos?estado=open&pagina=1&porPagina=10',
      expect.anything(),
    );
  });

  first.unmount();
  window.history.pushState({}, '', '/avisos?predio=p9');
  renderWithQueryClient(
    <MemoryRouter>
      <NoticesPage />
    </MemoryRouter>,
  );
  await user.click(await screen.findByRole('button', { name: 'Marcar como vistos' }));
  expect(screen.getByRole('alertdialog')).toHaveTextContent('del predio elegido');
});

it('"Limpiar filtros" quita el tipo y el predio', async () => {
  const user = userEvent.setup();
  window.history.pushState({}, '', '/avisos?tipo=shift_unsynced&predio=p2');
  renderWithQueryClient(
    <MemoryRouter>
      <NoticesPage />
    </MemoryRouter>,
  );
  expect(await screen.findByRole('link', { name: /Turno sin sincronizar/ })).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: /Ronda incumplida/ })).not.toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: 'Tipo' })).toHaveValue('shift_unsynced');
  await user.click(screen.getByRole('button', { name: 'Limpiar filtros' }));
  expect(await screen.findByRole('link', { name: /Ronda incumplida/ })).toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: 'Predio' })).toHaveValue('');
  expect(screen.getByRole('combobox', { name: 'Tipo' })).toHaveValue('');
});

it('si no cargan los predios, avisa y se puede reintentar', async () => {
  const user = userEvent.setup();
  const recover = failUntilRecovered((path) => path === '/predios');
  renderWithQueryClient(
    <MemoryRouter>
      <NoticesPage />
    </MemoryRouter>,
  );
  expect(await screen.findByText(/No pudimos cargar los predios/)).toBeInTheDocument();
  recover();
  await user.click(screen.getByRole('button', { name: 'Reintentar' }));
  await waitFor(() => {
    expect(screen.queryByText(/No pudimos cargar los predios/)).not.toBeInTheDocument();
  });
  expect(screen.getByRole('combobox', { name: 'Predio' })).toBeEnabled();
});

it('si no carga la lista de avisos, avisa y se puede reintentar', async () => {
  const user = userEvent.setup();
  const recover = failUntilRecovered((path) => path.startsWith('/avisos?'));
  renderWithQueryClient(
    <MemoryRouter>
      <NoticesPage />
    </MemoryRouter>,
  );
  expect(await screen.findByText(/No pudimos cargar los avisos/)).toBeInTheDocument();
  recover();
  await user.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect(await screen.findByRole('link', { name: /Ronda incumplida/ })).toBeInTheDocument();
});

it('sin avisos por ver, el filtro "Sin ver" lo dice', async () => {
  const user = userEvent.setup();
  const seen = '2030-01-02T02:00:00Z';
  avisosState.current = [
    { ...notice, seenAt: seen },
    { ...unsynced, seenAt: seen },
  ];
  renderWithQueryClient(
    <MemoryRouter>
      <NoticesPage />
    </MemoryRouter>,
  );
  await user.click(await screen.findByRole('button', { name: 'Sin ver' }));
  expect(await screen.findByText('No te queda ningún aviso por ver')).toBeInTheDocument();
});

it('cambiar cuántos avisos se ven por página vuelve a la primera y pide ese tamaño', async () => {
  const user = userEvent.setup();
  // Con 11 avisos y 10 por página hay una segunda página: desde ella se elige otro tamaño.
  avisosState.current = Array.from({ length: 11 }, (_, index) => ({
    ...notice,
    id: `n${String(index)}`,
  }));
  renderWithQueryClient(
    <MemoryRouter>
      <NoticesPage />
    </MemoryRouter>,
  );
  await user.click(await screen.findByRole('button', { name: 'Página 2' }));
  await waitFor(() => {
    expect(apiGet).toHaveBeenCalledWith(
      '/avisos?estado=open&pagina=2&porPagina=10',
      expect.anything(),
    );
  });
  await user.selectOptions(screen.getByLabelText('Por página'), '20');
  await waitFor(() => {
    expect(apiGet).toHaveBeenCalledWith(
      '/avisos?estado=open&pagina=1&porPagina=20',
      expect.anything(),
    );
  });
});
