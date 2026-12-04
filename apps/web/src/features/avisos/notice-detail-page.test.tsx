import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { apiGet, apiPost } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import { avisosState, failFirst, installAvisosApi, notice, unsynced } from '@/test/avisos-fixtures';
import { ThemeProvider } from '@/lib/theme';
import { RoleLayout } from '@/features/auth/routes';
import { NoticeDetailPage } from './notice-detail-page';
import { NoticesPage } from './notices-page';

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

it('al entrar desde una notificación marca visto y ofrece cierre desde el aviso', async () => {
  mockDetail = true;
  renderWithQueryClient(
    <MemoryRouter initialEntries={['/avisos/n2']}>
      <ThemeProvider>
        <RoleLayout />
      </ThemeProvider>
    </MemoryRouter>,
  );
  expect(
    await screen.findByRole('heading', {
      name: 'Faltan datos: Turno sin sincronizar en Campo Los Álamos',
    }),
  ).toBeInTheDocument();
  await waitFor(() => {
    expect(apiPost).toHaveBeenCalledWith(
      '/avisos/n2/marcar-visto',
      {},
      expect.anything(),
      expect.anything(),
    );
  });
  await userEvent.click(screen.getByRole('button', { name: 'Cerrar sin datos' }));
  expect(screen.getByRole('dialog')).toBeInTheDocument();
});

it('si el aviso no carga, avisa y se puede reintentar', async () => {
  const user = userEvent.setup();
  failFirst((path) => path.startsWith('/avisos/'));
  mockDetail = true;
  renderWithQueryClient(
    <MemoryRouter initialEntries={['/avisos/n2']}>
      <ThemeProvider>
        <RoleLayout />
      </ThemeProvider>
    </MemoryRouter>,
  );
  expect(await screen.findByText(/No pudimos cargar el aviso/)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect(
    await screen.findByRole('heading', {
      name: 'Faltan datos: Turno sin sincronizar en Campo Los Álamos',
    }),
  ).toBeInTheDocument();
});
