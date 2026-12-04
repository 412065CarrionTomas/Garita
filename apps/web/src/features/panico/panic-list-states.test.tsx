import { act, fireEvent, renderHook, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { PAGE_SIZES, DEFAULT_PAGE_SIZE } from '@garita/shared';
import type { panicAlertSummarySchema } from '@garita/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { z } from 'zod';
import { apiGet } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import { PanicListPage } from './panic-list-page';
import { useActivePanicAlerts } from './queries';
import { useAccountSuspension } from '../cuenta/suspendida/use-account-suspension';

jest.mock('@/lib/api-client', () => ({ apiGet: jest.fn(), apiPost: jest.fn() }));
jest.mock('../cuenta/suspendida/use-account-suspension', () => ({
  useAccountSuspension: jest.fn(() => false),
}));

type PanicAlertSummary = z.infer<typeof panicAlertSummarySchema>;

const predio = {
  id: 'site',
  name: 'Depósito Ruta 9',
  company: { timezone: 'America/Argentina/Buenos_Aires' },
};
const alert: PanicAlertSummary = {
  id: '019cbfe6-bdb0-7000-8000-123456789012',
  status: 'active',
  channel: 'sms',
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
const page = (items: PanicAlertSummary[], total = items.length) => ({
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

/** Avanza el reloj falso y deja correr las respuestas pendientes (waitFor con timers falsos también avanza el reloj). */
async function advanceClock(ms: number) {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  jest.resetAllMocks();
  // resetAllMocks también borra el valor de la fábrica: se vuelve a fijar sin suspensión.
  jest.mocked(useAccountSuspension).mockReturnValue(false);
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
    listApi(() =>
      page([{ ...alert, id: '019cbfe6-bdb0-7000-8000-000000000001', channel: 'internet' }]),
    );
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
          confirmedAt: '2026-10-13T06:30:00.000Z',
          confirmedBy: { id: 'u9', name: 'Lucía Paz' },
        },
        {
          ...alert,
          id: '019cbfe6-bdb0-7000-8000-000000000003',
          status: 'confirmed',
          confirmedAt: '2026-10-13T06:31:00.000Z',
        },
        {
          ...alert,
          id: '019cbfe6-bdb0-7000-8000-000000000004',
          status: 'resolved',
          confirmedAt: '2026-10-13T06:32:00.000Z',
          resolvedAt: '2026-10-13T07:00:00.000Z',
          outcome: 'real_emergency',
        },
        {
          ...alert,
          id: '019cbfe6-bdb0-7000-8000-000000000005',
          status: 'resolved',
          confirmedAt: '2026-10-13T06:32:00.000Z',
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
    // Confirmada por alguien sin nombre: la respuesta dice "Confirmada" y cuánto tardó.
    expect(screen.getByText('en 6 min 0 s').parentElement).toHaveTextContent(
      /^Confirmada en 6 min 0 s$/,
    );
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
    // Hay que estar en otra página para que el reset a la primera se note.
    fireEvent.click(screen.getByRole('button', { name: 'Página 2' }));
    await waitFor(() => {
      expect(apiGet).toHaveBeenLastCalledWith(
        expect.stringContaining('pagina=2&'),
        expect.anything(),
      );
    });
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
    let view: ReturnType<typeof renderList> | undefined;
    try {
      listApi(() => page([alert]));
      view = renderList();
      await advanceClock(0);
      expect(screen.getByText('Sin resolver hace 20 min 0 s')).toBeInTheDocument();
      await advanceClock(15_000);
      expect(screen.getByText('Sin resolver hace 20 min 15 s')).toBeInTheDocument();
    } finally {
      // Antes de restaurar los timers: el sondeo de la lista sigue programado mientras montada.
      view?.unmount();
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

  it('pide las activas y sondea cada 15 s, y cada 60 s después de un error', async () => {
    jest.useFakeTimers();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    jest.mocked(apiGet).mockResolvedValue(page([alert], 1));
    let unmount: (() => void) | undefined;
    try {
      const hook = renderHook(() => useActivePanicAlerts(true), { wrapper: wrapperFor(client) });
      unmount = hook.unmount;
      const { result } = hook;
      await advanceClock(0);
      expect(result.current.data?.total).toBe(1);
      expect(apiGet).toHaveBeenCalledWith(
        '/alertas-panico?estado=active&porPagina=50',
        expect.anything(),
      );
      expect(apiGet).toHaveBeenCalledTimes(1);

      await advanceClock(15_000);
      expect(apiGet).toHaveBeenCalledTimes(2);

      // Desde ahora la consulta falla: el sondeo se espacia a 60 s.
      jest.mocked(apiGet).mockRejectedValue(new Error('500'));
      await advanceClock(15_000);
      expect(apiGet).toHaveBeenCalledTimes(3);
      await advanceClock(15_000);
      expect(apiGet).toHaveBeenCalledTimes(3);
      // El borde exacto: a los 60 s del fallo, ni un milisegundo antes.
      await advanceClock(44_999);
      expect(apiGet).toHaveBeenCalledTimes(3);
      await advanceClock(1);
      expect(apiGet).toHaveBeenCalledTimes(4);
    } finally {
      unmount?.();
      jest.useRealTimers();
    }
  });

  it('no consulta mientras no esté habilitado', () => {
    const client = new QueryClient();
    renderHook(() => useActivePanicAlerts(false), { wrapper: wrapperFor(client) });
    expect(apiGet).not.toHaveBeenCalled();
  });
});
