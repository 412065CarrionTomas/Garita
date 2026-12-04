import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { apiGet, apiPost, ApiError } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import { avisosState, installAvisosApi, notice, unsynced } from '@/test/avisos-fixtures';
import { NoticeDetailPage } from './notice-detail-page';
import { NoticesPage } from './notices-page';
import { CloseShiftDialog } from './close-without-data-dialog';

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

it('rechaza 4 caracteres y falta de confirmación, envía el motivo válido y conserva el 409', async () => {
  jest
    .mocked(apiPost)
    .mockRejectedValueOnce(
      new ApiError('conflicto', 409, { message: 'Los datos acaban de llegar' }),
    );
  const onClose = jest.fn();
  renderWithQueryClient(<CloseShiftDialog mode="sin-datos" shiftId="s1" onClose={onClose} />);
  const dialog = screen.getByRole('dialog');
  const submit = within(dialog).getByRole('button', { name: 'Cerrar sin datos' });
  const reason = screen.getByLabelText('Motivo del cierre');
  await userEvent.type(reason, 'abcd');
  await userEvent.click(submit);
  expect(screen.getByRole('alert')).toHaveTextContent('entre 5 y 500');
  expect(apiPost).not.toHaveBeenCalled();
  await userEvent.clear(reason);
  await userEvent.type(reason, 'Celular roto, se pierden los registros');
  await userEvent.click(submit);
  expect(screen.getByRole('alert')).toHaveTextContent('Confirmá');
  expect(apiPost).not.toHaveBeenCalled();
  await userEvent.click(screen.getByLabelText('Confirmo el cierre sin datos de este turno'));
  await userEvent.click(submit);
  expect(await screen.findByRole('alert')).toHaveTextContent('Los datos acaban de llegar');
  expect(apiPost).toHaveBeenCalledWith(
    '/turnos/s1/cerrar-sin-datos',
    { reason: 'Celular roto, se pierden los registros' },
    expect.anything(),
    expect.anything(),
  );
  expect(onClose).not.toHaveBeenCalled();
  expect(reason).toHaveValue('Celular roto, se pierden los registros');
  jest.mocked(apiPost).mockResolvedValueOnce({
    shiftId: 's1',
    closedWithoutDataAt: '2030-01-02T02:00:00Z',
    closedWithoutDataById: 'u1',
    reason: 'Celular roto',
  });
  await userEvent.click(submit);
  await waitFor(() => {
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

it('no envía un motivo de 501 caracteres ni espacios', async () => {
  renderWithQueryClient(<CloseShiftDialog mode="sin-datos" shiftId="s1" onClose={jest.fn()} />);
  const reason = screen.getByLabelText('Motivo del cierre');
  for (const value of [' '.repeat(5), 'a'.repeat(501)]) {
    fireEvent.change(reason, { target: { value } });
    await userEvent.click(screen.getByRole('button', { name: 'Cerrar sin datos' }));
    expect(apiPost).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('entre 5 y 500');
  }
});

/** Hace fallar solo la primera llamada a la API que cumpla `match`; el resto sigue como en beforeEach. */
it('Escape cierra el diálogo de cierre sin datos', async () => {
  const user = userEvent.setup();
  const onClose = jest.fn();
  renderWithQueryClient(<CloseShiftDialog mode="sin-datos" shiftId="s1" onClose={onClose} />);
  await user.keyboard('{Escape}');
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(apiPost).not.toHaveBeenCalled();
});

it('mientras se cierra el turno no se puede cancelar con Escape y el cierre llama a onClose una vez', async () => {
  const user = userEvent.setup();
  const onClose = jest.fn();
  const resolvers: ((value: unknown) => void)[] = [];
  jest.mocked(apiPost).mockImplementation(
    () =>
      new Promise((resolve) => {
        resolvers.push(resolve);
      }),
  );
  renderWithQueryClient(<CloseShiftDialog mode="sin-datos" shiftId="s1" onClose={onClose} />);
  await user.type(screen.getByLabelText('Motivo del cierre'), 'Celular roto, sin datos');
  await user.click(screen.getByLabelText('Confirmo el cierre sin datos de este turno'));
  await user.click(screen.getByRole('button', { name: 'Cerrar sin datos' }));
  expect(await screen.findByRole('button', { name: 'Cerrando…' })).toBeDisabled();
  await user.keyboard('{Escape}');
  expect(onClose).not.toHaveBeenCalled();
  act(() => {
    resolvers[0]?.({ shiftId: 's1' });
  });
  await waitFor(() => {
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

it('si el cierre falla sin un mensaje de la API, muestra el aviso genérico', async () => {
  const user = userEvent.setup();
  const rejecters: ((reason: unknown) => void)[] = [];
  jest
    .mocked(apiPost)
    .mockRejectedValueOnce(new Error('red'))
    .mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejecters.push(reject);
        }),
    );
  renderWithQueryClient(<CloseShiftDialog mode="sin-datos" shiftId="s1" onClose={jest.fn()} />);
  await user.type(screen.getByLabelText('Motivo del cierre'), 'Celular roto, sin datos');
  await user.click(screen.getByLabelText('Confirmo el cierre sin datos de este turno'));
  await user.click(screen.getByRole('button', { name: 'Cerrar sin datos' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'No pudimos cerrar el turno. Volvé a intentar.',
  );
  await user.click(screen.getByRole('button', { name: 'Cerrar sin datos' }));
  // Mientras el envío está en curso el botón dice "Cerrando…"; la respuesta llega recién después.
  expect(await screen.findByRole('button', { name: 'Cerrando…' })).toBeDisabled();
  act(() => {
    rejecters[0]?.(new ApiError('servidor', 500, { detail: 'sin mensaje' }));
  });
  expect(await screen.findByRole('button', { name: 'Cerrar sin datos' })).toBeEnabled();
  expect(apiPost).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('alert')).toHaveTextContent(
    'No pudimos cerrar el turno. Volvé a intentar.',
  );
});
