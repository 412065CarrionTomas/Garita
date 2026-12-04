import { act, render } from '@testing-library/react-native';
import {
  onAuthStateChanged,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
} from 'firebase/auth';
import type { User } from 'firebase/auth';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Alert } from 'react-native';
import type { AuthMeResponse } from '@garita/shared';
import { ApiError, apiGet, apiRequest } from '@/lib/api-client';
import { auth } from '@/lib/firebase';
import { registerGuardDevice, unregisterGuardDevice } from '@/features/notificaciones/guard-device';
import {
  dismissPanicNotification,
  recordLockedPanicFailure,
} from '@/features/panico/bloqueado/notification';
import {
  AuthFlowError,
  AuthProvider,
  CLIENT_MESSAGE,
  DISABLED_MESSAGE,
  firebaseErrorMessage,
  useAuth,
} from './auth-context';

jest.mock('firebase/auth', () => ({
  onAuthStateChanged: jest.fn(() => jest.fn()),
  signInWithEmailAndPassword: jest.fn(),
  signOut: jest.fn(),
  sendPasswordResetEmail: jest.fn(),
}));
jest.mock('@/lib/firebase', () => ({
  auth: { currentUser: { uid: 'firebase-1', getIdToken: jest.fn(async () => 'token') } },
}));
jest.mock('@/lib/api-client', () => ({
  apiGet: jest.fn(),
  apiRequest: jest.fn(),
  ApiError: class ApiError extends Error {
    readonly status?: number;
    constructor(message: string, status?: number) {
      super(message);
      this.status = status;
    }
  },
}));
jest.mock('@/features/notificaciones/guard-device', () => ({
  registerGuardDevice: jest.fn(),
  unregisterGuardDevice: jest.fn(),
}));
jest.mock('@/features/panico/bloqueado/notification', () => ({
  dismissPanicNotification: jest.fn(),
  recordLockedPanicFailure: jest.fn(),
}));
jest.mock('@react-native-async-storage/async-storage', () => ({
  setItem: jest.fn(),
  removeItem: jest.fn(),
  getItem: jest.fn(),
}));

const profileKey = 'garita:auth-profile:firebase-1';
const guardProfile: AuthMeResponse = {
  id: 'user-1',
  firstName: 'Ana',
  lastName: 'Pérez',
  email: 'ana@example.test',
  role: 'guard',
  status: 'active',
  company: { id: 'company-1', name: 'Garita SA' },
  allowedChannels: ['mobile'],
};
const firebaseUser = {
  uid: 'firebase-1',
  getIdToken: jest.fn(async () => 'token'),
} as unknown as User;

function expectAuthListener() {
  const listener = jest.mocked(onAuthStateChanged).mock.calls.at(-1)?.[1];
  if (typeof listener !== 'function') throw new Error('Expected auth callback');
  return listener;
}

describe('AuthProvider flujos de sesión', () => {
  let ctx: ReturnType<typeof useAuth> | undefined;
  function Consumer() {
    ctx = useAuth();
    return null;
  }
  function current() {
    if (!ctx) throw new Error('AuthProvider no renderizado');
    return ctx;
  }
  async function renderProvider() {
    return await render(
      <AuthProvider>
        <Consumer />
      </AuthProvider>,
    );
  }
  async function emitAuthState(user: User | null) {
    const listener = expectAuthListener();
    await act(async () => {
      await listener(user);
    });
  }
  async function login(profile: AuthMeResponse = guardProfile) {
    jest.mocked(apiGet).mockResolvedValueOnce(profile as never);
    await act(async () => {
      await current().login('guard@example.test', 'password');
    });
  }

  async function attemptLogin(email: string, password: string) {
    let failure: unknown;
    await act(async () => {
      try {
        await current().login(email, password);
      } catch (reason) {
        failure = reason;
      }
    });
    return failure;
  }

  beforeEach(() => {
    ctx = undefined;
    jest.resetAllMocks();
    Reflect.set(auth, 'currentUser', {
      uid: 'firebase-1',
      getIdToken: jest.fn(async () => 'token'),
    });
    jest.mocked(signInWithEmailAndPassword).mockResolvedValue({ user: firebaseUser } as never);
    jest.mocked(apiGet).mockResolvedValue(guardProfile as never);
    jest.mocked(registerGuardDevice).mockResolvedValue(undefined);
    jest.mocked(unregisterGuardDevice).mockResolvedValue(undefined);
    jest.mocked(dismissPanicNotification).mockResolvedValue(undefined);
    jest.mocked(signOut).mockResolvedValue(undefined);
    jest.mocked(AsyncStorage.getItem).mockResolvedValue(null);
    jest.mocked(AsyncStorage.setItem).mockResolvedValue(undefined);
    jest.mocked(AsyncStorage.removeItem).mockResolvedValue(undefined);
  });

  afterEach(async () => {
    await act(async () => {
      await ctx?.logout();
    });
  });

  describe('firebaseErrorMessage', () => {
    it('usa el mensaje genérico para errores sin código de Firebase', () => {
      const generic = 'No pudimos iniciar sesión. Revisá tu conexión e intentá nuevamente.';
      expect(firebaseErrorMessage('fallo de red')).toBe(generic);
      expect(firebaseErrorMessage(undefined)).toBe(generic);
      expect(firebaseErrorMessage({ code: 'network-request-failed' })).toBe(generic);
      expect(firebaseErrorMessage(new ApiError('servidor', 500))).toBe(generic);
    });

    it('trata a una API que responde 403 como cuenta deshabilitada', () => {
      expect(firebaseErrorMessage(new ApiError('prohibido', 403))).toBe(DISABLED_MESSAGE);
    });
  });

  it('exige estar dentro de AuthProvider', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await expect(render(<Consumer />)).rejects.toThrow(
        'useAuth debe usarse dentro de AuthProvider',
      );
    } finally {
      consoleError.mockRestore();
    }
  });

  it('marca la sesión como cargada sin usuario cuando Firebase no tiene sesión', async () => {
    await renderProvider();
    expect(current().loading).toBe(true);
    await emitAuthState(null);
    expect(current().loading).toBe(false);
    expect(current().user).toBeNull();
    expect(dismissPanicNotification).toHaveBeenCalledTimes(1);
  });

  it('registra el fallo al descartar la notificación de pánico sin cortar el cierre', async () => {
    const failure = new Error('sin permisos');
    jest.mocked(dismissPanicNotification).mockRejectedValueOnce(failure);
    await renderProvider();
    await emitAuthState(null);
    expect(recordLockedPanicFailure).toHaveBeenCalledWith(failure);
    expect(current().loading).toBe(false);
  });

  it('restaura el perfil cuando la API responde y registra el dispositivo del vigilador', async () => {
    await renderProvider();
    await emitAuthState(firebaseUser);
    expect(current().user).toEqual(guardProfile);
    expect(current().loading).toBe(false);
    expect(AsyncStorage.setItem).toHaveBeenCalledWith(profileKey, JSON.stringify(guardProfile));
    expect(registerGuardDevice).toHaveBeenCalledTimes(1);
  });

  it('no registra el dispositivo para roles que no son vigiladores', async () => {
    const supervisor = { ...guardProfile, role: 'supervisor' as const };
    jest.mocked(apiGet).mockResolvedValueOnce(supervisor as never);
    await renderProvider();
    await emitAuthState(firebaseUser);
    expect(current().user).toEqual(supervisor);
    expect(registerGuardDevice).not.toHaveBeenCalled();
  });

  it('no vuelve a registrar el dispositivo del mismo usuario en un inicio de sesión repetido', async () => {
    await renderProvider();
    await login();
    await login();
    expect(registerGuardDevice).toHaveBeenCalledTimes(1);
  });

  it('cierra la sesión de un usuario que solo puede usar el panel web', async () => {
    jest
      .mocked(apiGet)
      .mockResolvedValueOnce({ ...guardProfile, allowedChannels: ['web'] } as never);
    await renderProvider();
    await emitAuthState(firebaseUser);
    expect(current().error).toBe(CLIENT_MESSAGE);
    expect(signOut).toHaveBeenCalledWith(auth);
    expect(current().user).toBeNull();
    expect(AsyncStorage.setItem).not.toHaveBeenCalled();
  });

  it('cierra la sesión de un cliente aunque tenga canal móvil', async () => {
    jest.mocked(apiGet).mockResolvedValueOnce({ ...guardProfile, role: 'client' } as never);
    await renderProvider();
    await emitAuthState(firebaseUser);
    expect(current().error).toBe(CLIENT_MESSAGE);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(current().user).toBeNull();
  });

  it('usa el último perfil guardado si la API no responde por falla de red', async () => {
    jest.mocked(AsyncStorage.getItem).mockResolvedValueOnce(JSON.stringify(guardProfile));
    jest.mocked(apiGet).mockRejectedValueOnce(new TypeError('Network request failed'));
    await renderProvider();
    await emitAuthState(firebaseUser);
    expect(AsyncStorage.getItem).toHaveBeenCalledWith(profileKey);
    expect(current().user).toEqual(guardProfile);
    expect(signOut).not.toHaveBeenCalled();
    expect(current().loading).toBe(false);
  });

  it.each([
    ['no hay perfil guardado', null],
    ['el perfil guardado no es JSON válido', '{roto'],
    ['el perfil guardado no cumple el esquema', JSON.stringify({ id: 'user-1' })],
    ['el perfil guardado es de un cliente', JSON.stringify({ ...guardProfile, role: 'client' })],
    [
      'el perfil guardado no tiene canal móvil',
      JSON.stringify({ ...guardProfile, allowedChannels: ['web'] }),
    ],
  ])('no restaura sesión sin falla de red cuando %s', async (_caso, stored) => {
    jest.mocked(AsyncStorage.getItem).mockResolvedValueOnce(stored);
    jest.mocked(apiGet).mockRejectedValueOnce(new TypeError('Network request failed'));
    await renderProvider();
    await emitAuthState(firebaseUser);
    expect(current().user).toBeNull();
    expect(current().loading).toBe(false);
  });

  it('descarta el perfil guardado y cierra sesión cuando la API rechaza las credenciales', async () => {
    jest.mocked(apiGet).mockRejectedValueOnce(new ApiError('no autorizado', 401));
    await renderProvider();
    await emitAuthState(firebaseUser);
    expect(current().error).toBe(firebaseErrorMessage(new ApiError('no autorizado', 401)));
    expect(AsyncStorage.removeItem).toHaveBeenCalledWith(profileKey);
    expect(signOut).toHaveBeenCalledWith(auth);
    expect(current().user).toBeNull();
  });

  it('informa la cuenta deshabilitada cuando la API responde 403 al restaurar', async () => {
    jest.mocked(apiGet).mockRejectedValueOnce(new ApiError('prohibido', 403));
    await renderProvider();
    await emitAuthState(firebaseUser);
    expect(current().error).toBe(DISABLED_MESSAGE);
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it('rechaza el login de un cliente y cierra la sesión de Firebase', async () => {
    await renderProvider();
    jest.mocked(apiGet).mockResolvedValueOnce({ ...guardProfile, role: 'client' } as never);
    const failure = await attemptLogin('cliente@example.test', 'password');
    expect(failure).toEqual(new AuthFlowError(CLIENT_MESSAGE));
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(current().user).toBeNull();
  });

  it('muestra error de credenciales sin cerrar sesión porque Firebase no llegó a autenticar', async () => {
    jest
      .mocked(signInWithEmailAndPassword)
      .mockRejectedValueOnce({ code: 'auth/invalid-credential' });
    await renderProvider();
    const failure = await attemptLogin('guard@example.test', 'mal');
    expect(failure).toEqual(new AuthFlowError('Correo o contraseña incorrectos'));
    expect(current().error).toBe('Correo o contraseña incorrectos');
    expect(signOut).not.toHaveBeenCalled();
    expect(registerGuardDevice).not.toHaveBeenCalled();
  });

  it('limpia el perfil guardado y cierra sesión si la API rechaza el login', async () => {
    await renderProvider();
    jest.mocked(apiGet).mockRejectedValueOnce(new ApiError('no autorizado', 401));
    const failure = await attemptLogin('guard@example.test', 'password');
    expect(failure).toEqual(
      new AuthFlowError('No pudimos iniciar sesión. Revisá tu conexión e intentá nuevamente.'),
    );
    expect(AsyncStorage.removeItem).toHaveBeenCalledWith(profileKey);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(current().user).toBeNull();
  });

  it('conserva el perfil guardado si el login falla por red', async () => {
    await renderProvider();
    jest.mocked(apiGet).mockRejectedValueOnce(new TypeError('Network request failed'));
    const failure = await attemptLogin('guard@example.test', 'password');
    expect(failure).toBeInstanceOf(AuthFlowError);
    expect(current().error).toBe(
      'No pudimos iniciar sesión. Revisá tu conexión e intentá nuevamente.',
    );
    expect(AsyncStorage.removeItem).not.toHaveBeenCalled();
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it('cierra sesión sin borrar el perfil cuando ya no hay usuario actual', async () => {
    await renderProvider();
    await login();
    Reflect.set(auth, 'currentUser', null);
    await act(async () => {
      await current().logout();
    });
    expect(AsyncStorage.removeItem).not.toHaveBeenCalled();
    expect(current().user).toBeNull();
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it('borra el perfil guardado del usuario al cerrar sesión', async () => {
    await renderProvider();
    await login();
    await act(async () => {
      await current().logout();
    });
    expect(AsyncStorage.removeItem).toHaveBeenCalledWith(profileKey);
    expect(dismissPanicNotification).toHaveBeenCalledTimes(1);
    expect(current().user).toBeNull();
  });

  it('cierra sesión aunque el descarte de la notificación de pánico falle', async () => {
    await renderProvider();
    await login();
    const failure = new Error('notificación bloqueada');
    jest.mocked(dismissPanicNotification).mockRejectedValueOnce(failure);
    await act(async () => {
      await current().logout();
    });
    expect(recordLockedPanicFailure).toHaveBeenCalledWith(failure);
    expect(current().user).toBeNull();
  });

  it('cierra sesión sin avisar si la API responde 401 al dar de baja el dispositivo', async () => {
    await renderProvider();
    await login();
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    try {
      jest.mocked(unregisterGuardDevice).mockRejectedValueOnce(new ApiError('no encontrado', 401));
      await act(async () => {
        await current().logout();
      });
      expect(signOut).toHaveBeenCalledTimes(1);
      expect(alert).not.toHaveBeenCalled();
    } finally {
      alert.mockRestore();
    }
  });

  it('envía el correo de recuperación a través de Firebase', async () => {
    await renderProvider();
    await act(async () => {
      await current().recover('ana@example.test');
    });
    expect(sendPasswordResetEmail).toHaveBeenCalledWith(auth, 'ana@example.test');
  });

  it('acepta los términos legales y quita la marca de aceptación pendiente', async () => {
    jest
      .mocked(apiGet)
      .mockResolvedValueOnce({ ...guardProfile, legalAcceptanceRequired: true } as never);
    await renderProvider();
    await emitAuthState(firebaseUser);
    jest.mocked(apiRequest).mockResolvedValueOnce({ ok: true } as never);
    await act(async () => {
      await current().acceptLegal();
    });
    expect(apiRequest).toHaveBeenCalledWith(
      'POST',
      '/auth/terminos',
      expect.anything(),
      expect.objectContaining({ version: expect.any(String) }),
    );
    expect(current().user?.legalAcceptanceRequired).toBe(false);
    expect(AsyncStorage.setItem).toHaveBeenLastCalledWith(
      profileKey,
      JSON.stringify({ ...guardProfile, legalAcceptanceRequired: false }),
    );
  });

  it('mantiene la aceptación en memoria aunque no se pueda guardar el perfil', async () => {
    await renderProvider();
    await login();
    jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error('disco lleno'));
    jest.mocked(apiRequest).mockResolvedValueOnce({ ok: true } as never);
    await act(async () => {
      await current().acceptLegal();
    });
    expect(current().user?.legalAcceptanceRequired).toBe(false);
  });

  it('acepta los términos sin guardar perfil cuando no hay usuario de Firebase', async () => {
    await renderProvider();
    await login();
    Reflect.set(auth, 'currentUser', null);
    jest.mocked(AsyncStorage.setItem).mockClear();
    jest.mocked(apiRequest).mockResolvedValueOnce({ ok: true } as never);
    await act(async () => {
      await current().acceptLegal();
    });
    expect(AsyncStorage.setItem).not.toHaveBeenCalled();
    expect(current().user?.legalAcceptanceRequired).toBe(false);
  });

  it('no cambia el usuario al aceptar términos si todavía no hay sesión', async () => {
    await renderProvider();
    jest.mocked(apiRequest).mockResolvedValueOnce({ ok: true } as never);
    await act(async () => {
      await current().acceptLegal();
    });
    expect(apiRequest).toHaveBeenCalledTimes(1);
    expect(current().user).toBeNull();
    expect(AsyncStorage.setItem).not.toHaveBeenCalled();
  });
});
