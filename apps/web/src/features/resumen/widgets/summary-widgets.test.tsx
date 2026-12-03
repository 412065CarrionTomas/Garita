import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { LayoutItem } from '@garita/shared';
import type { AccountStateResponse } from '@garita/shared';
import { apiGet, ApiError } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import { createSummaryApi } from '@/test/summary-api';
import { AccountWidget } from './account-widget';
import { IncidentsWidget } from './incidents-widget';
import { ShiftsTodayWidget } from './shifts-today-widget';
import { summaryWidget } from './registry';

jest.mock('@/lib/api-client', () => {
  const actual: Record<string, unknown> = jest.requireActual('@/lib/api-client');
  return { ApiError: actual.ApiError, apiGet: jest.fn(), apiPut: jest.fn(), apiDelete: jest.fn() };
});
jest.mock('recharts', () => {
  const Empty = () => null;
  return new Proxy({}, { get: () => Empty });
});

const api = createSummaryApi();

function item(overrides: Partial<LayoutItem> = {}): LayoutItem {
  return {
    id: 'incidents',
    x: 0,
    y: 0,
    w: 32,
    h: 72,
    hidden: false,
    presentation: 'bars',
    settings: {},
    ...overrides,
  };
}

const account: AccountStateResponse = {
  status: 'active',
  suspensionReason: null,
  trialEndsAt: null,
  trialDaysLeft: null,
  graceEndsAt: null,
  graceDaysLeft: null,
  amountDue: null,
  guardLimit: 20,
  guardsCounted: 18,
};

beforeEach(() => {
  api.reset();
  jest.mocked(apiGet).mockReset();
  jest.mocked(apiGet).mockImplementation((path: string) => api.respond(path));
});

function mockAccount(overrides: Partial<AccountStateResponse>) {
  jest
    .mocked(apiGet)
    .mockImplementation((path: string) =>
      path.startsWith('/cuenta/estado')
        ? Promise.resolve({ ...account, ...overrides })
        : api.respond(path),
    );
}

describe('AccountWidget', () => {
  it('muestra el estado de carga mientras llega la cuenta', () => {
    jest.mocked(apiGet).mockReturnValue(new Promise(() => undefined));
    renderWithQueryClient(<AccountWidget />);
    expect(
      screen.getByRole('status', { name: 'Cargando el estado de la cuenta' }),
    ).toBeInTheDocument();
  });

  it('ofrece reintentar cuando la cuenta no se puede cargar', async () => {
    jest
      .mocked(apiGet)
      .mockRejectedValueOnce(new ApiError('falla', 500))
      .mockResolvedValueOnce(account);
    renderWithQueryClient(<AccountWidget />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No pudimos cargar el estado de la cuenta.',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Activa')).toBeInTheDocument();
  });

  it('activa: muestra la tilde, los vigiladores del plan y cuántos lugares quedan', async () => {
    renderWithQueryClient(<AccountWidget />);
    expect(await screen.findByText('Activa')).toBeInTheDocument();
    expect(screen.getByText('18 / 20')).toBeInTheDocument();
    expect(screen.getByText('Quedan 2')).toBeInTheDocument();
    expect(screen.queryByText('Prueba')).not.toBeInTheDocument();
    expect(screen.queryByText('Gracia')).not.toBeInTheDocument();
  });

  it('sin lugares libres lo dice en el sello', async () => {
    mockAccount({ guardsCounted: 20 });
    renderWithQueryClient(<AccountWidget />);
    expect(await screen.findByText('Sin lugares')).toBeInTheDocument();
  });

  it('con un solo lugar libre lo dice en singular', async () => {
    mockAccount({ guardsCounted: 19 });
    renderWithQueryClient(<AccountWidget />);
    expect(await screen.findByText('Queda 1')).toBeInTheDocument();
  });

  it('con más vigiladores que el límite no muestra un sello de lugares', async () => {
    mockAccount({ guardsCounted: 12 });
    renderWithQueryClient(<AccountWidget />);
    expect(await screen.findByText('12 / 20')).toBeInTheDocument();
    expect(screen.queryByText(/Quedan|Queda 1|Sin lugares/)).not.toBeInTheDocument();
  });

  it('en prueba muestra los días que quedan, en singular para el último', async () => {
    mockAccount({ status: 'trial', trialDaysLeft: 1 });
    renderWithQueryClient(<AccountWidget />);
    expect(await screen.findByText('En prueba')).toBeInTheDocument();
    expect(screen.getByText('Queda 1 día')).toBeInTheDocument();
  });

  it('en prueba sin días calculados no muestra el dato de prueba', async () => {
    mockAccount({ status: 'trial', trialDaysLeft: null });
    renderWithQueryClient(<AccountWidget />);
    expect(await screen.findByText('En prueba')).toBeInTheDocument();
    expect(screen.queryByText('Prueba')).not.toBeInTheDocument();
  });

  it('con pago pendiente muestra los días de gracia', async () => {
    mockAccount({ status: 'grace', graceDaysLeft: 5 });
    renderWithQueryClient(<AccountWidget />);
    expect(await screen.findByText('Pago pendiente')).toBeInTheDocument();
    expect(screen.getByText('Quedan 5 días')).toBeInTheDocument();
  });

  it('suspendida no muestra días ni tilde', async () => {
    mockAccount({ status: 'suspended', suspensionReason: 'grace_expired', guardsCounted: 0 });
    renderWithQueryClient(<AccountWidget />);
    expect(await screen.findByText('Suspendida')).toBeInTheDocument();
    expect(screen.queryByText(/Quedan|Queda/)).not.toBeInTheDocument();
  });

  it('con límite cero no divide por cero', async () => {
    mockAccount({ guardLimit: 0, guardsCounted: 0 });
    renderWithQueryClient(<AccountWidget />);
    expect(await screen.findByText('0 / 0')).toBeInTheDocument();
    expect(screen.getByText('Sin lugares')).toBeInTheDocument();
  });
});

describe('IncidentsWidget', () => {
  it('muestra el estado de carga y el de error con reintento', async () => {
    jest.mocked(apiGet).mockReturnValueOnce(new Promise(() => undefined));
    const { unmount } = renderWithQueryClient(<IncidentsWidget item={item()} />);
    expect(screen.getByRole('status', { name: 'Cargando los incidentes' })).toBeInTheDocument();
    unmount();

    jest.mocked(apiGet).mockRejectedValueOnce(new ApiError('falla', 500));
    renderWithQueryClient(<IncidentsWidget item={item()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos cargar los incidentes.');
  });

  it('suma los incidentes del período, ordena por cantidad y oculta los tipos en cero', async () => {
    renderWithQueryClient(<IncidentsWidget item={item({ settings: { period: '7d' } })} />);
    expect(screen.getByText('Incidentes · 7 días')).toBeInTheDocument();
    expect(await screen.findByText('8')).toBeInTheDocument();
    expect(screen.getByText(/incidentes en/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Reporte →' })).toHaveAttribute(
      'href',
      '/incidentes-y-respuesta',
    );

    const table = screen.getByRole('table', { name: 'Incidentes por tipo' });
    const names = within(table)
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getAllByRole('cell')[0]?.textContent);
    expect(names).toEqual(['Persona sospechosa', 'Intrusión']);
  });

  it('avisa los incidentes sin clasificar y usa el singular con un solo incidente', async () => {
    jest.mocked(apiGet).mockImplementation((path: string) => {
      if (!path.startsWith('/reportes/incidentes')) return api.respond(path);
      return Promise.resolve({
        desde: '2026-10-25',
        hasta: '2026-11-24',
        timezone: 'UTC',
        total: 1,
        byType: [{ id: 'intrusion', name: 'Intrusión', value: 1 }],
        byTimeBand: [],
        bySite: [],
        byClassification: [],
        pending: { count: 0, oldestAt: null, oldestAgeMs: null },
        filters: { sites: [], clients: [] },
      });
    });
    renderWithQueryClient(<IncidentsWidget item={item()} />);
    expect(await screen.findByText(/incidente en/)).toBeInTheDocument();
    expect(screen.queryByText(/sin clasificar/)).not.toBeInTheDocument();
    expect(screen.getByText('Incidentes · 30 días')).toBeInTheDocument();
  });

  it('muestra la cantidad sin clasificar en la cabecera', async () => {
    renderWithQueryClient(<IncidentsWidget item={item()} />);
    expect(await screen.findByText('2 sin clasificar')).toBeInTheDocument();
  });
});

describe('ShiftsTodayWidget', () => {
  it('muestra el estado de carga y el de error', async () => {
    jest.mocked(apiGet).mockReturnValueOnce(new Promise(() => undefined));
    const { unmount } = renderWithQueryClient(
      <ShiftsTodayWidget item={item({ id: 'shiftsToday' })} />,
    );
    expect(screen.getByRole('status', { name: 'Cargando los turnos de hoy' })).toBeInTheDocument();
    unmount();

    jest.mocked(apiGet).mockRejectedValueOnce(new ApiError('falla', 500));
    renderWithQueryClient(<ShiftsTodayWidget item={item({ id: 'shiftsToday' })} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No pudimos cargar los turnos de hoy.',
    );
  });

  it('cuenta los turnos del día por estado', async () => {
    renderWithQueryClient(
      <ShiftsTodayWidget item={item({ id: 'shiftsToday', presentation: 'table' })} />,
    );
    expect(await screen.findByText('2 en total')).toBeInTheDocument();
    const table = screen.getByRole('table', { name: 'Turnos de hoy por estado' });
    expect(table).not.toHaveClass('sr-only');
    const rows = within(table)
      .getAllByRole('row')
      .slice(1)
      .map((row) =>
        within(row)
          .getAllByRole('cell')
          .map((cell) => cell.textContent),
      );
    expect(rows).toEqual([
      ['En curso', '1', '50 %'],
      ['Sin cobertura', '1', '50 %'],
    ]);
  });

  it('sin turnos hoy avisa que no hay datos', async () => {
    jest
      .mocked(apiGet)
      .mockImplementation((path: string) =>
        path.startsWith('/supervision/turnos') ? Promise.resolve([]) : api.respond(path),
      );
    renderWithQueryClient(<ShiftsTodayWidget item={item({ id: 'shiftsToday' })} />);
    expect(await screen.findByText('Sin datos en el período.')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText('0 en total')).toBeInTheDocument();
    });
  });
});

describe('summaryWidget', () => {
  it('devuelve el componente del bloque del catálogo', () => {
    expect(summaryWidget('account')).toBe(AccountWidget);
    expect(summaryWidget('incidents')).toBe(IncidentsWidget);
    expect(summaryWidget('shiftsToday')).toBe(ShiftsTodayWidget);
  });

  it('no confunde un id desconocido con propiedades heredadas del objeto', () => {
    expect(summaryWidget('no-existe')).toBeUndefined();
    expect(summaryWidget('toString')).toBeUndefined();
  });
});
