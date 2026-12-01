import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { MemoryRouter } from 'react-router';
import type * as ReactRouter from 'react-router';
import { apiGet, apiPost } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import { useAccountSuspension } from '../cuenta/suspendida/use-account-suspension';
import { PanicBanner } from './panic-banner';
import { PanicDetailPage } from './panic-detail-page';
import { PanicListPage } from './panic-list-page';

jest.mock('@/lib/api-client', () => ({ apiGet: jest.fn(), apiPost: jest.fn() }));
jest.mock('../cuenta/suspendida/use-account-suspension', () => ({
  useAccountSuspension: jest.fn(() => false),
}));
jest.mock('@/features/mapa/site-location-map', () => ({
  ClientSitesMap: () => <p>Mapa de la alerta</p>,
}));
jest.mock('react-router', () => ({
  ...jest.requireActual<typeof ReactRouter>('react-router'),
  useParams: () => ({ id: '019cbfe6-bdb0-7000-8000-123456789012' }),
}));

const alert = {
  id: '019cbfe6-bdb0-7000-8000-123456789012',
  status: 'active' as const,
  channel: 'sms' as const,
  triggeredAt: '2026-10-13T06:10:00.000Z',
  receivedAt: '2026-10-13T06:25:00.000Z',
  confirmedAt: null,
  escalatedAt: null,
  site: { id: 'site', name: 'Depósito Ruta 9' },
  guard: { name: 'Pedro Díaz', phone: '+5493511234567' },
  timezone: 'America/Argentina/Buenos_Aires',
  authenticated: true,
  phoneMismatch: false,
  latitude: -31.4,
  longitude: -64.2,
  accuracyMeters: 20,
  confirmedBy: null,
  resolvedAt: null,
  resolvedBy: null,
  outcome: null,
  resolutionComment: null,
  smsDeliveries: [],
};

// Un vigilador dado de baja: el historial puede tener sus alertas y tiene que poder filtrarse.
const guard = {
  id: 'guard-1',
  firstName: 'Pedro',
  lastName: 'Díaz',
  email: 'pedro@example.com',
  phone: null,
  employeeNumber: null,
  role: 'guard',
  status: 'deactivated',
  invitationStatus: null,
};
const predio = { ...alert.site, company: { timezone: 'America/Argentina/Buenos_Aires' } };
const usersPage = {
  items: [guard],
  pagina: 1,
  total: 1,
  paginas: 1,
  resumen: { active: 0, invitation_pending: 0, invitation_failed: 0, deactivated: 1 },
};
/** Lo que responde la API a la lista de alertas: predios, usuarios y el listado. */
function mockListApi(list: unknown, sites: unknown[] = [predio]) {
  jest.mocked(apiGet).mockImplementation((path) => {
    if (path === '/predios') return Promise.resolve(sites);
    if (path.startsWith('/usuarios')) return Promise.resolve(usersPage);
    return Promise.resolve(list);
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(useAccountSuspension).mockReturnValue(false);
  localStorage.clear();
});

it('anuncia una alerta activa con texto, ícono y enlace, sin botón de sonido', () => {
  renderWithQueryClient(
    <MemoryRouter>
      <PanicBanner alerts={[alert]} count={1} />
    </MemoryRouter>,
  );
  expect(screen.getByRole('alert')).toHaveTextContent('Alerta de pánico · 1 activa');
  expect(screen.getByRole('alert')).toHaveAttribute('aria-live', 'assertive');
  expect(screen.getByRole('link', { name: 'Atender alerta' })).toHaveAttribute(
    'href',
    `/alertas-panico/${alert.id}`,
  );
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});

it('repite el tono y lo detiene cuando ya no hay activas', async () => {
  jest.useFakeTimers();
  const start = jest.fn();
  const close = jest.fn(() => Promise.resolve());
  const audio = {
    state: 'running',
    currentTime: 0,
    destination: {},
    resume: jest.fn(() => Promise.resolve()),
    close,
    createOscillator: () => ({
      connect: jest.fn(),
      frequency: { value: 0 },
      start,
      stop: jest.fn(),
    }),
    createGain: () => ({
      connect: jest.fn(),
      gain: { setValueAtTime: jest.fn(), exponentialRampToValueAtTime: jest.fn() },
    }),
  };
  const previous = window.AudioContext;
  Object.defineProperty(window, 'AudioContext', {
    configurable: true,
    writable: true,
    value: jest.fn(() => audio),
  });
  try {
    const view = renderWithQueryClient(
      <MemoryRouter>
        <PanicBanner alerts={[alert]} count={1} />
      </MemoryRouter>,
    );
    // El primer gesto en la página habilita el audio.
    fireEvent.pointerDown(document);
    await waitFor(() => {
      expect(audio.resume).toHaveBeenCalled();
    });
    // Con la alerta ya activa suena enseguida, sin esperar el próximo intervalo.
    await waitFor(() => {
      expect(start).toHaveBeenCalled();
    });
    // Habilitado el audio, los gestos siguientes ya no lo tocan.
    fireEvent.pointerDown(document);
    expect(audio.resume).toHaveBeenCalledTimes(1);
    const initial = start.mock.calls.length;
    act(() => {
      jest.advanceTimersByTime(8000);
    });
    expect(start).toHaveBeenCalledTimes(initial + 2);
    view.rerender(
      <MemoryRouter>
        <PanicBanner alerts={[]} count={0} />
      </MemoryRouter>,
    );
    act(() => {
      jest.advanceTimersByTime(8000);
    });
    expect(start).toHaveBeenCalledTimes(initial + 2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    view.unmount();
    expect(close).toHaveBeenCalledTimes(1);
  } finally {
    Object.defineProperty(window, 'AudioContext', {
      configurable: true,
      writable: true,
      value: previous,
    });
    jest.useRealTimers();
  }
});

it('suena tras el primer gesto aunque los efectos se remonten en modo estricto', () => {
  jest.useFakeTimers();
  const previous = window.AudioContext;
  const start = jest.fn();
  const contexts: { state: string }[] = [];
  Object.defineProperty(window, 'AudioContext', {
    configurable: true,
    writable: true,
    value: jest.fn(() => {
      const audio = {
        state: 'running',
        currentTime: 0,
        destination: {},
        resume: () => Promise.resolve(),
        close: () => {
          audio.state = 'closed';
          return Promise.resolve();
        },
        createOscillator: () => ({
          connect: jest.fn(),
          frequency: { value: 0 },
          start,
          stop: jest.fn(),
        }),
        createGain: () => ({
          connect: jest.fn(),
          gain: { setValueAtTime: jest.fn(), exponentialRampToValueAtTime: jest.fn() },
        }),
      };
      contexts.push(audio);
      return audio;
    }),
  });
  try {
    const view = render(
      <StrictMode>
        <MemoryRouter>
          <PanicBanner alerts={[alert]} count={1} />
        </MemoryRouter>
      </StrictMode>,
    );
    fireEvent.pointerDown(document);
    act(() => {
      jest.advanceTimersByTime(4000);
    });
    expect(start).toHaveBeenCalledTimes(1);
    expect(contexts.map((audio) => audio.state)).toEqual(['running']);
    view.unmount();
  } finally {
    Object.defineProperty(window, 'AudioContext', {
      configurable: true,
      writable: true,
      value: previous,
    });
    jest.useRealTimers();
  }
});

it('muestra las dos horas y el canal, teléfono, y exige confirmar antes de resolver', async () => {
  jest.mocked(apiGet).mockResolvedValue(alert);
  renderWithQueryClient(
    <MemoryRouter>
      <PanicDetailPage />
    </MemoryRouter>,
  );
  expect(
    await screen.findByText('Enviada por SMS a las 03:10, recibida por la plataforma a las 03:25'),
  ).toBeInTheDocument();
  expect(screen.getByRole('link', { name: /Llamar al vigilador/ })).toHaveAttribute(
    'href',
    'tel:+5493511234567',
  );
  expect(screen.getByRole('button', { name: 'Resolver alerta' })).toBeDisabled();
  expect(screen.getByText('Primero confirmá la alerta para poder resolverla.')).toBeInTheDocument();
});

it('confirma y refresca el estado del detalle', async () => {
  const confirmed = {
    ...alert,
    status: 'confirmed',
    confirmedAt: alert.receivedAt,
    confirmedBy: { id: 'laura', name: 'Laura Gómez' },
  };
  jest.mocked(apiGet).mockResolvedValueOnce(alert).mockResolvedValue(confirmed);
  jest.mocked(apiPost).mockResolvedValue(confirmed);
  renderWithQueryClient(
    <MemoryRouter>
      <PanicDetailPage />
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Confirmar alerta' }));
  expect(await screen.findByText(/Laura Gómez/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Resolver alerta' })).toBeEnabled();
  expect(apiPost).toHaveBeenCalledWith(
    `/alertas-panico/${alert.id}/confirmar`,
    {},
    expect.anything(),
    expect.anything(),
  );
});

it('valida el diálogo y resuelve una alerta confirmada por otra persona', async () => {
  jest.mocked(apiGet).mockResolvedValue({
    ...alert,
    status: 'confirmed',
    confirmedAt: alert.receivedAt,
    confirmedBy: { id: 'laura', name: 'Laura Gómez' },
  });
  jest.mocked(apiPost).mockResolvedValue({ ...alert, status: 'resolved' });
  renderWithQueryClient(
    <MemoryRouter>
      <PanicDetailPage />
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Resolver alerta' }));
  expect(screen.getByRole('dialog', { name: 'Resolver alerta de pánico' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Guardar resolución' }));
  expect(screen.getByText('Elegí un resultado.')).toBeInTheDocument();
  expect(apiPost).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Resultado'), { target: { value: 'test' } });
  fireEvent.change(screen.getByLabelText('Comentario'), { target: { value: 'cort' } });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar resolución' }));
  expect(screen.getByLabelText('Comentario')).toHaveAttribute('aria-invalid', 'true');
  expect(apiPost).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Comentario'), {
    target: { value: 'Prueba de capacitación' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar resolución' }));
  await waitFor(() => {
    expect(apiPost).toHaveBeenCalledWith(
      `/alertas-panico/${alert.id}/resolver`,
      { outcome: 'test', comment: 'Prueba de capacitación' },
      expect.anything(),
      expect.anything(),
    );
  });
});

it('abre en lo que falta resolver y muestra la respuesta de cada alerta', async () => {
  mockListApi({
    items: [
      alert,
      {
        ...alert,
        id: '019cbfe6-bdb0-7000-8000-123456789013',
        status: 'confirmed',
        confirmedAt: '2026-10-13T06:26:30.000Z',
        confirmedBy: { id: 'laura', name: 'Laura Gómez' },
      },
    ],
    total: 2,
    activeCount: 1,
    openCount: 2,
    page: 1,
    pageSize: 10,
  });
  renderWithQueryClient(
    <MemoryRouter>
      <PanicListPage />
    </MemoryRouter>,
  );
  expect(await screen.findByRole('button', { name: 'Sin resolver (2)' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(apiGet).toHaveBeenCalledWith(
    '/alertas-panico?pagina=1&porPagina=10&estado=open',
    expect.anything(),
  );
  expect(screen.getByText('en 1 min 30 s')).toBeVisible();
  expect(screen.getByText(/Sin respuesta hace/)).toBeVisible();
  expect(screen.getAllByText(/Sin resolver hace/)).toHaveLength(2);
});

it('filtra el historial por predio y estado', async () => {
  mockListApi({ items: [alert], total: 1, activeCount: 1, page: 1, pageSize: 25 });
  renderWithQueryClient(
    <MemoryRouter>
      <PanicListPage />
    </MemoryRouter>,
  );
  await screen.findByRole('link', { name: alert.site.name });
  fireEvent.change(screen.getByRole('combobox', { name: 'Predio' }), { target: { value: 'site' } });
  fireEvent.click(screen.getByRole('button', { name: 'Confirmadas' }));
  await waitFor(() => {
    expect(apiGet).toHaveBeenCalledWith(
      '/alertas-panico?pagina=1&porPagina=10&estado=confirmed&predio=site',
      expect.anything(),
    );
  });
});

it('filtra el historial por vigilador, también si ya fue dado de baja', async () => {
  mockListApi({ items: [alert], total: 1, activeCount: 1, page: 1, pageSize: 25 });
  renderWithQueryClient(
    <MemoryRouter>
      <PanicListPage />
    </MemoryRouter>,
  );
  await screen.findByRole('link', { name: alert.site.name });
  expect(apiGet).toHaveBeenCalledWith(
    '/usuarios?rol=guard&orden=nombre&sentido=asc&porPagina=50&pagina=1',
    expect.anything(),
  );
  fireEvent.change(screen.getByRole('combobox', { name: 'Vigilador' }), {
    target: { value: guard.id },
  });
  await waitFor(() => {
    expect(apiGet).toHaveBeenCalledWith(
      `/alertas-panico?pagina=1&porPagina=10&estado=open&vigilador=${guard.id}`,
      expect.anything(),
    );
  });
});

it('filtra el historial por fecha de envío', async () => {
  mockListApi({ items: [alert], total: 1, activeCount: 1, page: 1, pageSize: 25 });
  renderWithQueryClient(
    <MemoryRouter>
      <PanicListPage />
    </MemoryRouter>,
  );
  await screen.findByRole('link', { name: alert.site.name });
  fireEvent.change(screen.getByLabelText('Enviadas desde'), { target: { value: '2026-10-01' } });
  await waitFor(() => {
    expect(apiGet).toHaveBeenCalledWith(
      '/alertas-panico?pagina=1&porPagina=10&estado=open&desde=2026-10-01',
      expect.anything(),
    );
  });
});

it('con la cuenta suspendida no pide predios ni vigiladores y deshabilita esos filtros', async () => {
  jest.mocked(useAccountSuspension).mockReturnValue(true);
  mockListApi({ items: [alert], total: 1, activeCount: 1, page: 1, pageSize: 25 });
  renderWithQueryClient(
    <MemoryRouter>
      <PanicListPage />
    </MemoryRouter>,
  );
  await screen.findByRole('link', { name: alert.site.name });
  expect(apiGet).not.toHaveBeenCalledWith('/predios', expect.anything());
  expect(apiGet).not.toHaveBeenCalledWith(expect.stringMatching(/^\/usuarios/), expect.anything());
  expect(screen.getByRole('combobox', { name: 'Predio' })).toBeDisabled();
  expect(screen.getByRole('combobox', { name: 'Vigilador' })).toBeDisabled();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('si la página queda vacía (se atendió la última), vuelve a la última con alertas', async () => {
  // La página 1 todavía cuenta 4 alertas; al pedir la 2, la última ya no está y quedan 3.
  jest.mocked(apiGet).mockImplementation((path) => {
    if (path === '/predios') return Promise.resolve([predio]);
    if (path.startsWith('/usuarios')) return Promise.resolve(usersPage);
    const second = new URLSearchParams(path.split('?')[1]).get('pagina') === '2';
    return Promise.resolve({
      items: second ? [] : [alert],
      total: second ? 3 : 4,
      activeCount: 3,
      page: second ? 2 : 1,
      pageSize: 3,
    });
  });
  renderWithQueryClient(
    <MemoryRouter>
      <PanicListPage />
    </MemoryRouter>,
  );
  await screen.findByRole('link', { name: alert.site.name });
  fireEvent.change(screen.getByLabelText('Por página'), { target: { value: '3' } });
  fireEvent.click(await screen.findByRole('button', { name: 'Página 2' }));
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Página 1' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });
  expect(screen.getByRole('link', { name: alert.site.name })).toBeInTheDocument();
});

it('muestra la indicación preparada para una alerta SMS no verificada', async () => {
  jest.mocked(apiGet).mockResolvedValue({ ...alert, authenticated: false, phoneMismatch: true });
  renderWithQueryClient(
    <MemoryRouter>
      <PanicDetailPage />
    </MemoryRouter>,
  );
  expect(
    await screen.findByText('No verificada. Atendé la alerta igualmente.'),
  ).toBeInTheDocument();
  expect(screen.getByText('Por SMS')).toBeVisible();
  expect(screen.getByText('El número no coincide')).toBeVisible();
});

it('indica SMS, falta de verificación y número diferente también en el listado', async () => {
  mockListApi(
    {
      items: [{ ...alert, authenticated: false, phoneMismatch: true }],
      total: 1,
      page: 1,
      pageSize: 25,
      activeCount: 1,
    },
    [],
  );
  renderWithQueryClient(
    <MemoryRouter>
      <PanicListPage />
    </MemoryRouter>,
  );
  expect(await screen.findByText('SMS, en 15 min 0 s')).toBeVisible();
  expect(screen.getByText('No verificada')).toBeVisible();
  expect(screen.getByText('El número no coincide')).toBeVisible();
});
