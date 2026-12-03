import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { ApiError, apiGet, apiPost } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import { ThemeProvider } from '@/lib/theme';
import { RoleLayout } from '@/features/auth/routes';
import type { noticeSchema } from '@garita/shared';
import type { z } from 'zod';
import { NoticeDetailPage } from './notice-detail-page';
import { NoticeRow } from './notice-row';
import { NoticesPage } from './notices-page';
import { CloseShiftDialog } from './close-without-data-dialog';
import { clockTime } from '@/lib/format-date';

let mockDetail = false;
jest.mock('react-router', () => ({
  ...jest.requireActual<Record<string, unknown>>('@/test/react-router'),
  useParams: () => ({ id: 'n2' }),
  Outlet: () => (mockDetail ? <NoticeDetailPage /> : <NoticesPage />),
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
const notice: z.infer<typeof noticeSchema> = {
  id: 'n1',
  companyId: 'company1',
  siteId: 'p1',
  shiftId: 's1',
  kind: 'round_missed',
  subjectId: 'w1',
  key: 'round_missed:w1',
  status: 'open',
  resolution: null,
  details: {
    missingPoints: ['Portón norte'],
    severityLevel: 'media',
    occurredAt: '2030-01-02T01:00:00Z',
  },
  createdAt: '2030-01-02T01:05:00Z',
  resolvedAt: null,
  seenAt: null,
  site: { name: 'Depósito Ruta 9' },
  shift: { startsAt: '2030-01-01T20:00:00Z', endsAt: '2030-01-02T08:00:00Z' },
};
const unsynced: z.infer<typeof noticeSchema> = {
  ...notice,
  id: 'n2',
  kind: 'shift_unsynced',
  subjectId: 's2',
  shiftId: 's2',
  siteId: 'p2',
  site: { name: 'Campo Los Álamos' },
  key: 'shift_unsynced:s2',
  details: null,
};
let current = [notice, unsynced];

beforeEach(() => {
  jest.clearAllMocks();
  globalThis.ResizeObserver = jest.fn().mockImplementation(() => ({
    observe: jest.fn(),
    unobserve: jest.fn(),
    disconnect: jest.fn(),
  }));
  mockDetail = false;
  mockListeners.clear();
  current = [notice, unsynced];
  jest.mocked(apiGet).mockImplementation((path) => {
    if (path === '/predios')
      return Promise.resolve([
        { id: 'p1', name: 'Depósito Ruta 9' },
        { id: 'p2', name: 'Campo Los Álamos' },
      ] as never);
    if (path.startsWith('/avisos?')) {
      const params = new URLSearchParams(path.split('?')[1]);
      const items = current.filter(
        (item) =>
          (!params.get('estado') || item.status === params.get('estado')) &&
          (!params.get('tipo') || item.kind === params.get('tipo')) &&
          (!params.get('predio') || item.siteId === params.get('predio')) &&
          (params.get('visto') !== 'no' || !item.seenAt),
      );
      return Promise.resolve({
        items,
        openCount: current.filter((item) => item.status === 'open').length,
        unseenOpenCount: current.filter((item) => item.status === 'open' && !item.seenAt).length,
      } as never);
    }
    if (path.startsWith('/avisos/'))
      return Promise.resolve(current.find((item) => item.id === path.split('/')[2]) as never);
    if (path.startsWith('/ventanas-ronda/en-revision'))
      return Promise.resolve({ items: [], count: 0 } as never);
    if (path === '/incidentes/cola/cantidad') return Promise.resolve({ count: 0 } as never);
    return Promise.resolve([] as never);
  });
  jest.mocked(apiPost).mockImplementation((path) => {
    const id = path.split('/')[2];
    current = current.map((item) =>
      item.id === id ? { ...item, seenAt: '2030-01-02T02:00:00Z' } : item,
    );
    return Promise.resolve(current.find((item) => item.id === id) as never);
  });
});

it('muestra tipo, predio, detalle y fechas; filtra e incluye historial', async () => {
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
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Tipo' }), 'shift_unsynced');
  await waitFor(() => {
    expect(screen.queryByRole('link', { name: /Ronda incumplida/ })).not.toBeInTheDocument();
  });
  expect(await screen.findByRole('link', { name: /Turno sin sincronizar/ })).toBeInTheDocument();
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Predio' }), 'p1');
  expect(await screen.findByText('No hay avisos para estos filtros')).toBeInTheDocument();
  current = [
    {
      ...unsynced,
      status: 'resolved',
      resolution: 'closed_without_data',
      resolvedAt: '2030-01-02T03:00:00Z',
    },
  ];
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Predio' }), '');
  await userEvent.click(screen.getByRole('button', { name: 'Resueltos' }));
  expect(await screen.findByText('Resuelto: Cerrado sin datos')).toBeInTheDocument();
  expect(apiGet).toHaveBeenCalledWith(
    '/avisos?estado=resolved&tipo=shift_unsynced&pagina=1&porPagina=10',
    expect.anything(),
  );
});

it('cuenta los sin ver y los marca juntos, con los filtros elegidos', async () => {
  current = [{ ...notice, seenAt: '2030-01-02T02:00:00Z' }, unsynced];
  jest.mocked(apiPost).mockImplementation(() => {
    current = current.map((item) => ({ ...item, seenAt: '2030-01-02T02:00:00Z' }));
    return Promise.resolve({ count: 1 } as never);
  });
  renderWithQueryClient(
    <MemoryRouter>
      <NoticesPage />
    </MemoryRouter>,
  );
  await userEvent.click(await screen.findByRole('button', { name: 'Sin ver (1)' }));
  await waitFor(() => {
    expect(screen.queryByRole('link', { name: /Ronda incumplida/ })).not.toBeInTheDocument();
  });
  expect(apiGet).toHaveBeenCalledWith(
    '/avisos?estado=open&visto=no&pagina=1&porPagina=10',
    expect.anything(),
  );
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Predio' }), 'p2');
  await userEvent.click(screen.getByRole('button', { name: 'Marcar como vistos' }));
  const dialog = screen.getByRole('alertdialog');
  expect(dialog).toHaveTextContent('de Campo Los Álamos');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Marcar como vistos' }));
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
  window.history.pushState({}, '', '/');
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
  window.history.pushState({}, '', '/');
});

it('refresca y anuncia un aviso nuevo sin recargar; actualizado mueve al historial', async () => {
  current = [];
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
  current = [notice];
  act(() => {
    mockListeners.get('aviso.nuevo')?.({ kind: 'round_missed', siteId: 'p1', shiftId: 's1' });
  });
  expect(await screen.findByRole('link', { name: /Ronda incumplida/ })).toBeInTheDocument();
  expect(screen.getByText('Aviso nuevo: ronda incumplida en Depósito Ruta 9')).toHaveAttribute(
    'aria-live',
    'polite',
  );
  expect(await screen.findByRole('button', { name: 'Pendientes (1)' })).toBeInTheDocument();
  current = [];
  act(() => {
    mockListeners.get('aviso.actualizado')?.({ noticeId: 'n1', siteId: 'p1' });
  });
  expect(await screen.findByText('No hay avisos para estos filtros')).toBeInTheDocument();
  expect(await screen.findByRole('button', { name: 'Pendientes' })).toBeInTheDocument();
});

it('al entrar desde una notificación marca visto y ofrece cierre desde el aviso', async () => {
  mockDetail = true;
  renderWithQueryClient(
    <MemoryRouter initialEntries={['/avisos/n2']}>
      <ThemeProvider>
        <RoleLayout />
      </ThemeProvider>
    </MemoryRouter>,
  );
  expect(
    await screen.findByRole('heading', {
      name: 'Faltan datos: Turno sin sincronizar en Campo Los Álamos',
    }),
  ).toBeInTheDocument();
  await waitFor(() => {
    expect(apiPost).toHaveBeenCalledWith(
      '/avisos/n2/marcar-visto',
      {},
      expect.anything(),
      expect.anything(),
    );
  });
  await userEvent.click(screen.getByRole('button', { name: 'Cerrar sin datos' }));
  expect(screen.getByRole('dialog')).toBeInTheDocument();
});

it('con la cuenta suspendida no ofrece reasignar, pero cerrar sin datos sigue disponible', () => {
  const seen = '2030-01-02T02:00:00Z';
  const { unmount } = renderWithQueryClient(
    <MemoryRouter>
      <NoticeRow notice={{ ...notice, kind: 'shift_closed_early', seenAt: seen }} suspended />
    </MemoryRouter>,
  );
  expect(screen.queryByRole('button', { name: 'Cubrir el resto' })).not.toBeInTheDocument();
  unmount();
  renderWithQueryClient(
    <MemoryRouter>
      <NoticeRow notice={{ ...unsynced, seenAt: seen }} suspended />
    </MemoryRouter>,
  );
  expect(screen.getByRole('button', { name: 'Cerrar sin datos' })).toBeInTheDocument();
});

it('rechaza 4 caracteres y falta de confirmación, envía el motivo válido y conserva el 409', async () => {
  jest
    .mocked(apiPost)
    .mockRejectedValueOnce(
      new ApiError('conflicto', 409, { message: 'Los datos acaban de llegar' }),
    );
  const onClose = jest.fn();
  renderWithQueryClient(<CloseShiftDialog mode="sin-datos" shiftId="s1" onClose={onClose} />);
  const dialog = screen.getByRole('dialog');
  const submit = within(dialog).getByRole('button', { name: 'Cerrar sin datos' });
  const reason = screen.getByLabelText('Motivo del cierre');
  await userEvent.type(reason, 'abcd');
  await userEvent.click(submit);
  expect(screen.getByRole('alert')).toHaveTextContent('entre 5 y 500');
  expect(apiPost).not.toHaveBeenCalled();
  await userEvent.clear(reason);
  await userEvent.type(reason, 'Celular roto, se pierden los registros');
  await userEvent.click(submit);
  expect(screen.getByRole('alert')).toHaveTextContent('Confirmá');
  expect(apiPost).not.toHaveBeenCalled();
  await userEvent.click(screen.getByLabelText('Confirmo el cierre sin datos de este turno'));
  await userEvent.click(submit);
  expect(await screen.findByRole('alert')).toHaveTextContent('Los datos acaban de llegar');
  expect(apiPost).toHaveBeenCalledWith(
    '/turnos/s1/cerrar-sin-datos',
    { reason: 'Celular roto, se pierden los registros' },
    expect.anything(),
    expect.anything(),
  );
  expect(onClose).not.toHaveBeenCalled();
  expect(reason).toHaveValue('Celular roto, se pierden los registros');
  jest.mocked(apiPost).mockResolvedValueOnce({
    shiftId: 's1',
    closedWithoutDataAt: '2030-01-02T02:00:00Z',
    closedWithoutDataById: 'u1',
    reason: 'Celular roto',
  });
  await userEvent.click(submit);
  await waitFor(() => {
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

it('no envía un motivo de 501 caracteres ni espacios', async () => {
  renderWithQueryClient(<CloseShiftDialog mode="sin-datos" shiftId="s1" onClose={jest.fn()} />);
  const reason = screen.getByLabelText('Motivo del cierre');
  for (const value of [' '.repeat(5), 'a'.repeat(501)]) {
    fireEvent.change(reason, { target: { value } });
    await userEvent.click(screen.getByRole('button', { name: 'Cerrar sin datos' }));
    expect(apiPost).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('entre 5 y 500');
  }
});

/** Hace fallar solo la primera llamada a la API que cumpla `match`; el resto sigue como en beforeEach. */
function failFirst(match: (path: string) => boolean) {
  const serve = jest.mocked(apiGet).getMockImplementation();
  if (!serve) throw new Error('Falta el mock de apiGet');
  let failing = true;
  jest.mocked(apiGet).mockImplementation((path, schema) => {
    if (failing && match(path)) {
      failing = false;
      return Promise.reject(new Error('red'));
    }
    return serve(path, schema);
  });
}

it('resume cada aviso según su tipo: faltantes, inicio, vigilador y cierre', async () => {
  current = [
    { ...notice, id: 'n1', kind: 'round_missed', details: null },
    {
      ...notice,
      id: 'n2',
      kind: 'shift_not_started',
      details: { startsAt: '2030-01-01T21:30:00Z' },
    },
    { ...notice, id: 'n3', kind: 'shift_not_started', details: null },
    { ...notice, id: 'n4', kind: 'shift_without_guard', details: null },
    {
      ...notice,
      id: 'n5',
      kind: 'shift_closed_early',
      details: {
        closedAt: '2030-01-02T01:10:00Z',
        closedByName: 'Pedro Díaz',
        reason: 'Me descompuse',
      },
    },
    { ...notice, id: 'n6', kind: 'shift_closed_early', details: null },
    { ...notice, id: 'n7', kind: 'round_missed', details: { missingPoints: [] } },
  ];
  renderWithQueryClient(
    <MemoryRouter>
      <NoticesPage />
    </MemoryRouter>,
  );
  expect(await screen.findAllByText('No se registró la ronda')).toHaveLength(2);
  expect(
    screen.getByText(`Debía empezar a las ${clockTime('2030-01-01T21:30:00Z')} y no hay inicio`),
  ).toBeInTheDocument();
  expect(
    screen.getByText(`Debía empezar a las ${clockTime(notice.shift.startsAt)} y no hay inicio`),
  ).toBeInTheDocument();
  expect(screen.getByText('No tiene vigilador asignado')).toBeInTheDocument();
  expect(
    screen.getByText(
      `Cerrado a las ${clockTime('2030-01-02T01:10:00Z')} por Pedro Díaz: Me descompuse`,
    ),
  ).toBeInTheDocument();
  expect(screen.getByText('Cerrado antes de hora')).toBeInTheDocument();
});

it('un aviso resuelto sin motivo registrado lo dice al resumirse', async () => {
  const user = userEvent.setup();
  current = [
    { ...unsynced, status: 'resolved', resolution: null, resolvedAt: '2030-01-02T03:00:00Z' },
  ];
  renderWithQueryClient(
    <MemoryRouter>
      <NoticesPage />
    </MemoryRouter>,
  );
  await user.click(await screen.findByRole('button', { name: 'Resueltos' }));
  expect(await screen.findByText('Resuelto: sin motivo registrado')).toBeInTheDocument();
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
  window.history.pushState({}, '', '/');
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
  window.history.pushState({}, '', '/');
});

it('"Limpiar filtros" quita el tipo y el predio', async () => {
  const user = userEvent.setup();
  window.history.pushState({}, '', '/avisos?predio=p2');
  renderWithQueryClient(
    <MemoryRouter>
      <NoticesPage />
    </MemoryRouter>,
  );
  expect(await screen.findByRole('link', { name: /Turno sin sincronizar/ })).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: /Ronda incumplida/ })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Limpiar filtros' }));
  expect(await screen.findByRole('link', { name: /Ronda incumplida/ })).toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: 'Predio' })).toHaveValue('');
  window.history.pushState({}, '', '/');
});

it('si no cargan los predios, avisa y se puede reintentar', async () => {
  const user = userEvent.setup();
  failFirst((path) => path === '/predios');
  renderWithQueryClient(
    <MemoryRouter>
      <NoticesPage />
    </MemoryRouter>,
  );
  expect(await screen.findByText(/No pudimos cargar los predios/)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Reintentar' }));
  await waitFor(() => {
    expect(screen.queryByText(/No pudimos cargar los predios/)).not.toBeInTheDocument();
  });
  expect(screen.getByRole('combobox', { name: 'Predio' })).toBeEnabled();
});

it('si no carga la lista de avisos, avisa y se puede reintentar', async () => {
  const user = userEvent.setup();
  failFirst((path) => path.startsWith('/avisos?'));
  renderWithQueryClient(
    <MemoryRouter>
      <NoticesPage />
    </MemoryRouter>,
  );
  expect(await screen.findByText(/No pudimos cargar los avisos/)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect(await screen.findByRole('link', { name: /Ronda incumplida/ })).toBeInTheDocument();
});

it('sin avisos por ver, el filtro "Sin ver" lo dice', async () => {
  const user = userEvent.setup();
  const seen = '2030-01-02T02:00:00Z';
  current = [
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

it('cambiar cuántos avisos se ven por página pide otra página a la API', async () => {
  const user = userEvent.setup();
  renderWithQueryClient(
    <MemoryRouter>
      <NoticesPage />
    </MemoryRouter>,
  );
  await user.selectOptions(await screen.findByLabelText('Por página'), '20');
  await waitFor(() => {
    expect(apiGet).toHaveBeenCalledWith(
      '/avisos?estado=open&pagina=1&porPagina=20',
      expect.anything(),
    );
  });
});

it('Escape cierra el diálogo de cierre sin datos', async () => {
  const user = userEvent.setup();
  const onClose = jest.fn();
  renderWithQueryClient(<CloseShiftDialog mode="sin-datos" shiftId="s1" onClose={onClose} />);
  await user.keyboard('{Escape}');
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(apiPost).not.toHaveBeenCalled();
});

it('mientras se cierra el turno no se puede cancelar con Escape y el cierre llama a onClose una vez', async () => {
  const user = userEvent.setup();
  const onClose = jest.fn();
  const resolvers: ((value: unknown) => void)[] = [];
  jest.mocked(apiPost).mockImplementation(
    () =>
      new Promise((resolve) => {
        resolvers.push(resolve);
      }),
  );
  renderWithQueryClient(<CloseShiftDialog mode="sin-datos" shiftId="s1" onClose={onClose} />);
  await user.type(screen.getByLabelText('Motivo del cierre'), 'Celular roto, sin datos');
  await user.click(screen.getByLabelText('Confirmo el cierre sin datos de este turno'));
  await user.click(screen.getByRole('button', { name: 'Cerrar sin datos' }));
  expect(await screen.findByRole('button', { name: 'Cerrando…' })).toBeDisabled();
  await user.keyboard('{Escape}');
  expect(onClose).not.toHaveBeenCalled();
  act(() => {
    resolvers[0]?.({ shiftId: 's1' });
  });
  await waitFor(() => {
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

it('si el cierre falla sin un mensaje de la API, muestra el aviso genérico', async () => {
  const user = userEvent.setup();
  jest
    .mocked(apiPost)
    .mockRejectedValueOnce(new Error('red'))
    .mockRejectedValueOnce(new ApiError('servidor', 500, { detail: 'sin mensaje' }));
  renderWithQueryClient(<CloseShiftDialog mode="sin-datos" shiftId="s1" onClose={jest.fn()} />);
  await user.type(screen.getByLabelText('Motivo del cierre'), 'Celular roto, sin datos');
  await user.click(screen.getByLabelText('Confirmo el cierre sin datos de este turno'));
  await user.click(screen.getByRole('button', { name: 'Cerrar sin datos' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'No pudimos cerrar el turno. Volvé a intentar.',
  );
  await user.click(screen.getByRole('button', { name: 'Cerrar sin datos' }));
  await waitFor(() => {
    expect(apiPost).toHaveBeenCalledTimes(2);
  });
  expect(screen.getByRole('alert')).toHaveTextContent(
    'No pudimos cerrar el turno. Volvé a intentar.',
  );
});

it('si el aviso no carga, avisa y se puede reintentar', async () => {
  const user = userEvent.setup();
  failFirst((path) => path.startsWith('/avisos/'));
  mockDetail = true;
  renderWithQueryClient(
    <MemoryRouter initialEntries={['/avisos/n2']}>
      <ThemeProvider>
        <RoleLayout />
      </ThemeProvider>
    </MemoryRouter>,
  );
  expect(await screen.findByText(/No pudimos cargar el aviso/)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect(
    await screen.findByRole('heading', {
      name: 'Faltan datos: Turno sin sincronizar en Campo Los Álamos',
    }),
  ).toBeInTheDocument();
});
