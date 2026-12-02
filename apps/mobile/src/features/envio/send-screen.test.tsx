import { render, userEvent } from '@testing-library/react-native';
import { createDefaultFieldRepository } from '@/lib/db/database';
import { dismissSyncNotice, getSyncSnapshot, processSyncQueue } from '@/lib/cola';
import { SendScreen } from './send-screen';

jest.mock('@/lib/db/database', () => ({ createDefaultFieldRepository: jest.fn() }));
jest.mock('@/lib/cola', () => ({
  dismissSyncNotice: jest.fn(async () => undefined),
  getSyncSnapshot: jest.fn(),
  processSyncQueue: jest.fn(),
  subscribeSyncState: jest.fn(() => () => undefined),
}));

const event = {
  id: '0199c2c6-958d-7a4a-9f4f-f2ca1b852040',
  type: 'checkpoint_record',
  payload: {},
  occurredAtDevice: '2026-10-13T21:03:00.000Z',
  createdAt: '2026-10-13T21:03:01.000Z',
};
const snapshot = {
  isSyncing: false,
  isOffline: false,
  serverUnreachable: false,
  pendingCount: 1,
  lastSyncAt: null,
  notice: null,
};

function givenQueue(events: unknown[]) {
  jest
    .mocked(createDefaultFieldRepository)
    .mockResolvedValue({ listPendingEvents: async () => events } as never);
  jest.mocked(getSyncSnapshot).mockResolvedValue(snapshot);
}

it('lista los registros pendientes como sellos "en el celular"', async () => {
  givenQueue([event]);
  const screen = await render(<SendScreen />);
  expect(await screen.findByText('Escaneo de punto')).toBeTruthy();
  expect(screen.getByText('En el celular')).toBeTruthy();
});

it('sin pendientes dice que todo está enviado y no deja enviar', async () => {
  givenQueue([]);
  const screen = await render(<SendScreen />);
  expect(await screen.findByText('Todo enviado')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Enviar ahora' })).toBeDisabled();
});

it('"Enviar ahora" sin señal avisa que se reintenta solo', async () => {
  givenQueue([event]);
  jest.mocked(getSyncSnapshot).mockResolvedValue({ ...snapshot, isOffline: true });
  jest
    .mocked(processSyncQueue)
    .mockResolvedValue({ processed: 0, batchesSent: 0, success: false, rejected: 0 });
  const screen = await render(<SendScreen />);
  await screen.findByText('Escaneo de punto');
  await userEvent.setup().press(screen.getByRole('button', { name: 'Enviar ahora' }));
  expect(await screen.findByText(/no se pudo enviar/)).toBeTruthy();
});

it.each([
  [true, 'Ya hay un envío en curso.'],
  [false, 'No se pudo enviar. Se reintenta solo.'],
])('distinguishes busy or HTTP failure from no signal: %s', async (isSyncing, message) => {
  givenQueue([event]);
  jest.mocked(getSyncSnapshot).mockResolvedValue({ ...snapshot, isSyncing });
  jest
    .mocked(processSyncQueue)
    .mockResolvedValue({ processed: 0, batchesSent: 0, success: false, rejected: 0 });
  const screen = await render(<SendScreen />);
  await screen.findByText('Escaneo de punto');
  await userEvent.setup().press(screen.getByRole('button', { name: 'Enviar ahora' }));
  expect(await screen.findByText(message)).toBeOnTheScreen();
  expect(screen.queryByText(/Sin señal:/)).toBeNull();
});

it('con señal y sin servidor no dice "sin señal"', async () => {
  givenQueue([event]);
  jest.mocked(getSyncSnapshot).mockResolvedValue({ ...snapshot, serverUnreachable: true });
  const screen = await render(<SendScreen />);
  expect(await screen.findByText(/Hay señal, pero no se pudo conectar/)).toBeTruthy();
  expect(screen.queryByText(/Sin señal:/)).toBeNull();
});

it('muestra el aviso del turno rechazado y deja descartarlo', async () => {
  givenQueue([]);
  jest
    .mocked(getSyncSnapshot)
    .mockResolvedValue({ ...snapshot, notice: 'El turno fue cancelado.' });
  const screen = await render(<SendScreen />);
  expect(await screen.findByText('El turno fue cancelado.')).toBeTruthy();
  await userEvent.setup().press(screen.getByRole('button', { name: 'Entendido' }));
  expect(dismissSyncNotice).toHaveBeenCalled();
});

it('si el servidor rechaza lo enviado no dice "enviados", ni siquiera al descartar el aviso', async () => {
  givenQueue([event]);
  jest.mocked(processSyncQueue).mockResolvedValue({
    processed: 0,
    batchesSent: 0,
    success: true,
    rejected: 1,
  });
  const screen = await render(<SendScreen />);
  await screen.findByText('Escaneo de punto');
  jest.mocked(getSyncSnapshot).mockResolvedValue({ ...snapshot, notice: 'Turno anulado.' });
  const user = userEvent.setup();
  await user.press(screen.getByRole('button', { name: 'Enviar ahora' }));
  expect(await screen.findByText('Turno anulado.')).toBeTruthy();
  // El aviso rojo ya lo cuenta: no se repite en amarillo.
  expect(screen.queryByText(/El servidor rechazó registros/)).toBeNull();
  expect(screen.queryByText('Registros enviados.')).toBeNull();

  await user.press(screen.getByRole('button', { name: 'Entendido' }));
  expect(screen.queryByText('Registros enviados.')).toBeNull();
});

it('un rechazo sin aviso se informa en amarillo', async () => {
  givenQueue([event]);
  jest.mocked(processSyncQueue).mockResolvedValue({
    processed: 1,
    batchesSent: 1,
    success: true,
    rejected: 1,
  });
  const screen = await render(<SendScreen />);
  await screen.findByText('Escaneo de punto');
  await userEvent.setup().press(screen.getByRole('button', { name: 'Enviar ahora' }));
  expect(await screen.findByText(/El servidor rechazó registros/)).toBeTruthy();
});

it('si entra con un aviso activo no dice "Todo enviado"', async () => {
  givenQueue([]);
  jest.mocked(getSyncSnapshot).mockResolvedValue({ ...snapshot, notice: 'Turno anulado.' });
  const screen = await render(<SendScreen />);
  expect(await screen.findByText('Nada pendiente')).toBeTruthy();
  expect(screen.queryByText('Todo enviado')).toBeNull();
});
