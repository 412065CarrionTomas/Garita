import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { ApiError, apiGet, apiPost } from '@/lib/api-client';
import { useAccountSuspension } from '@/features/cuenta/suspendida/use-account-suspension';
import { renderWithQueryClient } from '@/test/render';
import { SupervisionPage } from './supervision-page';
import { ShiftDetailPage } from './shift-detail-page';
import { time } from './contracts';
import { useRealtime } from '@/lib/realtime';
import { ReassignDialog } from './reassign-dialog';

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
jest.mock('@/features/cuenta/suspendida/use-account-suspension', () => ({
  useAccountSuspension: jest.fn(() => false),
}));
jest.mock('react-router', () => ({
  ...jest.requireActual<Record<string, unknown>>('@/test/react-router'),
  useParams: () => ({ id: 's1' }),
}));

const row = {
  id: 's1',
  site: { id: 'p1', name: 'Depósito Ruta 9' },
  startsAt: '2030-01-01T20:00:00Z',
  endsAt: '2030-01-02T08:00:00Z',
  status: 'in_progress',
  syncStatus: { status: 'sin_contacto', since: '2030-01-01T22:05:00Z', pendingCount: 2 },
  assignment: { guard: { firstName: 'Pedro', lastName: 'Díaz' } },
  windows: {},
};
// Vigente: empezó hace una hora y termina en siete.
const liveRow = {
  ...row,
  startsAt: new Date(Date.now() - 3_600_000).toISOString(),
  endsAt: new Date(Date.now() + 7 * 3_600_000).toISOString(),
  assignment: { guardId: 'g1', guard: { firstName: 'Pedro', lastName: 'Díaz' } },
};
const detail = {
  id: 's1',
  site: { ...row.site, connectivityType: 'without_signal', minutesToSignal: 200 },
  status: 'uncovered',
  scheduled: { startsAt: row.startsAt, endsAt: row.endsAt },
  actual: {
    startedAt: row.startsAt,
    closedAt: '2030-01-02T01:30:00Z',
    closedEarly: true,
    closeReason: 'Me descompuse',
    closedBy: null,
  },
  syncStatus: row.syncStatus,
  phoneWithoutNfc: true,
  assignments: [
    {
      id: 'a1',
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      isCurrent: true,
      result: 'closed_early',
      reassignedAt: null,
      guard: row.assignment.guard,
      assignedBy: { firstName: 'Ana', lastName: 'López' },
    },
  ],
  rounds: [{ id: 'r1', name: 'Perimetral' }],
  windows: [
    {
      id: 'w1',
      roundId: 'r1',
      windowIndex: 0,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      status: 'pending_sync',
      severityLevel: null,
      recordedCount: 1,
      expectedCount: 2,
    },
  ],
  points: [
    { id: 'c1', name: 'Portón', latitude: -34, longitude: -58, registered: true },
    { id: 'c2', name: 'Patio', latitude: -34, longitude: -58, registered: false },
  ],
  route: [{ checkpointId: 'c1', latitude: -34, longitude: -58, occurredAtDevice: row.startsAt }],
  records: [
    {
      id: 'record1',
      checkpointId: 'c1',
      occurredAtDevice: row.startsAt,
      flags: [{ id: 'f1', reason: 'Fuera de rango', severity: 'media' }],
    },
    {
      id: 'record2',
      checkpointId: 'c1',
      occurredAtDevice: row.startsAt,
      flags: [{ id: 'f2', reason: 'Ubicación simulada', severity: 'grave' }],
    },
  ],
  rejectedAttempts: [
    {
      id: 'i1',
      method: 'qr',
      reason: 'Código regenerado',
      occurredAtDevice: row.startsAt,
      highlighted: true,
    },
  ],
  canCover: true,
};

// GET /turnos/s1: el diálogo de reasignación mira las rondas del turno.
const shiftRow = (rounds: unknown[] = []) => ({
  id: 's1',
  siteId: 'p1',
  startsAt: row.startsAt,
  endsAt: row.endsAt,
  serviceDate: '2030-01-01',
  status: 'scheduled',
  site: { name: 'Depósito Ruta 9', company: { timezone: 'America/Argentina/Buenos_Aires' } },
  assignments: [],
  rounds,
});

beforeEach(() => {
  jest
    .mocked(apiGet)
    .mockImplementation((path) =>
      Promise.resolve(
        (path.includes('/detalle')
          ? detail
          : path.includes('/reemplazos')
            ? [{ id: 'u2', firstName: 'Juan', lastName: 'Pérez' }]
            : path === '/turnos/s1'
              ? shiftRow()
              : [liveRow]) as never,
      ),
    );
});

it('con la cuenta suspendida no pide los predios: la API los rechazaría', async () => {
  jest.mocked(useAccountSuspension).mockReturnValue(true);
  try {
    renderWithQueryClient(
      <MemoryRouter>
        <SupervisionPage />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(apiGet).toHaveBeenCalledWith('/supervision/turnos', expect.anything());
    });
    expect(apiGet).not.toHaveBeenCalledWith('/predios', expect.anything());
  } finally {
    jest.mocked(useAccountSuspension).mockReturnValue(false);
  }
});

it('muestra estados, hora de contacto y filtros operables con teclado', async () => {
  renderWithQueryClient(
    <MemoryRouter>
      <SupervisionPage />
    </MemoryRouter>,
  );
  // Lo corto en la fila; el texto completo, al pasar el mouse.
  expect(await screen.findByText(`Desde las ${time(row.syncStatus.since)}`)).toHaveAttribute(
    'title',
    `Sin contacto desde ${time(row.syncStatus.since)} (quedan 2 eventos)`,
  );
  expect(screen.getByText('Sin contacto', { selector: '[data-slot="badge"]' })).toBeInTheDocument();
  const status = screen.getByLabelText('Qué turnos ver');
  expect(status).toHaveValue('live');
  await userEvent.selectOptions(status, 'finished');
  expect(screen.getByText('Todavía no terminó ningún turno')).toBeInTheDocument();
  await userEvent.selectOptions(status, 'problems');
  expect(screen.getByRole('link', { name: 'Depósito Ruta 9' })).toHaveAttribute(
    'href',
    '/supervision/turnos/s1',
  );
});

it('filtra por predio o vigilador, con buscador o desplegables', async () => {
  jest.mocked(apiGet).mockResolvedValue([
    liveRow,
    {
      ...liveRow,
      id: 's2',
      site: { id: 'p2', name: 'Torre Alvear' },
      assignment: { guardId: 'g2', guard: { firstName: 'Ana', lastName: 'Paz' } },
    },
  ] as never);
  renderWithQueryClient(
    <MemoryRouter>
      <SupervisionPage />
    </MemoryRouter>,
  );
  await screen.findByRole('link', { name: 'Torre Alvear' });
  await userEvent.selectOptions(screen.getByLabelText('Vigilador'), 'g1');
  expect(screen.queryByRole('link', { name: 'Torre Alvear' })).not.toBeInTheDocument();
  await userEvent.selectOptions(screen.getByLabelText('Vigilador'), '');
  await userEvent.type(screen.getByRole('searchbox'), 'ana');
  expect(screen.getByRole('link', { name: 'Torre Alvear' })).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Depósito Ruta 9' })).not.toBeInTheDocument();
  await userEvent.selectOptions(screen.getByLabelText('Predio'), 'p1');
  expect(screen.getByText('Ningún turno coincide con los filtros')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Quitar los filtros' }));
  expect(screen.getAllByRole('link')).toHaveLength(2);
});

it('al pasar el mouse marca solo ese turno aunque el predio tenga otro', async () => {
  jest.mocked(apiGet).mockResolvedValue([liveRow, { ...liveRow, id: 's2' }] as never);
  renderWithQueryClient(
    <MemoryRouter>
      <SupervisionPage />
    </MemoryRouter>,
  );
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
  jest.mocked(apiGet).mockResolvedValue([{ ...liveRow, status, syncStatus: null }] as never);
  renderWithQueryClient(
    <MemoryRouter>
      <SupervisionPage />
    </MemoryRouter>,
  );
  await userEvent.selectOptions(await screen.findByLabelText('Qué turnos ver'), 'problems');
  expect(await screen.findByText(label, { selector: '[data-slot="badge"]' })).toBeInTheDocument();
});

it.each([
  ['sincronizando', 'Quedan 2 eventos'],
  ['esperando_hasta', `Sincroniza hasta ${time('2030-01-01T18:20:00Z')}`],
])('muestra %s', async (status, expected) => {
  jest.mocked(apiGet).mockResolvedValue([
    {
      ...liveRow,
      syncStatus:
        status === 'sincronizando'
          ? { status, pendingCount: 2 }
          : { status, deadline: '2030-01-01T18:20:00Z' },
    },
  ] as never);
  renderWithQueryClient(
    <MemoryRouter>
      <SupervisionPage />
    </MemoryRouter>,
  );
  expect(await screen.findByText(expected)).toBeInTheDocument();
});

it('resume arriba vigilador, inicio real, señal, puntos y ventana actual', async () => {
  renderWithQueryClient(
    <MemoryRouter initialEntries={['/supervision/turnos/s1']}>
      <Routes>
        <Route path="/supervision/turnos/:id" element={<ShiftDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );
  expect(await screen.findByText(new RegExp(`inició ${time(row.startsAt)}`))).toBeInTheDocument();
  expect(
    screen.getByText(`Sin contacto desde ${time(row.syncStatus.since)} (quedan 2 eventos)`),
  ).toBeInTheDocument();
  expect(screen.getByText('Puntos').parentElement).toHaveTextContent('1 de 2');
  expect(screen.getByText('0/1')).toBeInTheDocument();
  expect(screen.getByText(/Sin cobertura desde/)).toBeInTheDocument();
});

it('muestra ventanas, recorrido, rechazos y filtra marcas por gravedad', async () => {
  renderWithQueryClient(
    <MemoryRouter initialEntries={['/supervision/turnos/s1']}>
      <Routes>
        <Route path="/supervision/turnos/:id" element={<ShiftDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );
  expect(await screen.findByRole('heading', { name: 'Rondas y ventanas' })).toBeInTheDocument();
  expect(screen.getByText('Pendiente de sincronizar')).toBeInTheDocument();
  expect(screen.getByText(/Sin cobertura desde/)).toHaveTextContent('Me descompuse');
  expect(screen.getByRole('list', { name: 'Puntos del recorrido' })).toHaveTextContent(
    '0 m del punto configurado',
  );
  expect(screen.getByText(/Código regenerado/)).toBeInTheDocument();
  await userEvent.click(screen.getByLabelText('Solo marcados'));
  await userEvent.selectOptions(screen.getByLabelText('Gravedad'), 'media');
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
  await userEvent.click(await screen.findByRole('button', { name: 'Cubrir el resto' }));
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
  await userEvent.selectOptions(await screen.findByLabelText('Vigilador'), 'u2');
  expect(screen.getByText(/podría no llegar al predio/)).toBeInTheDocument();
  expect(screen.getByText(/Podés confirmar igual/)).toBeInTheDocument();
  await userEvent.click(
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

it('valida el horario, mantiene el foco en el diálogo y permite cancelar con Escape', async () => {
  const onOpenChange = jest.fn();
  renderWithQueryClient(
    <ReassignDialog
      shiftId="s1"
      endsAt={row.endsAt}
      minutesToSignal={null}
      covering={false}
      open
      onOpenChange={onOpenChange}
    />,
  );
  const guard = await screen.findByLabelText('Vigilador');
  await waitFor(() => {
    expect(guard).toBeEnabled();
  });
  guard.focus();
  expect(guard).toHaveFocus();
  await userEvent.selectOptions(guard, 'u2');
  await userEvent.tab();
  const start = screen.getByLabelText('Inicio del reemplazo (opcional: ahora)');
  expect(start).toHaveFocus();
  fireEvent.change(start, { target: { value: '2030-01-02T09:00' } });
  expect(start).toHaveAttribute('aria-invalid', 'true');
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Elegí una hora entre ahora y el fin del turno.',
  );
  expect(screen.getByRole('button', { name: 'Reasignar' })).toBeDisabled();
  await userEvent.keyboard('{Escape}');
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

it('muestra el motivo de la carrera y conserva el formulario', async () => {
  jest
    .mocked(apiPost)
    .mockRejectedValueOnce(
      new ApiError('conflicto', 409, { message: 'El vigilador acaba de iniciar el turno' }),
    );
  renderWithQueryClient(
    <ReassignDialog
      shiftId="s1"
      endsAt={row.endsAt}
      minutesToSignal={null}
      covering={false}
      open
      onOpenChange={jest.fn()}
    />,
  );
  await screen.findByRole('option', { name: 'Juan Pérez' });
  await userEvent.selectOptions(await screen.findByLabelText('Vigilador'), 'u2');
  await userEvent.click(screen.getByRole('button', { name: 'Reasignar' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'El vigilador acaba de iniciar el turno',
  );
  expect(screen.getByRole('dialog')).toBeInTheDocument();
});

it('muestra la advertencia del servidor después de confirmar y evita otro envío', async () => {
  jest
    .mocked(apiPost)
    .mockResolvedValueOnce({ shiftId: 's1', assignmentId: 'a2', warning: 'replacement_late' });
  renderWithQueryClient(
    <ReassignDialog
      shiftId="s1"
      endsAt={row.endsAt}
      minutesToSignal={null}
      covering={false}
      open
      onOpenChange={jest.fn()}
    />,
  );
  await screen.findByRole('option', { name: 'Juan Pérez' });
  await userEvent.selectOptions(await screen.findByLabelText('Vigilador'), 'u2');
  await userEvent.click(screen.getByRole('button', { name: 'Reasignar' }));
  expect(await screen.findByText(/Turno reasignado/)).toHaveTextContent('podría no llegar');
  expect(screen.queryByText(/Podés confirmar igual/)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Cerrar' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Reasignar' })).toBeDisabled();
});

it('avisa antes de confirmar que el reemplazo entra a mitad de una vuelta', async () => {
  const fallback = jest.mocked(apiGet).getMockImplementation();
  if (!fallback) throw new Error('Falta el mock de consultas');
  jest.mocked(apiGet).mockImplementation((path, schema) =>
    path === '/turnos/s1'
      ? Promise.resolve(
          shiftRow([
            {
              roundId: 'r1',
              round: {
                name: 'Perímetro',
                // Todo el día, cada hora: cualquier hora con minutos parte una vuelta.
                currentVersion: {
                  windowStartLocal: '00:00',
                  windowEndLocal: '00:00',
                  frequencyMinutes: 60,
                },
              },
            },
          ]) as never,
        )
      : fallback(path, schema),
  );
  renderWithQueryClient(
    <ReassignDialog
      shiftId="s1"
      endsAt={row.endsAt}
      minutesToSignal={null}
      covering={false}
      open
      onOpenChange={jest.fn()}
    />,
  );
  await screen.findByRole('option', { name: 'Juan Pérez' });
  fireEvent.change(screen.getByLabelText('Inicio del reemplazo (opcional: ahora)'), {
    target: { value: '2030-01-01T12:20' },
  });
  const notice = await screen.findByText(/entra a mitad de la vuelta/);
  expect(notice).toHaveTextContent(/vuelta \d\d:00–\d\d:00 de Perímetro: va a tener 40 minutos/);
  expect(notice).toHaveTextContent('podés validar la vuelta desde la revisión');
  expect(notice).toHaveTextContent('Podés confirmar igual');
});

it('después de confirmar muestra solo los avisos que devolvió la API', async () => {
  const fallback = jest.mocked(apiGet).getMockImplementation();
  if (!fallback) throw new Error('Falta el mock de consultas');
  jest.mocked(apiGet).mockImplementation((path, schema) =>
    path === '/turnos/s1'
      ? Promise.resolve(
          shiftRow([
            {
              roundId: 'r1',
              round: {
                name: 'Perímetro',
                currentVersion: {
                  windowStartLocal: '00:00',
                  windowEndLocal: '00:00',
                  frequencyMinutes: 60,
                },
              },
            },
          ]) as never,
        )
      : fallback(path, schema),
  );
  // La API ya no ve la vuelta partida (por ejemplo, porque pasó el minuto): solo el aviso de demora.
  jest.mocked(apiPost).mockResolvedValueOnce({
    shiftId: 's1',
    assignmentId: 'a2',
    warning: 'replacement_late',
  });
  renderWithQueryClient(
    <ReassignDialog
      shiftId="s1"
      endsAt={row.endsAt}
      minutesToSignal={null}
      covering={false}
      open
      onOpenChange={jest.fn()}
    />,
  );
  const start = screen.getByLabelText('Inicio del reemplazo (opcional: ahora)');
  fireEvent.change(start, { target: { value: '2030-01-01T12:20' } });
  await screen.findByText(/entra a mitad de la vuelta/);
  await userEvent.selectOptions(await screen.findByLabelText('Vigilador'), 'u2');
  await userEvent.click(screen.getByRole('button', { name: 'Reasignar' }));
  expect(await screen.findByText(/Turno reasignado/)).toHaveTextContent(
    'El reemplazo podría no llegar',
  );
  expect(screen.queryByText(/entra a mitad de la vuelta/)).not.toBeInTheDocument();
  expect(start).toBeDisabled();
});

it('muestra el aviso de vuelta empezada que devuelve la API al reasignar', async () => {
  jest.mocked(apiPost).mockResolvedValueOnce({
    shiftId: 's1',
    assignmentId: 'a2',
    midWindow: { roundName: 'Perímetro', label: '10:00–11:00', minutesLeft: 40 },
  });
  renderWithQueryClient(
    <ReassignDialog
      shiftId="s1"
      endsAt={row.endsAt}
      minutesToSignal={null}
      covering={false}
      open
      onOpenChange={jest.fn()}
    />,
  );
  await screen.findByRole('option', { name: 'Juan Pérez' });
  await userEvent.selectOptions(await screen.findByLabelText('Vigilador'), 'u2');
  await userEvent.click(screen.getByRole('button', { name: 'Reasignar' }));
  expect(await screen.findByText(/Turno reasignado/)).toHaveTextContent(
    'El reemplazo entra a mitad de la vuelta 10:00–11:00 de Perímetro: va a tener 40 minutos.',
  );
  expect(screen.getByRole('button', { name: 'Reasignar' })).toBeDisabled();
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
  current = {
    ...detail,
    windows: [{ ...firstWindow, status: 'complete', recordedCount: 2 }],
    points: detail.points.map((point) => ({ ...point, registered: true })),
  };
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

it('soporta 100 turnos simultáneos', async () => {
  const hundredRows = Array.from({ length: 100 }, (_, index) => ({
    ...row,
    id: `s-${index}`,
    site: { id: `p-${index % 5}`, name: `Predio ${index % 5}` },
  }));
  jest.mocked(apiGet).mockResolvedValue(hundredRows);
  renderWithQueryClient(
    <MemoryRouter>
      <SupervisionPage />
    </MemoryRouter>,
  );
  expect(await screen.findAllByRole('link', { name: /^Predio / })).toHaveLength(100);
});

it('junta las tardías en los problemas y resume las ventanas en casilleros', async () => {
  jest.mocked(apiGet).mockResolvedValue([
    { ...liveRow, windows: { complete: 2, late: 1, pending: 1 } },
    {
      ...liveRow,
      syncStatus: null,
      id: 's2',
      site: { id: 'p2', name: 'Torre Alvear' },
      windows: { complete: 4 },
    },
  ] as never);
  renderWithQueryClient(
    <MemoryRouter>
      <SupervisionPage />
    </MemoryRouter>,
  );
  expect(await screen.findByRole('link', { name: 'Torre Alvear' })).toBeInTheDocument();
  expect(screen.getByRole('img', { name: /4 de 4 ventanas a tiempo/ })).toBeInTheDocument();
  await userEvent.selectOptions(screen.getByLabelText('Qué turnos ver'), 'problems');
  expect(screen.queryByRole('link', { name: 'Torre Alvear' })).not.toBeInTheDocument();
  expect(screen.getByText('Tardía', { selector: '[data-slot="badge"]' })).toBeInTheDocument();
});

it('una tardía que además perdió contacto muestra el sin contacto completo', async () => {
  jest.mocked(apiGet).mockResolvedValue([{ ...liveRow, windows: { late: 1 } }] as never);
  renderWithQueryClient(
    <MemoryRouter>
      <SupervisionPage />
    </MemoryRouter>,
  );
  expect(
    await screen.findByText(`Sin contacto desde ${time(row.syncStatus.since)} (quedan 2 eventos)`),
  ).toBeInTheDocument();
  expect(screen.getByText('Tardía', { selector: '[data-slot="badge"]' })).toBeInTheDocument();
});

it('un turno en curso sin sincronizar figura como problema con su sello', async () => {
  jest
    .mocked(apiGet)
    .mockResolvedValue([{ ...liveRow, syncStatus: { status: 'sin_sincronizar' } }] as never);
  renderWithQueryClient(
    <MemoryRouter>
      <SupervisionPage />
    </MemoryRouter>,
  );
  expect(
    await screen.findByText('Sin sincronizar', { selector: '[data-slot="badge"]' }),
  ).toBeInTheDocument();
  await userEvent.selectOptions(screen.getByLabelText('Qué turnos ver'), 'problems');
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
  await userEvent.selectOptions(screen.getByLabelText('Predio'), 'p2');
  expect(screen.queryByRole('link', { name: 'Depósito Ruta 9' })).not.toBeInTheDocument();
  current = [liveRow];
  act(() => {
    mockListeners.get('turno.actualizado')?.({ shiftId: 's1', siteId: 'p1' });
  });
  expect(await screen.findByRole('link', { name: 'Depósito Ruta 9' })).toBeInTheDocument();
  expect(screen.getByLabelText('Predio')).toHaveValue('');
});

it('si no carga el turno, la sección sigue nombrada y ofrece reintentar', async () => {
  jest
    .mocked(apiGet)
    .mockImplementation((path) =>
      path.endsWith('/detalle')
        ? Promise.reject(new ApiError('caído', 500))
        : Promise.resolve([] as never),
    );
  renderWithQueryClient(
    <MemoryRouter>
      <ShiftDetailPage />
    </MemoryRouter>,
  );
  expect(await screen.findByRole('region', { name: 'Detalle del turno' })).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('No pudimos cargar el turno.');
  expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument();
});

it('arma la foja: camino, tabla de puntos con hora registrada y faltante tras el cierre', async () => {
  jest
    .mocked(apiGet)
    .mockImplementation((path) => Promise.resolve((path === '/predios' ? [] : detail) as never));
  renderWithQueryClient(
    <MemoryRouter>
      <ShiftDetailPage />
    </MemoryRouter>,
  );
  expect(await screen.findByRole('heading', { name: 'Depósito Ruta 9' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Punto 1, Portón: Registrado' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Punto 2, Patio: Sin registro' })).toBeInTheDocument();
  const table = screen.getByRole('table');
  expect(within(table).getByText(time(row.startsAt))).toBeInTheDocument();
  await userEvent.click(within(table).getByRole('button', { name: 'Patio' }));
  expect(screen.getByRole('button', { name: 'Punto 2, Patio: Sin registro' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});
