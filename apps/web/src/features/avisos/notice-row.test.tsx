import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { apiGet, apiPost } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import { avisosState, installAvisosApi, notice, unsynced } from '@/test/avisos-fixtures';
import { NoticeDetailPage } from './notice-detail-page';
import { NoticeRow } from './notice-row';
import { NoticesPage } from './notices-page';
import { clockTime } from '@/lib/format-date';

let mockDetail = false;
jest.mock('react-router', () => ({
  ...jest.requireActual<Record<string, unknown>>('@/test/react-router'),
  useParams: () => ({ id: 'n2' }),
  Outlet: () => (mockDetail ? <NoticeDetailPage /> : <NoticesPage />),
}));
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
jest.mock('@/features/auth/auth-context', () => ({
  useAuth: () => ({
    user: { role: 'supervisor', firstName: 'Ana', lastName: 'López', company: { name: 'Norte' } },
    loading: false,
    logout: jest.fn(),
  }),
}));
jest.mock('@/features/notificaciones/notification-control', () => ({
  NotificationControl: () => null,
}));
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

beforeEach(() => {
  // Solo se reinician los mocks de la API: los jest.mock con factory conservan sus implementaciones.
  jest.mocked(apiGet).mockReset();
  jest.mocked(apiPost).mockReset();
  mockDetail = false;
  mockListeners.clear();
  avisosState.current = [notice, unsynced];
  installAvisosApi();
});

afterEach(() => {
  window.history.replaceState({}, '', '/');
});

it('con la cuenta suspendida no ofrece reasignar, pero cerrar sin datos sigue disponible', () => {
  const seen = '2030-01-02T02:00:00Z';
  const { unmount } = renderWithQueryClient(
    <MemoryRouter>
      <NoticeRow notice={{ ...notice, kind: 'shift_closed_early', seenAt: seen }} suspended />
    </MemoryRouter>,
  );
  expect(screen.queryByRole('button', { name: 'Cubrir el resto' })).not.toBeInTheDocument();
  unmount();
  renderWithQueryClient(
    <MemoryRouter>
      <NoticeRow notice={{ ...unsynced, seenAt: seen }} suspended />
    </MemoryRouter>,
  );
  expect(screen.getByRole('button', { name: 'Cerrar sin datos' })).toBeInTheDocument();
});

it('resume cada aviso según su tipo: faltantes, inicio, vigilador y cierre', async () => {
  avisosState.current = [
    { ...notice, id: 'n1', kind: 'round_missed', details: null },
    {
      ...notice,
      id: 'n2',
      kind: 'shift_not_started',
      details: { startsAt: '2030-01-01T21:30:00Z' },
    },
    { ...notice, id: 'n3', kind: 'shift_not_started', details: null },
    { ...notice, id: 'n4', kind: 'shift_without_guard', details: null },
    {
      ...notice,
      id: 'n5',
      kind: 'shift_closed_early',
      details: {
        closedAt: '2030-01-02T01:10:00Z',
        closedByName: 'Pedro Díaz',
        reason: 'Me descompuse',
      },
    },
    { ...notice, id: 'n6', kind: 'shift_closed_early', details: null },
    { ...notice, id: 'n7', kind: 'round_missed', details: { missingPoints: [] } },
  ];
  renderWithQueryClient(
    <MemoryRouter>
      <NoticesPage />
    </MemoryRouter>,
  );
  expect(await screen.findAllByText('No se registró la ronda')).toHaveLength(2);
  expect(
    screen.getByText(`Debía empezar a las ${clockTime('2030-01-01T21:30:00Z')} y no hay inicio`),
  ).toBeInTheDocument();
  expect(
    screen.getByText(`Debía empezar a las ${clockTime(notice.shift.startsAt)} y no hay inicio`),
  ).toBeInTheDocument();
  expect(screen.getByText('No tiene vigilador asignado')).toBeInTheDocument();
  expect(
    screen.getByText(
      `Cerrado a las ${clockTime('2030-01-02T01:10:00Z')} por Pedro Díaz: Me descompuse`,
    ),
  ).toBeInTheDocument();
  expect(screen.getByText('Cerrado antes de hora')).toBeInTheDocument();
});

it('un aviso resuelto sin motivo registrado lo dice al resumirse', async () => {
  const user = userEvent.setup();
  avisosState.current = [
    { ...unsynced, status: 'resolved', resolution: null, resolvedAt: '2030-01-02T03:00:00Z' },
  ];
  renderWithQueryClient(
    <MemoryRouter>
      <NoticesPage />
    </MemoryRouter>,
  );
  await user.click(await screen.findByRole('button', { name: 'Resueltos' }));
  expect(await screen.findByText('Resuelto: sin motivo registrado')).toBeInTheDocument();
});
