import { act, render, screen, userEvent } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { getSyncSnapshot, type SyncStateSnapshot } from '@/lib/cola';
import { GuardHeader } from './guard-header';
import { GuardMenu } from './guard-menu';

const mockBack = jest.fn();
const mockReplace = jest.fn();
const mockPush = jest.fn();
let mockPathname = '/turnos';
let mockCanGoBack = true;
jest.mock('expo-router', () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({
    back: mockBack,
    replace: mockReplace,
    push: mockPush,
    canGoBack: () => mockCanGoBack,
  }),
}));
jest.mock('@/lib/cola', () => ({
  getSyncSnapshot: jest.fn(async () => ({ pendingCount: 0, notice: null })),
  subscribeSyncState: jest.fn(() => () => undefined),
}));
jest.mock('./guard-menu', () => ({ GuardMenu: jest.fn(() => null) }));
jest.mock('@/lib/db/database', () => ({ subscribePanicChanges: jest.fn(() => () => undefined) }));

const renderHeader = (shiftId: string | null = null) =>
  render(
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 360, height: 640 },
        insets: { top: 0, left: 0, right: 0, bottom: 0 },
      }}
    >
      <GuardHeader shiftId={shiftId} />
    </SafeAreaProvider>,
  );

beforeEach(() => {
  jest.clearAllMocks();
  mockCanGoBack = true;
  mockPathname = '/turnos';
});

it('en los destinos de la barra abre el menú', async () => {
  for (const path of ['/', '/turnos', '/predios', '/turno/run']) {
    mockPathname = path;
    const view = await renderHeader('run');
    expect(screen.getByRole('button', { name: 'Abrir menú' })).toBeOnTheScreen();
    await view.unmount();
  }
});

it('en una pantalla interna vuelve atrás, o a Hoy si no hay historial', async () => {
  mockPathname = '/turno/otro';
  await renderHeader();
  const user = userEvent.setup();
  await user.press(screen.getByRole('button', { name: 'Volver' }));
  expect(mockBack).toHaveBeenCalled();
  mockCanGoBack = false;
  await user.press(screen.getByRole('button', { name: 'Volver' }));
  expect(mockReplace).toHaveBeenCalledWith('/');
});

it('sin historial y con turno en curso, Volver lleva a la Ronda', async () => {
  mockPathname = '/predios/x';
  mockCanGoBack = false;
  await renderHeader('run');
  await userEvent.setup().press(screen.getByRole('button', { name: 'Volver' }));
  expect(mockReplace).toHaveBeenCalledWith('/turno/run');
});

it('sin aviso ni pendientes no muestra ningún sello', async () => {
  await renderHeader();
  expect(screen.queryByText('Aviso del turno')).toBeNull();
  expect(screen.queryByText(/por enviar/)).toBeNull();
});

it('con un aviso del turno muestra el sello rojo aunque no queden pendientes', async () => {
  jest
    .mocked(getSyncSnapshot)
    .mockResolvedValueOnce({ pendingCount: 0, notice: 'El turno fue cancelado.' } as never);
  await renderHeader();
  expect(await screen.findByText('Aviso del turno')).toBeOnTheScreen();
  expect(
    screen.getByRole('button', { name: 'Hay un aviso sobre tu turno. Ver envíos' }),
  ).toBeOnTheScreen();
});

it('con registros pendientes muestra cuántos faltan y lleva a los envíos', async () => {
  jest.mocked(getSyncSnapshot).mockResolvedValueOnce({ pendingCount: 3, notice: null } as never);
  await renderHeader();
  const badge = await screen.findByRole('button', {
    name: '3 registros por enviar. Ver envíos',
  });
  expect(screen.getByText('3 por enviar')).toBeOnTheScreen();
  await userEvent.setup().press(badge);
  expect(mockPush).toHaveBeenCalledWith('/envio');
});

it('desde la pantalla de envíos el sello no vuelve a abrirla', async () => {
  mockPathname = '/envio';
  jest.mocked(getSyncSnapshot).mockResolvedValueOnce({ pendingCount: 1, notice: null } as never);
  await renderHeader();
  await userEvent.setup().press(await screen.findByRole('button', { name: /Ver envíos/ }));
  expect(mockPush).not.toHaveBeenCalled();
});

it('el menú se abre desde el inicio y se cierra con su propio botón de cierre', async () => {
  await renderHeader();
  await userEvent.setup().press(screen.getByRole('button', { name: 'Abrir menú' }));
  expect(jest.mocked(GuardMenu).mock.lastCall?.[0]).toMatchObject({ open: true, pendingCount: 0 });
  await act(async () => {
    jest.mocked(GuardMenu).mock.lastCall?.[0].onClose();
  });
  expect(jest.mocked(GuardMenu).mock.lastCall?.[0]).toMatchObject({ open: false });
});

it('si el estado de sincronización llega después de desmontar, no lanza error ni escribe en consola', async () => {
  let finish: (value: SyncStateSnapshot) => void = () => undefined;
  jest
    .mocked(getSyncSnapshot)
    .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
  const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    const view = await renderHeader();
    await view.unmount();
    finish({
      isSyncing: false,
      isOffline: false,
      serverUnreachable: false,
      pendingCount: 5,
      lastSyncAt: null,
      notice: null,
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(consoleError).not.toHaveBeenCalled();
  } finally {
    consoleError.mockRestore();
  }
});
