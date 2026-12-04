import type * as React from 'react';
import { act, render, screen, within, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { computeCompliance, type ComplianceReport } from '@garita/shared';
import { apiGet } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import { ReportsPage } from './reports-page';

jest.mock('@/lib/api-client', () => ({ apiGet: jest.fn() }));
// La geometría SVG depende del layout del navegador; las tablas y acciones se prueban completas.
jest.mock('recharts', () => {
  const { createElement } = jest.requireActual<typeof React>('react');
  return {
    ResponsiveContainer: ({ children }: { children: unknown }) => children,
    Line: () => null,
    ReferenceLine: () => null,
    // La evolución se toca día por día: cada punto del gráfico es un botón con su rótulo.
    LineChart: ({
      data,
      onClick,
    }: {
      data: { label: string }[];
      onClick: (state: { activeTooltipIndex: number }) => void;
    }) =>
      createElement(
        'div',
        null,
        data.map((point, index) =>
          createElement(
            'button',
            {
              key: index,
              type: 'button',
              onClick: () => {
                onClick({ activeTooltipIndex: index });
              },
            },
            point.label,
          ),
        ),
      ),
    XAxis: () => null,
    YAxis: () => null,
    Tooltip: () => null,
    CartesianGrid: () => null,
  };
});
const report: ComplianceReport = {
  ...computeCompliance([], 'UTC'),
  desde: '2026-10-01',
  hasta: '2026-11-01',
  timezone: 'UTC',
  filters: {
    sites: [{ id: 'p1', name: 'Depósito Ruta 9' }],
    clients: [{ id: 'c1', name: 'Cliente norte' }],
    guards: [{ id: 'g1', name: 'Pedro' }],
  },
};
report.totals = {
  ...report.totals,
  complete: 18,
  incomplete: 1,
  not_done: 1,
  evaluated: 20,
  percentage: 90,
  in_review: 2,
};
report.daily = [{ id: '2026-10-01', name: '2026-10-01', totals: report.totals }];
report.bySite = [{ id: 'p1', name: 'Depósito Ruta 9', totals: report.totals }];
report.byGuard = [{ id: 'g1', name: 'Pedro', deactivated: true, totals: report.totals }];
beforeEach(() => {
  jest.mocked(apiGet).mockReset();
  localStorage.clear();
  jest.mocked(apiGet).mockImplementation((path) => {
    if (path.includes('/rondas/detalle'))
      return Promise.resolve({
        total: 1,
        page: 1,
        pageSize: 25,
        items: [
          {
            id: 'w1',
            shiftId: 's1',
            roundName: 'Perimetral',
            site: { id: 'p1', name: 'Depósito Ruta 9' },
            guard: null,
            startsAt: '2026-10-01T10:00:00Z',
            endsAt: '2026-10-01T12:00:00Z',
            status: 'complete',
          },
        ],
      });
    if (path.includes('/pendientes'))
      return Promise.resolve({
        inReview: { count: 2, oldestAt: null },
        incidents: { count: 0, oldestAt: null },
        unsynced: { count: 1, oldestAt: '2026-10-01T00:00:00Z' },
        unassigned: { count: 1, nextAt: '2026-12-01T00:00:00Z' },
        message: 'El cliente ve las rondas en revisión como en verificación',
      });
    if (path.includes('/puntos-marcas'))
      return Promise.resolve({
        items: [
          {
            id: 'cp1',
            name: 'Galpón 3',
            site: { id: 'p1', name: 'Depósito Ruta 9' },
            validRecords: 4,
            markedRecords: 4,
            proportion: 1,
            guardCount: 4,
            distribution: 'distributed',
          },
        ],
      });
    return Promise.resolve(report);
  });
});
it('muestra indicadores, evolución, pendientes y puntos', async () => {
  renderWithQueryClient(
    <MemoryRouter>
      <ReportsPage />
    </MemoryRouter>,
  );
  const kpi = (await screen.findByText('Cumplimiento', { selector: 'dt' })).parentElement;
  if (!kpi) throw new Error('Falta el indicador de cumplimiento');
  expect(within(kpi).getByText('90 %')).toBeInTheDocument();
  expect(
    await screen.findByText(/El cliente ve las rondas en revisión como en verificación/),
  ).toBeInTheDocument();
  expect(screen.getByRole('region', { name: 'Evolución diaria' })).toBeInTheDocument();
  // El gráfico va oculto para lectores de pantalla: su tabla es el texto alternativo.
  expect(
    screen.getByRole('table', { name: 'Evolución diaria del cumplimiento' }),
  ).toBeInTheDocument();
  expect(await screen.findByText(/Repartidas entre 4 vigiladores/)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: '1 turnos sin sincronizar' })).toHaveAttribute(
    'href',
    '/avisos?tipo=shift_unsynced',
  );
});
it('una cifra abre sus ventanas en un panel al costado, con teclado', async () => {
  const user = userEvent.setup();
  renderWithQueryClient(
    <MemoryRouter>
      <ReportsPage />
    </MemoryRouter>,
  );
  const button = await screen.findByRole('button', { name: '1 — ver no realizadas' });
  button.focus();
  await user.keyboard('{Enter}');
  const panel = await screen.findByRole('dialog', { name: 'Ventanas · No realizadas' });
  expect(await within(panel).findByRole('link', { name: 'Ver foja →' })).toHaveAttribute(
    'href',
    '/supervision/turnos/s1',
  );
  expect(apiGet).toHaveBeenCalledWith(
    expect.stringMatching(/estado=not_done&orden=desc&page=1&pageSize=10/),
    expect.anything(),
  );
  // El estado ya lo dice el título: no se repite en cada fila.
  expect(within(panel).queryByRole('columnheader', { name: 'Estado' })).not.toBeInTheDocument();
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: '2 en revisión' }));
  expect(await screen.findByRole('dialog', { name: 'Ventanas · En revisión' })).toBeInTheDocument();
});
it('cada filtro consulta solo, sin botón, con el "hasta" incluido', async () => {
  const user = userEvent.setup();
  renderWithQueryClient(
    <MemoryRouter>
      <ReportsPage />
    </MemoryRouter>,
  );
  await screen.findByText(/18 completas de 20/);
  expect(screen.queryByRole('button', { name: /Consultar/ })).not.toBeInTheDocument();
  // La API devuelve el fin sin incluir; en pantalla se ve el último día incluido.
  expect(screen.getByLabelText('Hasta')).toHaveValue('2026-10-31');
  await user.selectOptions(screen.getByRole('combobox', { name: 'Predio' }), 'p1');
  await user.selectOptions(screen.getByRole('combobox', { name: 'Vigilador' }), 'g1');
  await waitFor(() => {
    expect(apiGet).toHaveBeenCalledWith(
      expect.stringContaining('predio=p1&vigilador=g1'),
      expect.anything(),
    );
  });
  // Los filtros en "Todos" no viajan a ninguna consulta.
  for (const [path] of jest.mocked(apiGet).mock.calls) expect(path).not.toContain('undefined');
  fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '2026-10-15' } });
  await waitFor(() => {
    expect(apiGet).toHaveBeenCalledWith(
      expect.stringContaining('desde=2026-10-01&hasta=2026-10-16'),
      expect.anything(),
    );
  });
});
it('limpiar con fechas propias y predio no pide puntos ni tiempos con el período viejo', async () => {
  const user = userEvent.setup();
  // Los informes responden con el período que pidieron; el de "limpiar" queda colgado hasta soltarlo.
  let clearing = false;
  let releaseCleared: (value: unknown) => void = () => undefined;
  const base = jest.mocked(apiGet).getMockImplementation();
  jest.mocked(apiGet).mockImplementation((path, schema) => {
    if (clearing && path === '/reportes/rondas?')
      return new Promise((resolve) => {
        releaseCleared = resolve;
      });
    if (path.startsWith('/reportes/rondas?')) {
      const params = new URLSearchParams(path.split('?')[1]);
      return Promise.resolve({
        ...report,
        desde: params.get('desde') ?? report.desde,
        hasta: params.get('hasta') ?? report.hasta,
      });
    }
    return base ? base(path, schema) : Promise.resolve(report);
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ReportsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByText(/18 completas de 20/);
  fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '2026-10-15' } });
  await user.selectOptions(screen.getByRole('combobox', { name: 'Predio' }), 'p1');
  await waitFor(() => {
    expect(apiGet).toHaveBeenCalledWith(
      expect.stringContaining('desde=2026-10-01&hasta=2026-10-16&predio=p1'),
      expect.anything(),
    );
  });
  // El informe sin filtros ya no está en caché (pasó su tiempo de caché): al limpiar, espera la API.
  client.removeQueries({ queryKey: ['reports', 'rounds', ''] });
  jest.mocked(apiGet).mockClear();
  clearing = true;
  await user.click(screen.getByRole('button', { name: 'Limpiar filtros' }));
  await waitFor(() => {
    expect(apiGet).toHaveBeenCalledWith('/reportes/rondas?', expect.anything());
  });
  // Mientras llega el informe limpio, ningún pedido de período o predio sale con lo viejo.
  const during = jest.mocked(apiGet).mock.calls.map(([path]) => path);
  expect(during.filter((path) => /tiempos-de-respuesta|puntos-marcas/.test(path))).toEqual([]);
  act(() => {
    releaseCleared(report);
  });
  await waitFor(() => {
    expect(apiGet).toHaveBeenCalledWith(
      '/reportes/tiempos-de-respuesta?desde=2026-10-01&hasta=2026-11-01',
      expect.anything(),
    );
  });
  const calls = jest.mocked(apiGet).mock.calls.map(([path]) => path);
  expect(calls.some((path) => path.includes('predio=') || path.includes('2026-10-16'))).toBe(false);
});

it('rechaza un período invertido antes de consultar la API', async () => {
  renderWithQueryClient(
    <MemoryRouter>
      <ReportsPage />
    </MemoryRouter>,
  );
  await screen.findByText(/18 completas de 20/);
  jest.mocked(apiGet).mockClear();
  fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-12-01' } });
  expect(await screen.findByRole('alert')).toHaveTextContent('va antes');
  expect(apiGet).not.toHaveBeenCalled();
});

describe('vistas del cumplimiento', () => {
  const bySiteDefault = report.bySite;
  afterEach(() => {
    report.bySite = bySiteDefault;
    jest.restoreAllMocks();
  });
  function renderPage() {
    return renderWithQueryClient(
      <MemoryRouter>
        <ReportsPage />
      </MemoryRouter>,
    );
  }
  beforeEach(() => {
    report.bySite = [
      { id: 'p1', name: 'Depósito Ruta 9', totals: report.totals },
      { id: 'p2', name: 'Torre Alvear', totals: { ...report.totals, percentage: 80 } },
    ];
  });

  it('muestra por defecto la tabla por predio y sella REVISAR bajo 90%', async () => {
    const user = userEvent.setup();
    renderPage();
    const table = await screen.findByRole('table', { name: 'Cumplimiento por predio' });
    const rows = within(table).getAllByRole('row');
    const row = (index: number) => {
      const found = rows[index];
      if (!found) throw new Error(`Falta la fila ${index}`);
      return found;
    };
    // Lo que peor anda, primero.
    expect(within(row(1)).getByText('REVISAR')).toBeInTheDocument();
    expect(within(row(2)).queryByText('REVISAR')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Por predio' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await clickVer(user, row(1));
  });

  async function clickVer(user: ReturnType<typeof userEvent.setup>, row: HTMLElement) {
    await user.click(within(row).getByRole('button', { name: /Ver ventanas/ }));
    expect(apiGet).toHaveBeenCalledWith(expect.stringContaining('predio=p2'), expect.anything());
  }

  it('cambia entre predio, vigilador y día, y recuerda la última vista', async () => {
    const user = userEvent.setup();
    const first = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Por vigilador' }));
    const guards = screen.getByRole('table', { name: 'Cumplimiento por vigilador' });
    expect(within(guards).getByText('Pedro (desactivado)')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Por día' }));
    expect(screen.getByRole('table', { name: 'Cumplimiento por día' })).toHaveTextContent(
      '01/10/2026',
    );
    expect(localStorage.getItem('garita-cumplimiento-vista')).toBe('dia');
    first.unmount();
    renderPage();
    expect(await screen.findByRole('table', { name: 'Cumplimiento por día' })).toBeInTheDocument();
  });

  it('sigue funcionando si el almacenamiento falla', async () => {
    const user = userEvent.setup();
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('bloqueado');
    });
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('bloqueado');
    });
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Por día' }));
    expect(screen.getByRole('button', { name: 'Por día' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('el período rápido consulta el rango elegido', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('table', { name: 'Cumplimiento por predio' });
    jest.mocked(apiGet).mockClear();
    await user.click(screen.getByRole('button', { name: '7 días' }));
    await waitFor(() => {
      expect(apiGet).toHaveBeenCalledWith(
        expect.stringMatching(/\/reportes\/rondas\?desde=\d{4}-\d{2}-\d{2}&hasta=/),
        expect.anything(),
      );
    });
    expect(screen.getByRole('button', { name: '7 días' })).toHaveAttribute('aria-pressed', 'true');
    // Tocarlo de nuevo lo desmarca y vuelve al período por defecto.
    await user.click(screen.getByRole('button', { name: '7 días' }));
    expect(screen.getByRole('button', { name: '7 días' })).toHaveAttribute('aria-pressed', 'false');
  });
});

it('cambiar el predio pide cada informe una sola vez, con el período por defecto', async () => {
  const user = userEvent.setup();
  renderWithQueryClient(
    <MemoryRouter>
      <ReportsPage />
    </MemoryRouter>,
  );
  await screen.findByText(/18 completas de 20/);
  await screen.findByText(/Repartidas entre 4 vigiladores/);
  jest.mocked(apiGet).mockClear();
  await user.selectOptions(screen.getByRole('combobox', { name: 'Predio' }), 'p1');
  await waitFor(() => {
    expect(apiGet).toHaveBeenCalledWith(
      '/reportes/puntos-marcas-frecuentes?desde=2026-10-01&hasta=2026-11-01&predio=p1',
      expect.anything(),
    );
  });
  const calls = jest.mocked(apiGet).mock.calls.map(([path]) => path);
  expect(calls.filter((path) => path.includes('tiempos-de-respuesta'))).toEqual([
    '/reportes/tiempos-de-respuesta?desde=2026-10-01&hasta=2026-11-01&predio=p1',
  ]);
  expect(calls.filter((path) => path.includes('puntos-marcas'))).toHaveLength(1);
  expect(calls.some((path) => path.includes('?&'))).toBe(false);
});

describe('estados del informe y ventanas por indicador', () => {
  function renderPage() {
    return renderWithQueryClient(
      <MemoryRouter>
        <ReportsPage />
      </MemoryRouter>,
    );
  }
  /** Cambia solo el informe de cumplimiento; el resto de las consultas sigue igual. */
  function withReport(patch: Partial<ComplianceReport>) {
    const base = jest.mocked(apiGet).getMockImplementation();
    jest
      .mocked(apiGet)
      .mockImplementation((path, schema) =>
        path.startsWith('/reportes/rondas?')
          ? Promise.resolve({ ...report, ...patch })
          : (base?.(path, schema) ?? Promise.reject(new Error(`sin mock: ${path}`))),
      );
  }

  it('si el informe no carga avisa y lo vuelve a pedir al reintentar', async () => {
    const user = userEvent.setup();
    jest.mocked(apiGet).mockImplementationOnce(() => Promise.reject(new Error('falla')));
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No pudimos cargar el cumplimiento. Revisá los filtros o intentá de nuevo.',
    );
    expect(screen.queryByText('Evolución diaria')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText(/18 completas de 20/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('abre las ventanas incompletas desde su indicador', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: '1 — ver incompletas' }));
    expect(
      await screen.findByRole('dialog', { name: 'Ventanas · Incompletas' }),
    ).toBeInTheDocument();
    expect(apiGet).toHaveBeenCalledWith(
      expect.stringMatching(/estado=incomplete/),
      expect.anything(),
    );
  });

  it('con ventanas con demora, el indicador abre las ventanas con demora', async () => {
    const user = userEvent.setup();
    withReport({ totals: { ...report.totals, complete_late: 3 } });
    renderPage();
    await user.click(await screen.findByRole('button', { name: '3 — ver con demora' }));
    expect(
      await screen.findByRole('dialog', { name: 'Ventanas · Con demora' }),
    ).toBeInTheDocument();
    expect(apiGet).toHaveBeenCalledWith(
      expect.stringMatching(/estado=complete_late/),
      expect.anything(),
    );
  });

  it('sin ventanas con demora el indicador no se puede abrir', async () => {
    renderPage();
    expect(await screen.findByText(/18 completas de 20/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /ver con demora/ })).not.toBeInTheDocument();
  });

  it('las ventanas sin sincronizar se abren desde el pie del indicador de fuera del porcentaje', async () => {
    const user = userEvent.setup();
    withReport({ totals: { ...report.totals, pending_sync: 3 } });
    renderPage();
    await user.click(await screen.findByRole('button', { name: '3 sin sincronizar' }));
    expect(
      await screen.findByRole('dialog', { name: 'Ventanas · Sin sincronizar' }),
    ).toBeInTheDocument();
    expect(apiGet).toHaveBeenCalledWith(
      expect.stringMatching(/estado=pending_sync/),
      expect.anything(),
    );
  });

  it('tocar un día de la evolución abre sus ventanas', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByText('01/10', { selector: 'button' }));
    expect(
      await screen.findByRole('dialog', { name: 'Ventanas · 01/10/2026' }),
    ).toBeInTheDocument();
    expect(apiGet).toHaveBeenCalledWith(expect.stringMatching(/dia=2026-10-01/), expect.anything());
  });

  it('sin cumplimiento no ofrece ventanas ni cifras para los indicadores en cero', async () => {
    withReport({
      totals: { ...report.totals, incomplete: 0, not_done: 0, percentage: null },
    });
    renderPage();
    const kpi = (await screen.findByText('Cumplimiento', { selector: 'dt' })).parentElement;
    if (!kpi) throw new Error('Falta el indicador de cumplimiento');
    expect(within(kpi).getByText('Sin datos')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /ver incompletas/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /ver no realizadas/ })).not.toBeInTheDocument();
  });

  it('tocar el período rápido ya elegido lo quita y vuelve al período por defecto', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText(/18 completas de 20/);
    const defaultFrom = screen.getByLabelText('Desde');
    const defaultValue = (defaultFrom as HTMLInputElement).value;
    await user.click(screen.getByRole('button', { name: '7 días' }));
    await waitFor(() => {
      expect(screen.getByLabelText('Desde')).not.toHaveValue(defaultValue);
    });
    await user.click(screen.getByRole('button', { name: '7 días' }));
    expect(screen.getByRole('button', { name: '7 días' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByLabelText('Desde')).toHaveValue(defaultValue);
  });

  it('no deja elegir un período de más de 12 meses', async () => {
    renderPage();
    await screen.findByText(/18 completas de 20/);
    fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2024-01-01' } });
    expect(await screen.findByText('Hasta 12 meses.')).toBeInTheDocument();
    expect(apiGet).not.toHaveBeenCalledWith(
      expect.stringContaining('desde=2024-01-01'),
      expect.anything(),
    );
  });

  it('volver a Todos en un filtro lo quita de las consultas', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText(/18 completas de 20/);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Predio' }), 'p1');
    await waitFor(() => {
      expect(apiGet).toHaveBeenCalledWith(expect.stringContaining('predio=p1'), expect.anything());
    });
    jest.mocked(apiGet).mockClear();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Predio' }), '');
    await waitFor(() => {
      expect(apiGet).toHaveBeenCalledWith(
        expect.stringContaining('/reportes/rondas?'),
        expect.anything(),
      );
    });
    const paths = jest.mocked(apiGet).mock.calls.map(([path]) => path);
    expect(paths.filter((path) => path.includes('predio='))).toEqual([]);
  });
  it('las ventanas sin vigilador se abren desde la vista por vigilador', async () => {
    const user = userEvent.setup();
    withReport({
      byGuard: [
        ...report.byGuard,
        { id: null, name: 'Sin vigilador', deactivated: false, totals: report.totals },
      ],
    });
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Por vigilador' }));
    await user.click(await screen.findByRole('button', { name: 'Ver ventanas: Sin vigilador' }));
    expect(
      await screen.findByRole('dialog', { name: 'Ventanas · Sin vigilador' }),
    ).toBeInTheDocument();
    expect(apiGet).toHaveBeenCalledWith(
      expect.stringMatching(/vigilador=unassigned/),
      expect.anything(),
    );
  });

  it('borrar la fecha de hasta avisa que faltan las dos y no consulta', async () => {
    renderPage();
    await screen.findByText(/18 completas de 20/);
    jest.mocked(apiGet).mockClear();
    fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '' } });
    expect(await screen.findByRole('alert')).toHaveTextContent('Completá las dos fechas.');
    expect(apiGet).not.toHaveBeenCalled();
  });
});
