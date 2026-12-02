import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { PAGE_SIZES, DEFAULT_PAGE_SIZE } from '@garita/shared';
import { renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { apiGet } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import { PanicListPage } from './panic-list-page';
import { useActivePanicAlerts } from './queries';

jest.mock('@/lib/api-client', () => ({ apiGet: jest.fn(), apiPost: jest.fn() }));
jest.mock('../cuenta/suspendida/use-account-suspension', () => ({
  useAccountSuspension: jest.fn(() => false),
}));
jest.mock('@/features/mapa/site-location-map', () => ({
  ClientSitesMap: () => <p>Mapa de la alerta</p>,
}));

const predio = {
  id: 'site',
  name: 'Depósito Ruta 9',
  company: { timezone: 'America/Argentina/Buenos_Aires' },
};
const alert = {
  id: '019cbfe6-bdb0-7000-8000-123456789012',
  status: 'active' as const,
  channel: 'sms' as const,
  triggeredAt: '2026-10-13T06:10:00.000Z',
  receivedAt: '2026-10-13T06:25:00.000Z',
  confirmedAt: null,
  escalatedAt: null,
  site: { id: 'site', name: 'Depósito Ruta 9' },
  guard: { name: 'Pedro Díaz', phone: null },
  authenticated: true,
  phoneMismatch: false,
  confirmedBy: null,
  resolvedAt: null,
  outcome: null,
};
const page = (items: unknown[], total = items.length) => ({
  items,
  total,
  activeCount: 0,
  openCount: 0,
  page: 1,
  pageSize: 10,
});

function listApi(list: (path: string) => unknown) {
  jest.mocked(apiGet).mockImplementation((path) => {
    if (path === '/predios') return Promise.resolve([predio]);
    if (path.startsWith('/usuarios')) {
      return Promise.resolve({ items: [], pagina: 1, total: 0, paginas: 1, resumen: {} });
    }
    return Promise.resolve(list(path));
  });
}

function renderList() {
  return renderWithQueryClient(
    <MemoryRouter>
      <PanicListPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('PanicListPage, estados de la lista', () => {
  it('si no se puede cargar, avisa y reintenta la consulta', async () => {
    jest.mocked(apiGet).mockImplementation((path) => {
      if (path === '/predios') return Promise.resolve([predio]);
      if (path.startsWith('/usuarios'))
        return Promise.resolve({ items: [], pagina: 1, total: 0, paginas: 1, resumen: {} });
      return Promise.reject(new Error('caído'));
    });
    renderList();
    expect(await screen.findByText('No se pudieron cargar las alertas.')).toBeInTheDocument();
    listApi(() => page([alert]));
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByRole('link', { name: 'Depósito Ruta 9' })).toBeInTheDocument();
  });

  it('sin alertas sin resolver lo dice, y con filtros ofrece quitarlos', async () => {
    listApi(() => page([]));
    renderList();
    expect(await screen.findByText('No hay alertas sin resolver')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Quitar los filtros' })).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole('combobox', { name: 'Predio' }), {
      target: { value: 'site' },
    });
    expect(await screen.findByText('No hay alertas para estos filtros')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Quitar los filtros' }));
    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: 'Predio' })).toHaveValue('');
    });
  });

  it('con otro estado y sin resultados no ofrece quitar filtros', async () => {
    listApi(() => page([]));
    renderList();
    await screen.findByText('No hay alertas sin resolver');
    fireEvent.click(screen.getByRole('button', { name: 'Todas' }));
    expect(await screen.findByText('No hay alertas para estos filtros')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Quitar los filtros' })).not.toBeInTheDocument();
  });

  it('cada alerta muestra cómo llegó: por app o por SMS', async () => {
    listApi(() => page([{ ...alert, id: '019cbfe6-bdb0-7000-8000-000000000001', channel: 'app' }]));
    renderList();
    expect(await screen.findByText('App, en 15 min 0 s')).toBeInTheDocument();
  });

  it('resume el estado de cada alerta: confirmada por quien, sin respuesta y resultado', async () => {
    listApi(() =>
      page([
        {
          ...alert,
          id: '019cbfe6-bdb0-7000-8000-000000000002',
          status: 'confirmed',
          confirmedAt: '2026-10-13T06:20:00.000Z',
          confirmedBy: { id: 'u9', name: 'Lucía Paz' },
        },
        {
          ...alert,
          id: '019cbfe6-bdb0-7000-8000-000000000003',
          status: 'confirmed',
          confirmedAt: '2026-10-13T06:21:00.000Z',
        },
        {
          ...alert,
          id: '019cbfe6-bdb0-7000-8000-000000000004',
          status: 'resolved',
          resolvedAt: '2026-10-13T07:00:00.000Z',
          outcome: 'real_emergency',
        },
        {
          ...alert,
          id: '019cbfe6-bdb0-7000-8000-000000000005',
          status: 'resolved',
          resolvedAt: '2026-10-13T07:00:00.000Z',
        },
      ]),
    );
    renderList();
    expect(await screen.findByText('Lucía Paz')).toBeInTheDocument();
    expect(screen.getAllByText(/SMS, en 15 min 0 s/)).toHaveLength(4);
    expect(screen.getByText('Emergencia real')).toBeInTheDocument();
    expect(screen.getByText('—')).toBeInTheDocument();
    // Las dos confirmadas que no están resueltas muestran cuánto llevan sin resolverse.
    expect(screen.getAllByText(/Sin resolver hace/)).toHaveLength(2);
  });

  it('una alerta activa sin respuesta muestra cuánto lleva sin atenderse', async () => {
    listApi(() => page([alert]));
    renderList();
    expect(await screen.findByText(/Sin respuesta hace/)).toBeInTheDocument();
    expect(screen.getByText(/Sin resolver hace/)).toBeInTheDocument();
  });

  it('cambiar el tamaño de página vuelve a la primera página con ese tamaño', async () => {
    listApi(() => page([alert], 30));
    renderList();
    await screen.findByRole('link', { name: 'Depósito Ruta 9' });
    const size = PAGE_SIZES.find((value) => value !== DEFAULT_PAGE_SIZE) ?? PAGE_SIZES[0];
    fireEvent.change(screen.getByRole('combobox', { name: 'Por página' }), {
      target: { value: String(size) },
    });
    await waitFor(() => {
      expect(apiGet).toHaveBeenLastCalledWith(
        `/alertas-panico?pagina=1&porPagina=${String(size)}&estado=open`,
        expect.anything(),
      );
    });
  });

  it('el reloj de la lista avanza cada 15 segundos sin esperar una respuesta nueva', async () => {
    jest.useFakeTimers({ now: new Date('2026-10-13T06:30:00.000Z') });
    try {
      listApi(() => page([alert]));
      renderList();
      const before = (await screen.findByText(/Sin resolver hace/)).textContent;
      act(() => {
        jest.setSystemTime(new Date('2026-10-13T08:30:00.000Z'));
        jest.advanceTimersByTime(15_000);
      });
      expect(screen.getByText(/Sin resolver hace/).textContent).not.toBe(before);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('useActivePanicAlerts', () => {
  function wrapperFor(client: QueryClient) {
    return ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
  }

  it('pide las activas y espacia el sondeo cuando la consulta falla', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    jest.mocked(apiGet).mockResolvedValue(page([alert], 1));
    const { result, unmount } = renderHook(() => useActivePanicAlerts(true), {
      wrapper: wrapperFor(client),
    });
    await waitFor(() => {
      expect(result.current.data?.total).toBe(1);
    });
    expect(apiGet).toHaveBeenCalledWith(
      '/alertas-panico?estado=active&porPagina=50',
      expect.anything(),
    );
    const options = client.getQueryCache().find({ queryKey: ['panico', 'active'] })?.options;
    const interval = options?.refetchInterval as (query: { state: { status: string } }) => number;
    expect(interval({ state: { status: 'success' } })).toBe(15_000);
    expect(interval({ state: { status: 'error' } })).toBe(60_000);
    unmount();
  });

  it('no consulta mientras no esté habilitado', () => {
    const client = new QueryClient();
    renderHook(() => useActivePanicAlerts(false), { wrapper: wrapperFor(client) });
    expect(apiGet).not.toHaveBeenCalled();
  });
});
