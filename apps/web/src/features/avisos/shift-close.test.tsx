import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { apiGet, apiPost } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import { useAccountSuspension } from '@/features/cuenta/suspendida/use-account-suspension';
import { ShiftDetailPage } from '@/features/supervision/shift-detail-page';

jest.mock('@/lib/api-client', () => ({
  apiGet: jest.fn(),
  apiPost: jest.fn(),
  ApiError: class extends Error {},
}));
jest.mock('@/features/cuenta/suspendida/use-account-suspension', () => ({
  useAccountSuspension: jest.fn(() => false),
}));
jest.mock('react-router', () => ({
  ...jest.requireActual<Record<string, unknown>>('@/test/react-router'),
  useParams: () => ({ id: 's1' }),
}));
const detail = {
  id: 's1',
  site: {
    id: 'p1',
    name: 'Campo Los Álamos',
    connectivityType: 'without_signal',
    minutesToSignal: 200,
  },
  status: 'auto_closed',
  scheduled: { startsAt: '2030-01-01T13:00:00Z', endsAt: '2030-01-01T15:00:00Z' },
  actual: {
    startedAt: '2030-01-01T13:00:00Z',
    closedAt: null,
    closedEarly: false,
    closeReason: null,
    closedBy: null,
  },
  phoneWithoutNfc: false,
  assignments: [],
  rounds: [],
  windows: [],
  points: [],
  route: [],
  records: [],
  rejectedAttempts: [],
  canCover: false,
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(apiGet).mockReset();
  jest.mocked(apiPost).mockReset();
  // Los mocks con factory conservan su default: se reinstala el de la cuenta activa.
  jest.mocked(useAccountSuspension).mockReturnValue(false);
});

it.each([
  ['shift_unsynced', 'open', 's1', true],
  ['shift_unsynced', 'resolved', 's1', false],
  ['round_missed', 'open', 's1', false],
  ['shift_unsynced', 'open', 's2', false],
])(
  'muestra cierre solo con aviso sin sincronizar abierto del turno (%s, %s, %s)',
  async (kind, status, shiftId, visible) => {
    const user = userEvent.setup();
    let notices = [{ id: 'n1', kind, status, shiftId }];
    jest
      .mocked(apiGet)
      .mockImplementation((path) =>
        Promise.resolve(
          (path.startsWith('/avisos')
            ? { items: notices, openCount: 1, unseenOpenCount: 1 }
            : path === '/predios'
              ? []
              : detail) as never,
        ),
      );
    jest.mocked(apiPost).mockImplementation(() => {
      notices = [];
      return Promise.resolve({
        shiftId: 's1',
        closedWithoutDataAt: '2030-01-01T18:20:00Z',
        closedWithoutDataById: 'u1',
        reason: 'Celular roto',
      });
    });
    renderWithQueryClient(
      <MemoryRouter>
        <ShiftDetailPage />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'Campo Los Álamos' });
    if (!visible) {
      expect(screen.queryByRole('button', { name: 'Cerrar sin datos' })).not.toBeInTheDocument();
      return;
    }
    await user.click(await screen.findByRole('button', { name: 'Cerrar sin datos' }));
    const dialog = screen.getByRole('dialog');
    await user.type(screen.getByLabelText('Motivo del cierre'), 'Celular roto');
    await user.click(screen.getByLabelText('Confirmo el cierre sin datos de este turno'));
    await user.click(within(dialog).getByRole('button', { name: 'Cerrar sin datos' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: 'Cerrar sin datos' })).not.toBeInTheDocument();
    expect(apiPost).toHaveBeenCalledWith(
      '/turnos/s1/cerrar-sin-datos',
      { reason: 'Celular roto' },
      expect.anything(),
      expect.anything(),
    );
  },
);

it('cierra un turno en curso desde el panel, con motivo', async () => {
  const user = userEvent.setup();
  let status = 'in_progress';
  jest
    .mocked(apiGet)
    .mockImplementation((path) =>
      Promise.resolve(
        (path.startsWith('/avisos')
          ? { items: [], openCount: 0, unseenOpenCount: 0 }
          : path === '/predios'
            ? []
            : { ...detail, status }) as never,
      ),
    );
  jest.mocked(apiPost).mockImplementation(() => {
    status = 'closed';
    return Promise.resolve({ shiftId: 's1' });
  });
  renderWithQueryClient(
    <MemoryRouter>
      <ShiftDetailPage />
    </MemoryRouter>,
  );
  await user.click(await screen.findByRole('button', { name: 'Cerrar turno' }));
  const dialog = screen.getByRole('dialog');
  await user.type(screen.getByLabelText('Motivo del cierre'), 'Perdió el celular');
  await user.click(screen.getByLabelText('Confirmo el cierre de este turno'));
  await user.click(within(dialog).getByRole('button', { name: 'Cerrar turno' }));
  await waitFor(() => {
    expect(screen.queryByRole('button', { name: 'Cerrar turno' })).not.toBeInTheDocument();
  });
  expect(apiPost).toHaveBeenCalledWith(
    '/turnos/s1/cerrar-administrativo',
    { reason: 'Perdió el celular' },
    expect.anything(),
    expect.anything(),
  );
});

it('con la cuenta suspendida no ofrece cerrar ni cubrir; a término muestra el motivo', async () => {
  jest.mocked(useAccountSuspension).mockReturnValue(true);
  const actual = {
    ...detail.actual,
    closedAt: '2030-01-01T15:10:00Z',
    closeReason: 'Perdió el celular',
    closedBy: 'admin',
  };
  jest
    .mocked(apiGet)
    .mockImplementation((path) =>
      Promise.resolve(
        (path.startsWith('/avisos')
          ? { items: [], openCount: 0, unseenOpenCount: 0 }
          : path === '/predios'
            ? []
            : { ...detail, status: 'in_progress', canCover: true, actual }) as never,
      ),
    );
  renderWithQueryClient(
    <MemoryRouter>
      <ShiftDetailPage />
    </MemoryRouter>,
  );
  expect(
    await screen.findByText('Cierre a término · Motivo: Perdió el celular · Cerró: desde el panel'),
  ).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Cerrar turno' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Reasignar' })).not.toBeInTheDocument();
});
