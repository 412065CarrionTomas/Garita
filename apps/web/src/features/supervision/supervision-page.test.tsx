import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UserEvent } from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import type * as ApiClient from '@/lib/api-client';
import { ApiError, apiGet } from '@/lib/api-client';
import { useAccountSuspension } from '@/features/cuenta/suspendida/use-account-suspension';
import { renderWithQueryClient } from '@/test/render';
import { defaultSupervisionApi, liveRow, predio, row } from '@/test/supervision-fixtures';
import { mockSupervisionApi } from '@/test/supervision-api';
import { useRealtime } from '@/lib/realtime';
import { time } from './contracts';
import { SupervisionPage } from './supervision-page';

let user: UserEvent;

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

jest.mock('@/lib/api-client', () => ({
  ...jest.requireActual<typeof ApiClient>('@/lib/api-client'),
  apiGet: jest.fn(),
  apiPost: jest.fn(),
}));
jest.mock('@/features/cuenta/suspendida/use-account-suspension', () => ({
  useAccountSuspension: jest.fn(() => false),
}));
const mockNavigate = jest.fn();
jest.mock('react-router', () => ({
  ...jest.requireActual<Record<string, unknown>>('@/test/react-router'),
  useNavigate: () => mockNavigate,
}));

beforeEach(() => {
  user = userEvent.setup();
  jest.clearAllMocks();
  mockListeners.clear();
  mockSupervisionApi();
});

const site = (id: string, name: string) => ({ id, name });

/** Sello del predio: su etiqueta visible (hechos/total, o '–') y su estado en data-state (off, late, normal). */
function expectSite(name: string, label: string, state: string) {
  const button = screen.getByRole('button', { name });
  expect(within(button).getByText(label)).toBeInTheDocument();
  expect(button).toHaveAttribute('data-state', state);
}

function renderPage() {
  return renderWithQueryClient(
    <MemoryRouter>
      <SupervisionPage />
    </MemoryRouter>,
  );
}

/** El mapa pinta sus marcadores cuando llega el estilo; jsdom no trae Response, alcanza con lo que lee useMapStyle. */
function mapStyleLoads() {
  jest.mocked(fetch).mockResolvedValue({
    ok: true,
    status: 200,
    json: () => Promise.resolve({ version: 8, sources: {}, layers: [] }),
  } as Response);
}

it('con la cuenta suspendida no pide los predios: la API los rechazaría', async () => {
  jest.mocked(useAccountSuspension).mockReturnValue(true);
  try {
    renderPage();
    await waitFor(() => {
      expect(apiGet).toHaveBeenCalledWith('/supervision/turnos', expect.anything());
    });
    expect(apiGet).not.toHaveBeenCalledWith('/predios', expect.anything());
  } finally {
    jest.mocked(useAccountSuspension).mockReturnValue(false);
  }
});

it('muestra estados, hora de contacto y filtros operables con teclado', async () => {
  renderPage();
  // Lo corto en la fila; el texto completo, al pasar el mouse.
  expect(await screen.findByText(`Desde las ${time(row.syncStatus.since)}`)).toHaveAttribute(
    'title',
    `Sin contacto desde ${time(row.syncStatus.since)} (quedan 2 eventos)`,
  );
  expect(screen.getByText('Sin contacto', { selector: '[data-slot="badge"]' })).toBeInTheDocument();
  const status = screen.getByLabelText('Qué turnos ver');
  expect(status).toHaveValue('live');
  await user.selectOptions(status, 'finished');
  expect(screen.getByText('Todavía no terminó ningún turno')).toBeInTheDocument();
  await user.selectOptions(status, 'problems');
  expect(screen.getByRole('link', { name: 'Depósito Ruta 9' })).toHaveAttribute(
    'href',
    '/supervision/turnos/s1',
  );
});

it('filtra por predio o vigilador, con buscador o desplegables', async () => {
  mockSupervisionApi({
    shifts: [
      liveRow,
      {
        ...liveRow,
        id: 's2',
        site: { id: 'p2', name: 'Torre Alvear' },
        assignment: { guardId: 'g2', guard: { firstName: 'Ana', lastName: 'Paz' } },
      },
    ],
  });
  renderPage();
  await screen.findByRole('link', { name: 'Torre Alvear' });
  await user.selectOptions(screen.getByLabelText('Vigilador'), 'g1');
  expect(screen.queryByRole('link', { name: 'Torre Alvear' })).not.toBeInTheDocument();
  await user.selectOptions(screen.getByLabelText('Vigilador'), '');
  await user.type(screen.getByRole('searchbox'), 'ana');
  expect(screen.getByRole('link', { name: 'Torre Alvear' })).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Depósito Ruta 9' })).not.toBeInTheDocument();
  await user.selectOptions(screen.getByLabelText('Predio'), 'p1');
  expect(screen.getByText('Ningún turno coincide con los filtros')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Quitar los filtros' }));
  expect(screen.getAllByRole('link')).toHaveLength(2);
});

it('al pasar el mouse marca solo ese turno aunque el predio tenga otro', async () => {
  mockSupervisionApi({ shifts: [liveRow, { ...liveRow, id: 's2' }] });
  renderPage();
  await screen.findAllByRole('link', { name: 'Depósito Ruta 9' });
  const [, first, second] = screen.getAllByRole('row');
  if (!first || !second) throw new Error('faltan filas');
  fireEvent.mouseEnter(first);
  expect(first).toHaveAttribute('data-state', 'selected');
  expect(second).not.toHaveAttribute('data-state');
});

it.each([
  ['without_guard', 'Sin vigilador'],
  ['no_show', 'No presentado'],
  ['uncovered', 'Sin cobertura'],
])('destaca %s', async (status, label) => {
  mockSupervisionApi({ shifts: [{ ...liveRow, status, syncStatus: null }] });
  renderPage();
  await user.selectOptions(await screen.findByLabelText('Qué turnos ver'), 'problems');
  expect(await screen.findByText(label, { selector: '[data-slot="badge"]' })).toBeInTheDocument();
});

it.each([
  ['sincronizando', 'Quedan 2 eventos'],
  ['esperando_hasta', `Sincroniza hasta ${time('2030-01-01T18:20:00Z')}`],
])('muestra %s', async (status, expected) => {
  mockSupervisionApi({
    shifts: [
      {
        ...liveRow,
        syncStatus:
          status === 'sincronizando'
            ? { status, pendingCount: 2 }
            : { status, deadline: '2030-01-01T18:20:00Z' },
      },
    ],
  });
  renderPage();
  expect(await screen.findByText(expected)).toBeInTheDocument();
});

it('soporta 100 turnos simultáneos', async () => {
  mockSupervisionApi({
    shifts: Array.from({ length: 100 }, (_, index) => ({
      ...row,
      id: `s-${index}`,
      site: { id: `p-${index % 5}`, name: `Predio ${index % 5}` },
    })),
  });
  renderPage();
  expect(await screen.findAllByRole('link', { name: /^Predio / })).toHaveLength(100);
});

it('junta las tardías en los problemas y resume las ventanas en casilleros', async () => {
  mockSupervisionApi({
    shifts: [
      { ...liveRow, windows: { complete: 2, late: 1, pending: 1 } },
      {
        ...liveRow,
        syncStatus: null,
        id: 's2',
        site: { id: 'p2', name: 'Torre Alvear' },
        windows: { complete: 4 },
      },
    ],
  });
  renderPage();
  expect(await screen.findByRole('link', { name: 'Torre Alvear' })).toBeInTheDocument();
  expect(screen.getByRole('img', { name: /4 de 4 ventanas a tiempo/ })).toBeInTheDocument();
  await user.selectOptions(screen.getByLabelText('Qué turnos ver'), 'problems');
  expect(screen.queryByRole('link', { name: 'Torre Alvear' })).not.toBeInTheDocument();
  expect(screen.getByText('Tardía', { selector: '[data-slot="badge"]' })).toBeInTheDocument();
});

it('una tardía que además perdió contacto muestra el sin contacto completo', async () => {
  mockSupervisionApi({ shifts: [{ ...liveRow, windows: { late: 1 } }] });
  renderPage();
  expect(
    await screen.findByText(`Sin contacto desde ${time(row.syncStatus.since)} (quedan 2 eventos)`),
  ).toBeInTheDocument();
  expect(screen.getByText('Tardía', { selector: '[data-slot="badge"]' })).toBeInTheDocument();
});

it('un turno en curso sin sincronizar figura como problema con su sello', async () => {
  mockSupervisionApi({ shifts: [{ ...liveRow, syncStatus: { status: 'sin_sincronizar' } }] });
  renderPage();
  expect(
    await screen.findByText('Sin sincronizar', { selector: '[data-slot="badge"]' }),
  ).toBeInTheDocument();
  await user.selectOptions(screen.getByLabelText('Qué turnos ver'), 'problems');
  expect(screen.getByRole('link', { name: 'Depósito Ruta 9' })).toBeInTheDocument();
});

it('un predio elegido que deja la lista no filtra ni se muestra, y vuelve si reaparece', async () => {
  const other = {
    ...liveRow,
    id: 's2',
    site: { id: 'p2', name: 'Torre Alvear' },
    assignment: { guardId: 'g2', guard: { firstName: 'Ana', lastName: 'Paz' } },
  };
  let current: unknown[] = [liveRow, other];
  jest.mocked(apiGet).mockImplementation(() => Promise.resolve(current as never));
  function LiveList() {
    useRealtime(true);
    return <SupervisionPage />;
  }
  renderWithQueryClient(
    <MemoryRouter>
      <LiveList />
    </MemoryRouter>,
  );
  await screen.findByRole('link', { name: 'Torre Alvear' });
  await user.selectOptions(screen.getByLabelText('Predio'), 'p2');
  expect(screen.queryByRole('link', { name: 'Depósito Ruta 9' })).not.toBeInTheDocument();
  current = [liveRow];
  act(() => {
    mockListeners.get('turno.actualizado')?.({ shiftId: 's1', siteId: 'p1' });
  });
  expect(await screen.findByRole('link', { name: 'Depósito Ruta 9' })).toBeInTheDocument();
  expect(screen.getByLabelText('Predio')).toHaveValue('');
});

describe('mapa de la lista', () => {
  beforeEach(() => {
    mapStyleLoads();
  });

  afterEach(() => {
    jest.mocked(fetch).mockReset();
  });

  it('pinta cada predio con coordenadas, con su estado y sus ventanas; el que no tiene coordenadas no aparece', async () => {
    mockSupervisionApi({
      predios: [
        predio('p1', '-34.60', '-58.40'),
        predio('p2', '-34.61', '-58.41'),
        predio('p3', '-34.62', '-58.42'),
        predio('p4', '-34.63', '-58.43'),
        // La latitud sirve pero la longitud no: el predio no se puede ubicar.
        predio('p5', '-34.64', 'no es un número'),
      ],
      shifts: [
        {
          ...liveRow,
          id: 's1',
          site: site('p1', 'Depósito Ruta 9'),
          windows: { complete: 1, pending: 2 },
        },
        {
          ...liveRow,
          id: 's2',
          site: site('p2', 'Torre Alvear'),
          syncStatus: null,
          windows: { complete: 2, late: 1 },
        },
        { ...liveRow, id: 's3', site: site('p3', 'Puerto Norte'), syncStatus: null, windows: {} },
        {
          ...liveRow,
          id: 's4',
          site: site('p4', 'Ribera Sur'),
          status: 'scheduled',
          syncStatus: null,
          windows: {},
        },
        { ...liveRow, id: 's5', site: site('p5', 'Sin Mapa'), syncStatus: null, windows: {} },
      ],
    });
    renderPage();
    await screen.findByRole('button', { name: 'Depósito Ruta 9: 1 de 3 ventanas completas' });
    // Depósito: sin contacto (off); Torre: ventana atrasada (late); Puerto: normal; Ribera: programado, que el mapa pinta como normal.
    expectSite('Depósito Ruta 9: 1 de 3 ventanas completas', '1/3', 'off');
    expectSite('Torre Alvear: 2 de 3 ventanas completas', '2/3', 'late');
    expectSite('Puerto Norte: 0 de 0 ventanas completas', '–', 'normal');
    expectSite('Ribera Sur: 0 de 0 ventanas completas', '–', 'normal');
    expect(screen.queryByRole('button', { name: /Sin Mapa/ })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sin Mapa' })).toBeInTheDocument();
  });

  it('en un predio con varios turnos, el mapa muestra el más urgente o el que está en curso', async () => {
    mockSupervisionApi({
      predios: [predio('p1', '-34.60', '-58.40'), predio('p2', '-34.61', '-58.41')],
      shifts: [
        // El primero del listado no es el más urgente: el mapa tiene que elegir por urgencia.
        { ...liveRow, id: 'b', syncStatus: null, windows: { pending: 4 } },
        // Dos turnos en curso: gana el de tardía, que es el más urgente.
        { ...liveRow, id: 'a', syncStatus: null, windows: { complete: 2, late: 1 } },
        // Uno programado y otro en curso en el mismo predio: gana el que está en curso.
        {
          ...liveRow,
          id: 'c',
          site: site('p2', 'Torre Alvear'),
          status: 'scheduled',
          syncStatus: null,
          windows: { complete: 0, pending: 3 },
        },
        {
          ...liveRow,
          id: 'd',
          site: site('p2', 'Torre Alvear'),
          syncStatus: null,
          windows: { complete: 1, pending: 1 },
        },
      ],
    });
    renderPage();
    expect(
      await screen.findByRole('button', { name: 'Depósito Ruta 9: 2 de 3 ventanas completas' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Torre Alvear: 1 de 2 ventanas completas' }),
    ).toBeInTheDocument();
  });

  it('al pasar sobre un predio resalta su turno; al tocarlo abre el turno', async () => {
    mockSupervisionApi({
      predios: [predio('p1', '-34.60', '-58.40')],
      shifts: [{ ...liveRow, syncStatus: null }],
    });
    renderPage();
    const marker = await screen.findByRole('button', { name: /Depósito Ruta 9:/ });
    const rowElement = screen.getByRole('row', { name: /Depósito Ruta 9/ });

    await user.hover(marker);
    expect(rowElement).toHaveAttribute('data-state', 'selected');
    await user.unhover(marker);
    expect(rowElement).not.toHaveAttribute('data-state');

    fireEvent.mouseEnter(rowElement);
    expect(rowElement).toHaveAttribute('data-state', 'selected');
    fireEvent.mouseLeave(rowElement);
    expect(rowElement).not.toHaveAttribute('data-state');

    await user.click(marker);
    expect(mockNavigate).toHaveBeenCalledWith('/supervision/turnos/s1');
  });

  it('cada 30 segundos recalcula qué turnos están vigentes', async () => {
    // Solo se congelan los intervalos: findBy y el timeout del test siguen en tiempo real.
    jest.useFakeTimers({ doNotFake: ['setTimeout', 'clearTimeout'] });
    try {
      mockSupervisionApi({
        shifts: [
          liveRow,
          {
            ...liveRow,
            id: 's2',
            site: site('p2', 'Torre Alvear'),
            status: 'scheduled',
            // Termina a los 20 s: sale de vigentes en la vuelta de los 30 s, no antes.
            endsAt: new Date(Date.now() + 20_000).toISOString(),
          },
        ],
      });
      renderPage();
      expect(await screen.findByRole('option', { name: 'Vigentes (2)' })).toBeInTheDocument();
      act(() => {
        jest.advanceTimersByTime(25_000);
      });
      expect(screen.getByRole('option', { name: 'Vigentes (2)' })).toBeInTheDocument();
      act(() => {
        jest.advanceTimersByTime(5_000);
      });
      expect(screen.getByRole('option', { name: 'Vigentes (1)' })).toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('lista de turnos', () => {
  it('si no carga los turnos lo avisa y deja reintentar', async () => {
    let failing = true;
    jest
      .mocked(apiGet)
      .mockImplementation((path) =>
        path === '/supervision/turnos' && failing
          ? Promise.reject(new ApiError('caído', 500))
          : Promise.resolve(defaultSupervisionApi(path) as never),
      );
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos cargar los turnos.');
    failing = false;
    await user.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByRole('link', { name: 'Depósito Ruta 9' })).toBeInTheDocument();
  });

  it('sin turnos de hoy lo dice', async () => {
    mockSupervisionApi({ shifts: [] });
    renderPage();
    expect(await screen.findByText('Sin turnos en curso')).toBeInTheDocument();
  });

  it('un turno sin vigilador se ve como tal, y el filtro "Sin vigilador" lo deja solo', async () => {
    mockSupervisionApi({
      shifts: [
        liveRow,
        { ...liveRow, id: 's2', site: site('p2', 'Torre Alvear'), assignment: null },
      ],
    });
    renderPage();
    expect(await screen.findByText('Sin vigilador asignado')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Vigilador'), 'sin-vigilador');
    expect(screen.getByRole('link', { name: 'Torre Alvear' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Depósito Ruta 9' })).not.toBeInTheDocument();
  });

  it('se puede ordenar por predio o por hora del turno', async () => {
    mockSupervisionApi({
      shifts: [
        liveRow,
        {
          ...liveRow,
          id: 's2',
          site: site('p2', 'Torre Alvear'),
          startsAt: new Date(Date.now() - 7_200_000).toISOString(),
        },
      ],
    });
    renderPage();
    await screen.findByRole('link', { name: 'Torre Alvear' });
    // Por hora: el turno que empezó antes va primero (Torre Alvear, empezó hace dos horas).
    await user.click(screen.getByRole('button', { name: 'Turno' }));
    expect(screen.getAllByRole('row')[1]).toHaveTextContent('Torre Alvear');
    // Por predio y vigilador: "Depósito" va antes que "Torre".
    await user.click(screen.getByRole('button', { name: 'Predio y vigilador' }));
    expect(screen.getAllByRole('row')[1]).toHaveTextContent('Depósito Ruta 9');
  });
});
