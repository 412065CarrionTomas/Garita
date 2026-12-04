import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UserEvent } from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import type * as ApiClient from '@/lib/api-client';
import { ApiError, apiGet, apiPost } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import {
  defaultSupervisionApi,
  detail,
  detailWith,
  predio,
  row,
  shiftNotice,
} from '@/test/supervision-fixtures';
import { mockSupervisionApi } from '@/test/supervision-api';
import { useRealtime } from '@/lib/realtime';
import { time } from './contracts';
import { ShiftDetailPage } from './shift-detail-page';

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
jest.mock('react-router', () => ({
  ...jest.requireActual<Record<string, unknown>>('@/test/react-router'),
  useParams: () => ({ id: 's1' }),
}));

beforeEach(() => {
  user = userEvent.setup();
  jest.clearAllMocks();
  // Un error o una respuesta pendiente de un test no debe llegar al siguiente.
  jest.mocked(apiPost).mockReset();
  mockListeners.clear();
  mockSupervisionApi();
});

// Un turno que todavía no cerró: no puede tener hora de cierre, a diferencia del detalle base.
const NOT_CLOSED = { closedAt: null, closedEarly: false, closeReason: null, closedBy: null };
const inProgress = detailWith({
  ...detail,
  status: 'in_progress',
  canCover: true,
  actual: { ...detail.actual, ...NOT_CLOSED },
});

function renderDetail() {
  return renderWithQueryClient(
    <MemoryRouter initialEntries={['/supervision/turnos/s1']}>
      <Routes>
        <Route path="/supervision/turnos/:id" element={<ShiftDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

/** Valor de una fila del resumen (el <dd> que sigue a su <dt>): otros textos iguales no cuentan. */
function summaryValue(label: string) {
  return screen.getByText(label, { selector: 'dt' }).nextElementSibling;
}

it('resume arriba vigilador, inicio real, señal, puntos y ventana actual', async () => {
  renderDetail();
  expect(await screen.findByText(new RegExp(`inició ${time(row.startsAt)}`))).toBeInTheDocument();
  expect(
    screen.getByText(`Sin contacto desde ${time(row.syncStatus.since)} (quedan 2 eventos)`),
  ).toBeInTheDocument();
  expect(summaryValue('Puntos')).toHaveTextContent('1 de 2');
  expect(summaryValue('Ventana actual')).toHaveTextContent('0/1');
  expect(screen.getByText(/Sin cobertura desde/)).toBeInTheDocument();
});

it('muestra ventanas, recorrido, rechazos y filtra marcas por gravedad', async () => {
  renderDetail();
  expect(await screen.findByRole('heading', { name: 'Rondas y ventanas' })).toBeInTheDocument();
  expect(screen.getByText('Pendiente de sincronizar')).toBeInTheDocument();
  expect(screen.getByText(/Sin cobertura desde/)).toHaveTextContent('Me descompuse');
  expect(screen.getByRole('list', { name: 'Puntos del recorrido' })).toHaveTextContent(
    '0 m del punto configurado',
  );
  expect(screen.getByText(/Código regenerado/)).toBeInTheDocument();
  // Los registros están en una sección plegada: hay que desplegarla antes de usar sus filtros.
  await user.click(screen.getByRole('heading', { name: 'Registros' }));
  await user.click(screen.getByLabelText('Solo marcados'));
  await user.selectOptions(screen.getByLabelText('Gravedad'), 'media');
  await waitFor(() => {
    expect(screen.getByText(/Fuera de rango/)).toBeInTheDocument();
  });
  expect(screen.queryByText(/Ubicación simulada/)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Cubrir el resto' })).toBeEnabled();
  expect(screen.getByText(/Cerrada antes de hora/)).toBeInTheDocument();
});

it('permite elegir reemplazo con teclado y advierte sobre el predio sin señal', async () => {
  jest.mocked(apiPost).mockResolvedValue({ shiftId: 's1', assignmentId: 'a2' });
  renderWithQueryClient(
    <MemoryRouter>
      <ShiftDetailPage />
    </MemoryRouter>,
  );
  await user.click(await screen.findByRole('button', { name: 'Cubrir el resto' }));
  const replacementStart = new Date('2030-01-02T07:00:00Z');
  const localStart = new Date(
    replacementStart.getTime() - replacementStart.getTimezoneOffset() * 60_000,
  )
    .toISOString()
    .slice(0, 16);
  fireEvent.change(screen.getByLabelText('Inicio del reemplazo (opcional: ahora)'), {
    target: { value: localStart },
  });
  await screen.findByRole('option', { name: 'Juan Pérez' });
  await user.selectOptions(await screen.findByLabelText('Vigilador'), 'u2');
  expect(screen.getByText(/podría no llegar al predio/)).toBeInTheDocument();
  expect(screen.getByText(/Podés confirmar igual/)).toBeInTheDocument();
  await user.click(
    within(screen.getByRole('dialog')).getByRole('button', { name: 'Cubrir el resto' }),
  );
  await waitFor(() => {
    expect(apiPost).toHaveBeenCalledWith(
      '/turnos/s1/reasignar',
      { guardId: 'u2', startsAt: replacementStart.toISOString() },
      expect.anything(),
      expect.anything(),
    );
  });
});

it('actualiza el punto y la ventana al llegar un registro sin recargar la página', async () => {
  let current = detail;
  jest
    .mocked(apiGet)
    .mockImplementation((path) => Promise.resolve((path === '/predios' ? [] : current) as never));
  function LiveDetail() {
    useRealtime(true);
    return <ShiftDetailPage />;
  }
  renderWithQueryClient(
    <MemoryRouter>
      <LiveDetail />
    </MemoryRouter>,
  );
  expect(await screen.findByText('Pendiente de sincronizar')).toBeInTheDocument();
  expect(screen.getByText('Sin registro', { selector: '[data-slot="stamp"]' })).toBeInTheDocument();
  const firstWindow = detail.windows[0];
  if (!firstWindow) throw new Error('Falta ventana en el detalle de prueba');
  current = detailWith({
    ...detail,
    windows: [{ ...firstWindow, status: 'complete', recordedCount: 2 }],
    points: detail.points.map((point) => ({ ...point, registered: true })),
  });
  act(() => {
    mockListeners.get('registro.nuevo')?.({
      shiftId: 's1',
      siteId: 'p1',
      checkpointId: 'c2',
      recordId: 'record3',
    });
  });
  await waitFor(() => {
    expect(screen.getByText('Completa')).toBeInTheDocument();
  });
  expect(screen.getAllByText('Registrado')).toHaveLength(2);
});

it('arma la foja: camino, tabla de puntos con hora registrada y faltante tras el cierre', async () => {
  renderDetail();
  expect(await screen.findByRole('heading', { name: 'Depósito Ruta 9' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Punto 1, Portón: Registrado' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Punto 2, Patio: Sin registro' })).toBeInTheDocument();
  const table = screen.getByRole('table');
  expect(within(table).getByText(time(row.startsAt))).toBeInTheDocument();
  await user.click(within(table).getByRole('button', { name: 'Patio' }));
  expect(screen.getByRole('button', { name: 'Punto 2, Patio: Sin registro' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

it('con la sección de detalle sin cargar, lo dice y deja reintentar', async () => {
  let failing = true;
  jest
    .mocked(apiGet)
    .mockImplementation((path) =>
      path.endsWith('/detalle') && failing
        ? Promise.reject(new ApiError('caído', 500))
        : Promise.resolve(defaultSupervisionApi(path) as never),
    );
  renderDetail();
  expect(await screen.findByRole('region', { name: 'Detalle del turno' })).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('No pudimos cargar el turno.');
  failing = false;
  await user.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect(await screen.findByRole('heading', { name: 'Depósito Ruta 9' })).toBeInTheDocument();
});

describe('detalle del turno', () => {
  // Los diálogos de cerrar (con y sin datos) y su confirmación están en avisos/shift-close.test.tsx:
  // acá se prueba lo que allí no: cancelarlos.
  it('con el turno en curso, cerrarlo se puede cancelar con Escape', async () => {
    mockSupervisionApi({
      detail: inProgress,
    });
    renderDetail();
    expect(await screen.findByRole('button', { name: 'Reasignar' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cerrar turno' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Cerrar turno' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('cerrar sin datos se puede cancelar con Escape', async () => {
    mockSupervisionApi({
      avisos: { items: [shiftNotice('s1')], total: 1, openCount: 1, unseenOpenCount: 0 },
    });
    renderDetail();
    await user.click(await screen.findByRole('button', { name: 'Cerrar sin datos' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Cerrar sin datos' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  beforeEach(() => {
    // El mapa de la foja necesita el estilo; sin él no pinta sus marcadores.
    jest.mocked(fetch).mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ version: 8, sources: {}, layers: [] }),
    } as Response);
  });

  afterEach(() => {
    jest.mocked(fetch).mockReset();
  });

  it.each([
    ['con sincronización al día', { syncStatus: { status: 'al_dia' as const } }, 'Al día'],
    ['sin sincronizar', { syncStatus: { status: 'sin_sincronizar' as const } }, 'Sin sincronizar'],
    [
      'sin dato en un predio con señal',
      { syncStatus: null, site: { ...detail.site, connectivityType: 'with_signal' } },
      'Predio con señal',
    ],
    ['sin dato en un predio sin señal', { syncStatus: null }, 'Predio sin señal'],
  ])('la señal %s', async (_label, overrides, text) => {
    mockSupervisionApi({ detail: detailWith({ ...detail, ...overrides }) });
    renderDetail();
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it('si el turno empezó tarde lo dice con la demora', async () => {
    mockSupervisionApi({
      detail: detailWith({
        ...detail,
        status: 'in_progress',
        scheduled: { startsAt: '2030-01-01T20:00:00Z', endsAt: row.endsAt },
        actual: { ...detail.actual, ...NOT_CLOSED, startedAt: '2030-01-01T20:12:00Z' },
      }),
    });
    renderDetail();
    expect(
      await screen.findByText(new RegExp(`inició ${time('2030-01-01T20:12:00Z')}, 12 min tarde`)),
    ).toBeInTheDocument();
  });

  it('si ya pasó la hora de inicio y no empezó, lo cuenta', async () => {
    // 30 s de margen: con justo 45 min, un milisegundo de deriva daría 44 min.
    mockSupervisionApi({
      detail: detailWith({
        ...detail,
        status: 'scheduled',
        scheduled: {
          startsAt: new Date(Date.now() - 45 * 60_000 - 30_000).toISOString(),
          endsAt: row.endsAt,
        },
        actual: { ...detail.actual, ...NOT_CLOSED, startedAt: null },
      }),
    });
    renderDetail();
    expect(await screen.findByText(/sin iniciar, 45 min tarde/)).toBeInTheDocument();
  });

  it('antes de la hora de inicio no muestra demora', async () => {
    mockSupervisionApi({
      detail: detailWith({
        ...detail,
        status: 'scheduled',
        scheduled: {
          startsAt: new Date(Date.now() + 2 * 3_600_000).toISOString(),
          endsAt: row.endsAt,
        },
        actual: { ...detail.actual, ...NOT_CLOSED, startedAt: null },
      }),
    });
    renderDetail();
    expect(await screen.findByRole('heading', { name: 'Depósito Ruta 9' })).toBeInTheDocument();
    expect(screen.queryByText(/sin iniciar/)).not.toBeInTheDocument();
    expect(
      screen.getByText('No iniciado', { selector: '[data-slot="badge"]' }),
    ).toBeInTheDocument();
  });

  it('un turno en curso sin inicio registrado no muestra demora', async () => {
    mockSupervisionApi({
      detail: detailWith({
        ...detail,
        status: 'in_progress',
        actual: { ...detail.actual, ...NOT_CLOSED, startedAt: null },
      }),
    });
    renderDetail();
    expect(await screen.findByRole('heading', { name: 'Depósito Ruta 9' })).toBeInTheDocument();
    expect(screen.queryByText(/sin iniciar|inició/)).not.toBeInTheDocument();
  });

  it('la ventana actual es la que está en curso, aunque la API la mande después de otra', async () => {
    mockSupervisionApi({
      detail: detailWith({
        ...detail,
        windows: [
          {
            id: 'w1',
            roundId: 'r1',
            windowIndex: 0,
            startsAt: '2030-01-01T20:00:00Z',
            endsAt: '2030-01-01T21:00:00Z',
            status: 'complete',
            severityLevel: null,
            recordedCount: 2,
            expectedCount: 2,
          },
          {
            id: 'w2',
            roundId: 'r1',
            windowIndex: 1,
            startsAt: '2030-01-01T21:00:00Z',
            endsAt: '2030-01-01T22:00:00Z',
            status: 'in_progress',
            severityLevel: null,
            recordedCount: 0,
            expectedCount: 2,
          },
        ],
      }),
    });
    renderDetail();
    expect(await screen.findByText('Ventana actual', { selector: 'dt' })).toBeInTheDocument();
    expect(summaryValue('Ventana actual')).toHaveTextContent(
      `${time('2030-01-01T21:00:00Z')}–${time('2030-01-01T22:00:00Z')}`,
    );
    expect(summaryValue('Ventana actual')).toHaveTextContent('1/2');
  });

  it('sin ventana en curso lo dice', async () => {
    mockSupervisionApi({
      detail: detailWith({
        ...detail,
        windows: [
          {
            id: 'w1',
            roundId: 'r1',
            windowIndex: 0,
            startsAt: '2030-01-01T20:00:00Z',
            endsAt: '2030-01-01T21:00:00Z',
            status: 'complete',
            severityLevel: null,
            recordedCount: 2,
            expectedCount: 2,
          },
        ],
      }),
    });
    renderDetail();
    expect(await screen.findByText('Sin ventana en curso')).toBeInTheDocument();
  });

  it('sin vigilador en el turno lo dice donde va el nombre', async () => {
    mockSupervisionApi({ detail: detailWith({ ...detail, assignments: [] }) });
    renderDetail();
    expect(await screen.findByText('Sin vigilador')).toBeInTheDocument();
  });

  it('en la foja, el mapa muestra el predio con sus puntos registrados', async () => {
    mockSupervisionApi({
      predios: [predio('p1', '-34.60', '-58.40')],
      detail,
    });
    renderDetail();
    expect(
      await screen.findByRole('button', { name: 'Depósito Ruta 9: 1 de 2 puntos registrados' }),
    ).toBeInTheDocument();
  });

  it('con un predio que tiene señal, reasignar no advierte por demora', async () => {
    mockSupervisionApi({
      detail: detailWith({
        ...inProgress,
        site: { ...detail.site, connectivityType: 'with_signal', minutesToSignal: null },
      }),
    });
    renderDetail();
    await user.click(await screen.findByRole('button', { name: 'Reasignar' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByRole('option', { name: 'Juan Pérez' });
    await user.selectOptions(within(dialog).getByLabelText('Vigilador'), 'u2');
    expect(within(dialog).queryByText(/podría no llegar/)).not.toBeInTheDocument();
  });
});
