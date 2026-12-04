import type * as ReactModule from 'react';
import { act, render, waitFor } from '@testing-library/react-native';
import { AppState } from 'react-native';
import GuardLayout from '@/app/(guard)/_layout';
import { useAuth } from '@/features/auth/auth-context';
import { useLegalGate } from '@/features/legal/legal-screens';
import { checkFieldPermissions } from '@/features/permisos/permissions';
import { initSyncService } from '@/lib/cola';
import { createDefaultFieldRepository } from '@/lib/db/database';
import { getRunningPanicShift } from '@/features/panico/running-shift';
import {
  reconcilePanicNotification,
  recordLockedPanicFailure,
  subscribeLockedPanicResponses,
} from '@/features/panico/bloqueado/notification';

let mockPathname = '/';
jest.mock('expo-router', () => {
  const { createElement } = jest.requireActual<typeof ReactModule>('react');
  return {
    Redirect: ({ href }: { href: string }) => createElement('redirect', { href }),
    Stack: () => null,
    usePathname: () => mockPathname,
  };
});
jest.mock('@/ui', () => {
  const { createElement } = jest.requireActual<typeof ReactModule>('react');
  return {
    useStackOptions: () => ({}),
    ScreenEdges: ({ children }: { children: unknown }) =>
      createElement('screen-edges', null, children as never),
  };
});
jest.mock('@/features/auth/auth-context', () => ({ useAuth: jest.fn() }));
jest.mock('@/features/legal/legal-screens', () => ({
  ACCEPT_LEGAL_PATH: '/aceptar-terminos',
  useLegalGate: jest.fn(() => 'allow'),
}));
jest.mock('@/features/permisos/permissions', () => ({ checkFieldPermissions: jest.fn() }));
jest.mock('@/lib/cola', () => ({ initSyncService: jest.fn(() => () => undefined) }));
jest.mock('@/lib/db/database', () => ({
  createDefaultFieldRepository: jest.fn(),
  subscribePanicChanges: jest.fn(() => () => undefined),
}));
jest.mock('@/features/panico/running-shift', () => ({ getRunningPanicShift: jest.fn() }));
jest.mock('@/features/panico/bloqueado/notification', () => ({
  reconcilePanicNotification: jest.fn(async () => undefined),
  recordLockedPanicFailure: jest.fn(),
  subscribeLockedPanicResponses: jest.fn(() => () => undefined),
}));
jest.mock('@/features/panico/panic-overlay', () => {
  const { createElement } = jest.requireActual<typeof ReactModule>('react');
  return {
    PANIC_OVERLAY_SPACE: 80,
    PanicOverlay: ({ bottomOffset }: { bottomOffset: number }) =>
      createElement('panic-overlay', { bottomOffset }),
  };
});
jest.mock('@/features/navegacion/guard-bar', () => {
  const { createElement } = jest.requireActual<typeof ReactModule>('react');
  return {
    GUARD_BAR_HEIGHT: 64,
    GuardBar: ({ shiftId }: { shiftId: string | null }) => createElement('guard-bar', { shiftId }),
  };
});
jest.mock('@/features/navegacion/guard-header', () => {
  const { createElement } = jest.requireActual<typeof ReactModule>('react');
  return {
    GuardHeader: ({ shiftId }: { shiftId: string | null }) =>
      createElement('guard-header', { shiftId }),
  };
});

const guard = { role: 'guard', id: 'u1' } as never;
const shiftRecord = { shift: { id: 'shift-1' } } as never;

function redirects(view: Awaited<ReturnType<typeof render>>) {
  return view.container.queryAll((node) => node.type === 'redirect').map((node) => node.props.href);
}

function elementsOf(view: Awaited<ReturnType<typeof render>>, type: string) {
  return view.container.queryAll((node) => node.type === type);
}

describe('GuardLayout', () => {
  let repository: { getShiftData: jest.Mock };
  const originalAddEventListener = jest.mocked(AppState.addEventListener).getMockImplementation();

  beforeEach(() => {
    jest.clearAllMocks();
    mockPathname = '/';
    jest.mocked(useAuth).mockReturnValue({ user: guard, loading: false } as never);
    jest.mocked(useLegalGate).mockReturnValue('allow');
    jest.mocked(checkFieldPermissions).mockResolvedValue('ok');
    repository = { getShiftData: jest.fn(async () => ({ shift: { id: 'shift-1' } })) };
    jest.mocked(createDefaultFieldRepository).mockResolvedValue(repository as never);
    jest.mocked(getRunningPanicShift).mockResolvedValue(null);
    jest.mocked(AppState.addEventListener).mockReturnValue({ remove: jest.fn() } as never);
  });

  afterEach(() => {
    jest.mocked(AppState.addEventListener).mockImplementation(originalAddEventListener);
  });

  it('no muestra nada mientras carga la sesión', async () => {
    jest.mocked(useAuth).mockReturnValue({ user: null, loading: true } as never);
    const view = await render(<GuardLayout />);
    expect(view.toJSON()).toBeNull();
    expect(redirects(view)).toEqual([]);
  });

  it('manda al inicio de sesión si no hay usuario', async () => {
    jest.mocked(useAuth).mockReturnValue({ user: null, loading: false } as never);
    const view = await render(<GuardLayout />);
    expect(redirects(view)).toEqual(['/(auth)/login']);
    expect(subscribeLockedPanicResponses).not.toHaveBeenCalled();
  });

  it('manda a la configuración si el usuario no es vigilador', async () => {
    jest
      .mocked(useAuth)
      .mockReturnValue({ user: { role: 'admin', id: 'u2' }, loading: false } as never);
    const view = await render(<GuardLayout />);
    expect(redirects(view)).toEqual(['/(configuration)']);
    expect(subscribeLockedPanicResponses).not.toHaveBeenCalled();
  });

  it('espera la verificación legal y después lleva a aceptar los términos si falta', async () => {
    jest.mocked(useLegalGate).mockReturnValue('checking');
    const checking = await render(<GuardLayout />);
    await act(async () => undefined);
    expect(checking.toJSON()).toBeNull();

    jest.mocked(useLegalGate).mockReturnValue('require');
    const requiring = await render(<GuardLayout />);
    expect(redirects(requiring)).toEqual(['/aceptar-terminos']);
  });

  it('manda a permisos si el celular no tiene la ubicación habilitada', async () => {
    jest.mocked(checkFieldPermissions).mockResolvedValue('location_denied');
    const view = await render(<GuardLayout />);
    await screenRedirectsTo(view, '/permisos');
  });

  it('si no se pueden leer los permisos, lo trata como ubicación denegada', async () => {
    jest.mocked(checkFieldPermissions).mockRejectedValue(new Error('sin módulo'));
    const view = await render(<GuardLayout />);
    await screenRedirectsTo(view, '/permisos');
  });

  it('con un turno guardado, lleva a Hoy al turno en curso desde la pantalla de inicio', async () => {
    const view = await render(<GuardLayout />);
    await screenRedirectsTo(view, '/turno/shift-1');
  });

  it('no redirige si ya está en el turno guardado o en otra pantalla', async () => {
    mockPathname = '/turno/shift-1';
    const own = await render(<GuardLayout />);
    await act(async () => undefined);
    expect(redirects(own)).toEqual([]);

    mockPathname = '/recorridos';
    const other = await render(<GuardLayout />);
    await act(async () => undefined);
    expect(redirects(other)).toEqual([]);
  });

  it('sin turno guardado no redirige desde la pantalla de inicio', async () => {
    repository.getShiftData.mockResolvedValueOnce(null);
    const view = await render(<GuardLayout />);
    await act(async () => undefined);
    expect(redirects(view)).toEqual([]);
    expect(elementsOf(view, 'guard-header')[0]?.props.shiftId).toBeNull();
  });

  it('si no se puede leer el turno guardado, sigue sin turno', async () => {
    repository.getShiftData.mockRejectedValueOnce(new Error('base bloqueada'));
    const view = await render(<GuardLayout />);
    await act(async () => undefined);
    expect(redirects(view)).toEqual([]);
    expect(elementsOf(view, 'guard-bar')[0]?.props.shiftId).toBeNull();
  });

  it('en la pantalla de escaneo oculta la cabecera y no reserva lugar para el pánico', async () => {
    mockPathname = '/escaneo';
    jest.mocked(getRunningPanicShift).mockResolvedValue(shiftRecord);
    const view = await render(<GuardLayout />);
    await act(async () => undefined);
    expect(elementsOf(view, 'guard-header')).toHaveLength(0);
    expect(elementsOf(view, 'panic-overlay')[0]?.props.bottomOffset).toBe(0);
    expect(redirects(view)).toEqual([]);
  });

  it('con pánico en curso fuera del escaneo, muestra la alerta sobre la barra', async () => {
    jest.mocked(getRunningPanicShift).mockResolvedValue(shiftRecord);
    mockPathname = '/recorridos';
    const view = await render(<GuardLayout />);
    await act(async () => undefined);
    expect(elementsOf(view, 'panic-overlay')[0]?.props.bottomOffset).toBe(64);
  });

  it('revisa el turno otra vez al volver la app al primer plano', async () => {
    let onState: (state: string) => void = () => undefined;
    jest.mocked(AppState.addEventListener).mockImplementation(((
      _event: string,
      listener: (state: string) => void,
    ) => {
      onState = listener;
      return { remove: jest.fn() };
    }) as never);
    await render(<GuardLayout />);
    await act(async () => undefined);
    const before = jest.mocked(createDefaultFieldRepository).mock.calls.length;

    onState('background');
    await act(async () => undefined);
    expect(jest.mocked(createDefaultFieldRepository).mock.calls.length).toBe(before);

    onState('active');
    await act(async () => undefined);
    expect(jest.mocked(createDefaultFieldRepository).mock.calls.length).toBeGreaterThan(before);
  });

  it('si la revisión del turno falla, muestra el encabezado, registra el pánico bloqueado fallido y no reconcilia', async () => {
    mockPathname = '/recorridos';
    jest.mocked(getRunningPanicShift).mockRejectedValueOnce(new Error('sin base'));
    const view = await render(<GuardLayout />);
    await act(async () => undefined);
    expect(elementsOf(view, 'guard-header')).toHaveLength(1);
    expect(recordLockedPanicFailure).toHaveBeenCalledTimes(1);
    expect(reconcilePanicNotification).not.toHaveBeenCalled();
  });

  it('pide reconciliar el aviso de pánico cuando la revisión del turno termina', async () => {
    const view = await render(<GuardLayout />);
    await act(async () => undefined);
    expect(reconcilePanicNotification).toHaveBeenCalled();
    expect(initSyncService).toHaveBeenCalled();
    expect(view.toJSON()).not.toBeNull();
  });
});

/** Espera a que aparezca una redirección al destino dado; falla si no aparece. */
async function screenRedirectsTo(view: Awaited<ReturnType<typeof render>>, href: string) {
  await waitFor(() => expect(redirects(view)).toContain(href));
}
