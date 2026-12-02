import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError, apiGet, apiPost } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import { ShiftsPage } from './shifts-page';

jest.mock('@/lib/api-client', () => ({
  ApiError: class ApiError extends Error {
    body: unknown;
    constructor(message: string, status?: number, body?: unknown) {
      super(message);
      this.status = status;
      this.body = body;
    }
    status?: number;
  },
  apiGet: jest.fn(),
  apiPost: jest.fn(),
  apiPatch: jest.fn(),
}));

const timezone = 'America/Argentina/Buenos_Aires';
const site = { id: 'site-1', name: 'Predio A', status: 'active', company: { timezone } };
const round = {
  id: 'round-1',
  name: 'Perimetral',
  status: 'active',
  currentVersion: { windowStartLocal: '22:00', windowEndLocal: '06:00', frequencyMinutes: 120 },
};
const days = [
  '2030-10-14',
  '2030-10-15',
  '2030-10-16',
  '2030-10-17',
  '2030-10-18',
  '2030-10-19',
  '2030-10-20',
];
const cell = (overrides: Record<string, unknown> = {}) => ({
  id: 'shift-1',
  status: 'scheduled',
  startsAt: '2030-10-14T23:00:00.000Z',
  endsAt: '2030-10-15T07:00:00.000Z',
  guard: { id: 'guard-1', name: 'Pedro Díaz' },
  origin: 'schedule',
  rounds: ['Perimetral'],
  minutesToSignal: null,
  ...overrides,
});
const boardWith = (cells: ReturnType<typeof cell>[][] = days.map(() => [])) => ({
  timezone,
  today: '2030-10-14',
  days,
  sites: [{ id: 'site-1', name: 'Predio A', days: cells }],
  summary: { total: 0, sites: 0, toAssign: 0, toCover: 0, noShows: 0, windowsWithoutShift: 0 },
});
const listRow = (overrides: Record<string, unknown> = {}) => ({
  id: 'shift-1',
  siteId: 'site-1',
  startsAt: '2030-10-14T23:00:00.000Z',
  endsAt: '2030-10-15T11:00:00.000Z',
  serviceDate: '2030-10-14T00:00:00.000Z',
  status: 'scheduled',
  site,
  assignments: [
    { guard: { id: 'guard-1', firstName: 'Pedro', lastName: 'Díaz', status: 'active' } },
  ],
  rounds: [{ roundId: round.id, round }],
  ...overrides,
});

function mockQueries({
  board = boardWith(),
  list = [] as unknown[],
  neighbours = [] as unknown[],
  detail = listRow(),
} = {}) {
  jest.mocked(apiPost).mockResolvedValue({ id: 'created' });
  jest.mocked(apiGet).mockImplementation((path: string) => {
    if (path.startsWith('/turnos/planilla')) return Promise.resolve(board as never);
    if (path.startsWith('/turnos?predio=site-1&desde'))
      return Promise.resolve({ items: neighbours, total: neighbours.length } as never);
    if (path.startsWith('/turnos?'))
      return Promise.resolve({ items: list, total: list.length } as never);
    if (path.startsWith('/turnos/')) return Promise.resolve(detail as never);
    if (path.startsWith('/predios?')) return Promise.resolve([site] as never);
    if (path.startsWith('/predios/site-1/rondas')) return Promise.resolve([round] as never);
    if (path.startsWith('/usuarios'))
      return Promise.resolve({
        items: [{ id: 'guard-1', firstName: 'Pedro', lastName: 'Díaz', status: 'active' }],
      } as never);
    return Promise.resolve([] as never);
  });
}

function renderPage(url = '/turnos') {
  window.history.replaceState({}, '', url);
  return renderWithQueryClient(<ShiftsPage />);
}

async function fillNewShift(user: ReturnType<typeof userEvent.setup>, start: string, end: string) {
  await user.selectOptions(screen.getByLabelText('Predio del turno'), 'site-1');
  await user.click(await screen.findByLabelText('Perimetral'));
  fireEvent.change(screen.getByLabelText('Fecha de inicio'), { target: { value: '2030-10-14' } });
  fireEvent.change(screen.getByLabelText('Hora de inicio (24 h)'), { target: { value: start } });
  fireEvent.change(screen.getByLabelText('Fecha de fin'), { target: { value: '2030-10-15' } });
  fireEvent.change(screen.getByLabelText('Hora de fin (24 h)'), { target: { value: end } });
}

beforeEach(() => {
  jest.clearAllMocks();
  window.history.replaceState({}, '', '/turnos');
  // Los menús de Radix miden su tamaño; jsdom no trae ResizeObserver.
  globalThis.ResizeObserver = jest.fn().mockImplementation(() => ({
    observe: jest.fn(),
    unobserve: jest.fn(),
    disconnect: jest.fn(),
  }));
});

describe('<ShiftsPage /> planilla', () => {
  it.each(['light', 'dark'])('usa superficies semánticas en tema %s', async (theme) => {
    mockQueries({ board: boardWith(days.map((_, i) => (i === 0 ? [cell()] : []))) });
    const { container } = renderWithQueryClient(
      <div className={theme}>
        <ShiftsPage />
      </div>,
    );
    const grid = await screen.findByRole('table', { name: 'Planilla semanal' });
    expect(within(grid).getByText('Pedro Díaz')).toBeInTheDocument();
    expect(container.innerHTML).not.toMatch(
      /(?:bg|text|border)-(?:white|black|red|amber|gray|slate|zinc|blue|green)(?:-|\b)|#[0-9a-f]{3,8}\b|rgb\(|oklch\(/i,
    );
  });

  it('muestra cada turno en su día, con horario local y su origen', async () => {
    mockQueries({ board: boardWith(days.map((_, i) => (i === 0 ? [cell()] : []))) });
    renderPage();
    const grid = await screen.findByRole('table', { name: 'Planilla semanal' });
    const row = within(grid).getByRole('row', { name: /Predio A/ });
    const [monday] = within(row).getAllByRole('cell');
    if (!monday) throw new Error('Falta la celda del lunes');
    expect(within(monday).getByText('Pedro Díaz')).toBeInTheDocument();
    expect(within(monday).getByText('20:00–04:00')).toBeInTheDocument();
    expect(
      within(monday).getByRole('img', { name: 'Generado por una programación' }),
    ).toBeVisible();
    expect(within(grid).getByRole('columnheader', { current: 'date' })).toHaveTextContent(/lun/);
  });

  it('marca el hueco próximo y lo asigna editando el turno', async () => {
    const gap = cell({ id: 'gap', status: 'unassigned', guard: null, origin: 'manual' });
    mockQueries({
      board: {
        ...boardWith(days.map((_, i) => (i === 1 ? [gap] : []))),
        summary: {
          total: 1,
          sites: 1,
          toAssign: 1,
          toCover: 0,
          noShows: 0,
          windowsWithoutShift: 0,
        },
      },
      detail: listRow({ id: 'gap', status: 'unassigned', assignments: [] }),
    });
    const user = userEvent.setup();
    renderPage();
    const grid = await screen.findByRole('table', { name: 'Planilla semanal' });
    expect(within(grid).getAllByText('Sin vigilador')).not.toHaveLength(0);
    await user.click(within(grid).getByRole('button', { name: 'Asignar' }));
    expect(await screen.findByRole('dialog', { name: 'Editar turno' })).toBeInTheDocument();
    expect(apiGet).toHaveBeenCalledWith('/turnos/gap', expect.anything());
  });

  it('ofrece cubrir un turno sin cobertura que sigue en hora', async () => {
    const early = cell({
      id: 'early',
      status: 'uncovered',
      startsAt: new Date(Date.now() - 3_600_000).toISOString(),
      endsAt: new Date(Date.now() + 3_600_000).toISOString(),
      minutesToSignal: 30,
    });
    mockQueries({ board: boardWith(days.map((_, i) => (i === 0 ? [early] : []))) });
    renderPage();
    const grid = await screen.findByRole('table', { name: 'Planilla semanal' });
    expect(within(grid).getByText('Sin cobertura')).toBeInTheDocument();
    expect(within(grid).getByRole('button', { name: 'Cubrir' })).toBeInTheDocument();
  });

  it.each([
    '/turnos?estado=sin_vigilador&semana=2030-02-31',
    '/turnos?estado=constructor&foco=constructor',
  ])('un estado desconocido en la URL no rompe la pantalla (%s)', async (url) => {
    mockQueries({ board: boardWith(days.map((_, i) => (i === 0 ? [cell()] : []))) });
    renderPage(url);
    const grid = await screen.findByRole('table', { name: 'Planilla semanal' });
    expect(within(grid).getByText('Pedro Díaz')).toBeInTheDocument();
    expect(apiGet).toHaveBeenCalledWith('/turnos/planilla?', expect.anything());
  });

  it('un filtro sin coincidencias muestra un estado vacío, no una tabla vacía', async () => {
    mockQueries({ board: boardWith(days.map((_, i) => (i === 0 ? [cell()] : []))) });
    renderPage('/turnos?foco=cubrir');
    expect(await screen.findByText('Nada para mostrar esta semana')).toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'Planilla semanal' })).not.toBeInTheDocument();
  });

  it('un hueco que ya terminó queda como dato, sin acción', async () => {
    const past = cell({
      id: 'past',
      status: 'no_show',
      startsAt: '2020-10-14T23:00:00.000Z',
      endsAt: '2020-10-15T07:00:00.000Z',
    });
    mockQueries({ board: boardWith(days.map((_, i) => (i === 0 ? [past] : []))) });
    renderPage();
    const grid = await screen.findByRole('table', { name: 'Planilla semanal' });
    expect(within(grid).getByText('No presentado')).toBeInTheDocument();
    expect(within(grid).queryByRole('button', { name: 'Cubrir' })).not.toBeInTheDocument();
    expect(within(grid).queryByRole('button', { name: 'Asignar' })).not.toBeInTheDocument();
  });

  it('las cifras de cobertura filtran la planilla y guardan el foco en la URL', async () => {
    const gap = cell({ id: 'gap', status: 'unassigned', guard: null, origin: 'manual' });
    mockQueries({
      board: {
        ...boardWith(days.map((_, i) => (i === 0 ? [cell()] : i === 1 ? [gap] : []))),
        summary: {
          total: 2,
          sites: 1,
          toAssign: 1,
          toCover: 0,
          noShows: 0,
          windowsWithoutShift: 0,
        },
      },
    });
    const user = userEvent.setup();
    renderPage();
    const grid = await screen.findByRole('table', { name: 'Planilla semanal' });
    expect(within(grid).getByText('Pedro Díaz')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Para asignar: 1/ }));
    expect(window.location.search).toContain('foco=asignar');
    expect(screen.getByRole('button', { name: /Para asignar: 1/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(within(grid).queryByText('Pedro Díaz')).not.toBeInTheDocument();
    expect(within(grid).getByRole('button', { name: 'Asignar' })).toBeInTheDocument();
  });

  it('cuenta las vueltas sin turno, salvo con el filtro de vigilador', async () => {
    mockQueries({
      board: {
        ...boardWith(),
        summary: {
          total: 0,
          sites: 0,
          toAssign: 0,
          toCover: 0,
          noShows: 0,
          windowsWithoutShift: 12,
        },
      },
    });
    const { unmount } = renderPage();
    const tile = (await screen.findByText('Vueltas sin turno')).parentElement;
    expect(tile).toHaveTextContent('12');
    expect(tile).toHaveTextContent('Pendientes, sin turno con esa ronda');
    unmount();
    mockQueries({
      board: {
        ...boardWith(),
        summary: {
          total: 0,
          sites: 0,
          toAssign: 0,
          toCover: 0,
          noShows: 0,
          windowsWithoutShift: null,
        },
      } as never,
    });
    renderPage();
    await screen.findByText('Turnos de la semana');
    expect(screen.queryByText('Vueltas sin turno')).not.toBeInTheDocument();
  });

  it('agrega un turno en una celda vacía con predio y día ya elegidos', async () => {
    mockQueries();
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole('button', {
        name: /Agregar turno en Predio A el martes,? 15 de octubre/,
      }),
    );
    expect(screen.getByLabelText('Predio del turno')).toHaveValue('site-1');
    expect(screen.getByLabelText('Fecha de inicio')).toHaveValue('2030-10-15');
  });

  it('guarda semana y filtros en la URL', async () => {
    mockQueries();
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Semana siguiente' }));
    expect(window.location.search).toContain('semana=2030-10-21');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Predio' }), 'site-1');
    expect(window.location.search).toContain('predio=site-1');
    await waitFor(() => {
      expect(apiGet).toHaveBeenCalledWith(
        '/turnos/planilla?semana=2030-10-21&predio=site-1',
        expect.anything(),
      );
    });
  });

  it('ofrece reintentar si falla la carga', async () => {
    mockQueries();
    const fallback = jest.mocked(apiGet).getMockImplementation();
    if (!fallback) throw new Error('Falta el mock de consultas');
    jest
      .mocked(apiGet)
      .mockImplementation((path, schema) =>
        path.startsWith('/turnos') ? Promise.reject(new Error('caído')) : fallback(path, schema),
      );
    renderPage();
    expect(await screen.findByRole('button', { name: 'Reintentar' })).toBeInTheDocument();
  });
});

describe('<ShiftsPage /> lista', () => {
  it('muestra los turnos paginados con un solo sello de estado', async () => {
    mockQueries({
      list: [
        listRow({
          assignments: [
            {
              guard: {
                id: 'g',
                firstName: 'Pedro',
                lastName: 'Díaz',
                status: 'invitation_pending',
              },
            },
          ],
          scheduleId: 'schedule',
          individuallyModified: true,
        }),
      ],
    });
    renderPage('/turnos?vista=lista');
    const table = await screen.findByRole('table', { name: 'Turnos' });
    expect(within(table).getByText('Predio A')).toBeInTheDocument();
    expect(screen.getByText('20:00–08:00')).toBeInTheDocument();
    expect(screen.getByText('· invitación pendiente')).toBeInTheDocument();
    expect(screen.getByText('Programado')).toBeInTheDocument();
    expect(
      screen.getByRole('img', { name: 'De una programación, editado a mano' }),
    ).toBeInTheDocument();
    expect(apiGet).toHaveBeenCalledWith(
      '/turnos?pagina=1&porPagina=10&orden=inicio%3Adesc',
      expect.anything(),
    );
  });

  it('filtra por estado desde la barra única', async () => {
    mockQueries({ list: [listRow()] });
    const user = userEvent.setup();
    renderPage('/turnos?vista=lista');
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Estado' }), 'problema');
    await waitFor(() => {
      expect(apiGet).toHaveBeenCalledWith(
        '/turnos?pagina=1&porPagina=10&orden=inicio%3Adesc&estado=problema',
        expect.anything(),
      );
    });
  });

  it('un turno que el vigilador inició antes de hora no se edita ni se cubre', async () => {
    mockQueries({ list: [listRow({ status: 'in_progress' })] });
    const user = userEvent.setup();
    renderPage('/turnos?vista=lista');
    await user.click(await screen.findByRole('button', { name: 'Acciones del turno de Predio A' }));
    expect(screen.queryByRole('menuitem', { name: 'Editar' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Cubrir' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Cancelar turno' })).not.toBeInTheDocument();
  });

  it('filtra la lista por fechas en la zona de la empresa', async () => {
    mockQueries({ list: [listRow()] });
    renderPage('/turnos?vista=lista&desde=2030-10-14&hasta=2030-10-14');
    await waitFor(() => {
      expect(apiGet).toHaveBeenCalledWith(
        '/turnos?pagina=1&porPagina=10&orden=inicio%3Adesc&desde=2030-10-14T03%3A00%3A00.000Z&hasta=2030-10-15T02%3A59%3A59.999Z',
        expect.anything(),
      );
    });
  });

  it('un rango de fechas invertido en la URL se ignora: la lista carga igual, sin alerta', async () => {
    mockQueries({ list: [listRow()] });
    renderPage('/turnos?vista=lista&desde=2030-10-20&hasta=2030-10-10');
    expect(await screen.findByRole('table', { name: 'Turnos' })).toBeInTheDocument();
    expect(apiGet).toHaveBeenCalledWith(
      '/turnos?pagina=1&porPagina=10&orden=inicio%3Adesc',
      expect.anything(),
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('la página y la búsqueda de la URL se acotan a lo que la API acepta', async () => {
    mockQueries({ list: [listRow()] });
    renderPage(`/turnos?vista=lista&pagina=999999999&q=%20${'b'.repeat(120)}`);
    expect(await screen.findByRole('table', { name: 'Turnos' })).toBeInTheDocument();
    expect(apiGet).toHaveBeenCalledWith(
      `/turnos?pagina=1&porPagina=10&orden=inicio%3Adesc&q=${'b'.repeat(100)}`,
      expect.anything(),
    );
  });

  it('si la página pedida ya no tiene turnos, vuelve a la última que tenga', async () => {
    // Al cancelar el último turno de la página 2 no queda nada en ella: la lista tiene 1 turno.
    jest.mocked(apiGet).mockImplementation((path: string) => {
      if (path.startsWith('/predios?')) return Promise.resolve([site] as never);
      if (path.startsWith('/usuarios')) return Promise.resolve({ items: [] } as never);
      if (path.startsWith('/turnos?'))
        return Promise.resolve(
          (path.includes('pagina=2')
            ? { items: [], total: 1 }
            : { items: [listRow()], total: 1 }) as never,
        );
      return Promise.resolve([] as never);
    });
    renderPage('/turnos?vista=lista&pagina=2');
    await waitFor(() => {
      expect(screen.getByRole('table', { name: 'Turnos' })).toHaveTextContent('Predio A');
    });
    expect(screen.queryByText('Todavía no hay turnos')).not.toBeInTheDocument();
  });

  it('desde el orden por defecto (Fecha, desc), otro clic ordena ascendente', async () => {
    mockQueries({ list: [listRow()] });
    const user = userEvent.setup();
    renderPage('/turnos?vista=lista');
    await user.click(await screen.findByRole('button', { name: 'Fecha' }));
    await waitFor(() => {
      expect(apiGet).toHaveBeenCalledWith(
        '/turnos?pagina=1&porPagina=10&orden=inicio%3Aasc',
        expect.anything(),
      );
    });
  });

  it('ofrece reasignar un turno en hora cuyo vigilador no inició', async () => {
    mockQueries({
      list: [
        listRow({
          startsAt: new Date(Date.now() - 3_600_000).toISOString(),
          endsAt: new Date(Date.now() + 3_600_000).toISOString(),
        }),
      ],
    });
    const user = userEvent.setup();
    renderPage('/turnos?vista=lista');
    await user.click(await screen.findByRole('button', { name: 'Acciones del turno de Predio A' }));
    expect(screen.getByRole('menuitem', { name: 'Reasignar' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Editar' })).not.toBeInTheDocument();
  });

  it('cancela un turno futuro después de confirmar', async () => {
    mockQueries({ list: [listRow()] });
    const user = userEvent.setup();
    renderPage('/turnos?vista=lista');
    await user.click(await screen.findByRole('button', { name: 'Acciones del turno de Predio A' }));
    await user.click(screen.getByRole('menuitem', { name: 'Cancelar turno' }));
    await user.click(screen.getByRole('button', { name: 'Confirmar cancelación' }));
    await waitFor(() => {
      expect(apiPost).toHaveBeenCalledWith(
        '/turnos/shift-1/cancelar',
        {},
        expect.anything(),
        expect.anything(),
      );
    });
  });

  it('un turno ya iniciado no se edita ni se cancela', async () => {
    mockQueries({
      list: [listRow({ startsAt: '2020-10-14T23:00:00.000Z', endsAt: '2020-10-15T11:00:00.000Z' })],
    });
    const user = userEvent.setup();
    renderPage('/turnos?vista=lista');
    await user.click(await screen.findByRole('button', { name: 'Acciones del turno de Predio A' }));
    expect(screen.queryByRole('menuitem', { name: 'Editar' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Cancelar turno' })).not.toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Ver detalle' })).toBeInTheDocument();
  });
});

describe('<ShiftsPage /> formulario', () => {
  it('crea un turno válido y muestra sus cuatro ventanas esperadas', async () => {
    mockQueries();
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Nuevo turno' }));
    await fillNewShift(user, '20:00', '08:00');
    const windows = screen.getByText('Ventanas esperadas: 4').parentElement;
    for (const label of ['22:00–00:00', '00:00–02:00', '02:00–04:00', '04:00–06:00'])
      expect(windows).toHaveTextContent(label);
    await user.click(screen.getByRole('button', { name: 'Guardar turno' }));
    await waitFor(() => {
      expect(apiPost).toHaveBeenCalledWith(
        '/turnos',
        expect.objectContaining({ siteId: 'site-1', roundIds: ['round-1'] }),
        expect.anything(),
        expect.anything(),
      );
    });
    expect(await screen.findByText('Turno creado.')).toBeInTheDocument();
  });

  it('avisa cuando el predio no tiene rondas activas', async () => {
    mockQueries();
    const fallback = jest.mocked(apiGet).getMockImplementation();
    if (!fallback) throw new Error('Falta el mock de consultas');
    jest
      .mocked(apiGet)
      .mockImplementation((path, schema) =>
        path.startsWith('/predios/site-1/rondas')
          ? Promise.resolve([] as never)
          : fallback(path, schema),
      );
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Nuevo turno' }));
    await user.selectOptions(screen.getByLabelText('Predio del turno'), 'site-1');
    expect(await screen.findByText(/no tiene rondas activas/)).toBeInTheDocument();
  });

  it.each([
    ['in_progress', false],
    ['closed', false],
    ['cancelled', true],
  ])('con un turno vecino %s, avisar ventanas sin cubrir = %s', async (status, warns) => {
    mockQueries({
      neighbours: [
        listRow({
          id: 'covering',
          startsAt: '2030-10-15T04:00:00.000Z',
          endsAt: '2030-10-15T09:00:00.000Z',
          status,
        }),
      ],
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Nuevo turno' }));
    await fillNewShift(user, '21:00', '01:00');
    if (warns)
      expect(await screen.findByText(/no quedan cubiertas/)).toHaveTextContent('00:00–02:00');
    else {
      await waitFor(() => {
        expect(apiGet).toHaveBeenCalledWith(
          expect.stringMatching(/^\/turnos\?predio=site-1&desde/),
          expect.anything(),
        );
      });
      expect(screen.queryByText(/no quedan cubiertas/)).not.toBeInTheDocument();
    }
  });

  it('no deja guardar un turno que corta una vuelta y lo corrige con la hora sugerida', async () => {
    mockQueries();
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Nuevo turno' }));
    // Ronda de 22:00 a 06:00 cada 120: las 23:00 caen dentro de la vuelta 22:00–00:00.
    await fillNewShift(user, '23:00', '08:00');
    expect(
      await screen.findByText('El turno corta la vuelta 22:00–00:00 de la ronda Perimetral.'),
    ).toBeInTheDocument();
    expect(screen.getByText(/tendría solo 60 minutos para una vuelta de 120/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Guardar turno' })).toBeDisabled();
    await user.click(
      screen.getByRole('button', { name: /^Empezar el turno a las 22:00 \(ronda / }),
    );
    expect(screen.getByLabelText('Hora de inicio (24 h)')).toHaveValue('22:00');
    expect(screen.queryByText(/El turno corta la vuelta/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Guardar turno' })).toBeEnabled();
    expect(screen.getByText(/Cada vuelta le toca al turno en el que termina/)).toBeInTheDocument();
  });

  it('muestra el 400 de desalineación si la ronda cambió antes de guardar', async () => {
    mockQueries();
    jest.mocked(apiPost).mockRejectedValueOnce(
      new ApiError('desalineado', 400, {
        code: 'SHIFT_MISALIGNED_WITH_ROUND',
        message: 'El turno corta la vuelta 07:00–08:00 de la ronda Perimetral',
        misaligned: [
          {
            roundId: 'round-1',
            roundName: 'Perimetral',
            border: 'end',
            label: '07:00–08:00',
            previousBorderUtc: '2030-10-15T10:00:00.000Z',
            nextBorderUtc: '2030-10-15T11:00:00.000Z',
          },
        ],
      }),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Nuevo turno' }));
    await fillNewShift(user, '20:00', '08:00');
    await user.click(screen.getByRole('button', { name: 'Guardar turno' }));
    expect(
      await screen.findByText('El turno corta la vuelta 07:00–08:00 de la ronda Perimetral.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Guardar turno' })).toBeDisabled();
    await user.click(
      screen.getByRole('button', { name: /^Terminar el turno a las 07:00 \(ronda / }),
    );
    expect(screen.getByLabelText('Hora de fin (24 h)')).toHaveValue('07:00');
    expect(screen.getByRole('button', { name: 'Guardar turno' })).toBeEnabled();
  });

  it('avisa que un turno superpuesto con la misma ronda hace sus propias vueltas', async () => {
    mockQueries({ neighbours: [listRow({ id: 'other' })] });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Nuevo turno' }));
    await fillNewShift(user, '20:00', '08:00');
    expect(await screen.findByText(/Se superpone con el turno de Pedro Díaz/)).toHaveTextContent(
      '20:00 a 08:00, Perimetral',
    );
    expect(screen.getByText(/los registros de un vigilador no cuentan/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Guardar turno' })).toBeEnabled();
  });

  it('muestra el turno que causa una superposición', async () => {
    mockQueries();
    jest.mocked(apiPost).mockRejectedValueOnce(
      new ApiError('conflicto', 409, {
        code: 'SHIFT_OVERLAP',
        shift: { site: { name: 'Predio ocupado' } },
      }),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Nuevo turno' }));
    await fillNewShift(user, '20:00', '08:00');
    await user.selectOptions(screen.getByLabelText('Vigilador del turno'), 'guard-1');
    await user.click(screen.getByRole('button', { name: 'Guardar turno' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Turno en conflicto: Predio ocupado',
    );
  });
});
