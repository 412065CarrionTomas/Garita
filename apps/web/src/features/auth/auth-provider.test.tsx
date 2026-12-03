import { act, render, screen, waitFor } from '@testing-library/react';
import {
  onAuthStateChanged,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
} from 'firebase/auth';
import type { User as FirebaseUser, UserCredential } from 'firebase/auth';
import type { AuthMeResponse } from '@garita/shared';
import { LEGAL_VERSION } from '@garita/shared';

import { ApiError, apiGet, apiPost } from '@/lib/api-client';
import { queryClient } from '@/lib/query-client';
import { unregisterCurrentDevice } from '@/features/notificaciones/notifications';
import {
  AuthFlowError,
  AuthProvider,
  DISABLED_MESSAGE,
  WEB_GUARD_MESSAGE,
  useAuth,
} from './auth-context';

jest.mock('@/lib/api-client', () => ({
  ...jest.requireActual<object>('@/lib/api-client'),
  apiGet: jest.fn(),
  apiPost: jest.fn(),
}));
jest.mock('@/features/notificaciones/notifications', () => ({
  unregisterCurrentDevice: jest.fn(),
}));

const onAuthStateChangedMock = jest.mocked(onAuthStateChanged);
const signInMock = jest.mocked(signInWithEmailAndPassword);
const signOutMock = jest.mocked(signOut);
const resetMock = jest.mocked(sendPasswordResetEmail);
const apiGetMock = jest.mocked(apiGet);
const apiPostMock = jest.mocked(apiPost);
const unregisterMock = jest.mocked(unregisterCurrentDevice);

const profile: AuthMeResponse = {
  id: 'u1',
  firstName: 'Ana',
  lastName: 'García',
  email: 'ana@example.com',
  role: 'admin',
  status: 'active',
  company: { id: 'c1', name: 'Seguridad Norte' },
  allowedChannels: ['web'],
  legalAcceptanceRequired: true,
};

type AuthValue = ReturnType<typeof useAuth>;
type AuthStateListener = (user: Pick<FirebaseUser, 'getIdToken'> | null) => void;

// Lo que Firebase emite al cambiar la sesión; se captura al suscribirse AuthProvider.
let listener: AuthStateListener | undefined;

function emit(user: Pick<FirebaseUser, 'getIdToken'> | null) {
  if (!listener) throw new Error('AuthProvider no se suscribió a Firebase');
  listener(user);
}

// Cada render deja su valor; latest() devuelve el último visto.
const renders: AuthValue[] = [];

function latest(): AuthValue {
  const last = renders.at(-1);
  if (!last) throw new Error('AuthProvider no renderizó');
  return last;
}

function Probe() {
  const auth = useAuth();
  renders.push(auth);
  return <p>{auth.loading ? 'cargando' : (auth.user?.firstName ?? 'sin sesión')}</p>;
}

function firebaseUser(): Pick<FirebaseUser, 'getIdToken'> {
  return { getIdToken: jest.fn().mockResolvedValue('token') };
}

async function renderProvider() {
  render(
    <AuthProvider>
      <Probe />
    </AuthProvider>,
  );
  act(() => {
    emit(null);
  });
  await waitFor(() => {
    expect(screen.getByText('sin sesión')).toBeInTheDocument();
  });
}

beforeEach(() => {
  renders.length = 0;
  listener = undefined;
  // resetAllMocks quita también colas *Once e implementaciones de un test al siguiente.
  jest.resetAllMocks();
  onAuthStateChangedMock.mockImplementation((_auth, next) => {
    listener = next as AuthStateListener;
    return jest.fn();
  });
  signOutMock.mockResolvedValue(undefined);
  unregisterMock.mockResolvedValue(undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('AuthProvider al cambiar la sesión de Firebase', () => {
  it('arranca cargando y, sin usuario de Firebase, limpia la caché y queda sin sesión', () => {
    const clear = jest.spyOn(queryClient, 'clear');
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    expect(screen.getByText('cargando')).toBeInTheDocument();
    act(() => {
      emit(null);
    });
    expect(screen.getByText('sin sesión')).toBeInTheDocument();
    expect(clear).toHaveBeenCalled();
  });

  it('carga el perfil de un usuario web y lo expone', async () => {
    apiGetMock.mockResolvedValue(profile);
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    act(() => {
      emit(firebaseUser());
    });
    expect(await screen.findByText('Ana')).toBeInTheDocument();
    expect(apiGetMock).toHaveBeenCalledWith('/auth/me', expect.anything());
  });

  it('cierra la sesión de un vigilador con un aviso', async () => {
    apiGetMock.mockResolvedValueOnce({ ...profile, role: 'guard' });
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    act(() => {
      emit(firebaseUser());
    });
    // "sin sesión" solo aparece con loading ya en false: el cierre de sesión ya terminó.
    expect(await screen.findByText('sin sesión')).toBeInTheDocument();
    expect(signOutMock).toHaveBeenCalledTimes(1);
    expect(latest().error).toBe(WEB_GUARD_MESSAGE);
  });

  it('cierra la sesión de un usuario de un canal que no es web con el mismo aviso', async () => {
    apiGetMock.mockResolvedValueOnce({ ...profile, allowedChannels: ['mobile'] });
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    act(() => {
      emit(firebaseUser());
    });
    expect(await screen.findByText('sin sesión')).toBeInTheDocument();
    expect(signOutMock).toHaveBeenCalledTimes(1);
    expect(latest().error).toBe(WEB_GUARD_MESSAGE);
    expect(latest().user).toBeNull();
  });

  it('ante un 401 al cargar el perfil informa el error y cierra la sesión', async () => {
    apiGetMock.mockRejectedValueOnce(new ApiError('sin sesión', 401));
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    act(() => {
      emit(firebaseUser());
    });
    await waitFor(() => {
      expect(latest().loading).toBe(false);
    });
    expect(latest().error).toBe(
      'No pudimos iniciar sesión. Revisá tu conexión e intentá nuevamente.',
    );
    expect(signOutMock).toHaveBeenCalledTimes(1);
    expect(latest().user).toBeNull();
  });

  it('ante un 403 con el mensaje de usuario deshabilitado informa ese texto', async () => {
    apiGetMock.mockRejectedValueOnce(new ApiError('prohibido', 403));
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    act(() => {
      emit(firebaseUser());
    });
    await waitFor(() => {
      expect(latest().loading).toBe(false);
    });
    expect(latest().error).toBe(DISABLED_MESSAGE);
    expect(signOutMock).toHaveBeenCalledTimes(1);
  });

  it('ante una falla de red no cierra la sesión ni muestra error', async () => {
    apiGetMock.mockRejectedValueOnce(new ApiError('servidor caído', 500));
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    act(() => {
      emit(firebaseUser());
    });
    await waitFor(() => {
      expect(latest().loading).toBe(false);
    });
    expect(latest().error).toBe('');
    expect(signOutMock).not.toHaveBeenCalled();
    expect(latest().user).toBeNull();
  });

  it('reacciona al evento garita:auth-error mostrando el motivo y sin usuario', async () => {
    apiGetMock.mockResolvedValue(profile);
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    act(() => {
      emit(firebaseUser());
    });
    await screen.findByText('Ana');
    act(() => {
      window.dispatchEvent(new CustomEvent('garita:auth-error', { detail: 'Venció' }));
    });
    expect(latest().error).toBe('Venció');
    expect(latest().user).toBeNull();
  });
});

describe('acciones de AuthProvider', () => {
  it('login devuelve el perfil y deja al usuario dentro', async () => {
    await renderProvider();
    signInMock.mockResolvedValueOnce({ user: firebaseUser() } as UserCredential);
    apiGetMock.mockResolvedValueOnce(profile);
    let result: AuthMeResponse | undefined;
    await act(async () => {
      result = await latest().login('ana@example.com', 'secreto');
    });
    expect(result).toEqual(profile);
    expect(signInMock).toHaveBeenCalledWith(expect.anything(), 'ana@example.com', 'secreto');
    await waitFor(() => {
      expect(latest().user).toEqual(profile);
    });
  });

  it('login rechaza vigiladores con AuthFlowError y cierra la sesión', async () => {
    await renderProvider();
    signInMock.mockResolvedValueOnce({ user: firebaseUser() } as UserCredential);
    apiGetMock.mockResolvedValueOnce({ ...profile, role: 'guard' });
    await act(async () => {
      await expect(latest().login('vig@example.com', 'x')).rejects.toThrow(WEB_GUARD_MESSAGE);
    });
    expect(signOutMock).toHaveBeenCalledTimes(1);
    expect(latest().user).toBeNull();
  });

  it('login traduce el error de Firebase sin cerrar sesión, porque no hubo credencial', async () => {
    await renderProvider();
    signInMock.mockRejectedValueOnce({ code: 'auth/invalid-credential' });
    await act(async () => {
      await expect(latest().login('ana@example.com', 'mala')).rejects.toBeInstanceOf(AuthFlowError);
    });
    expect(latest().error).toBe('Correo o contraseña incorrectos');
    expect(signOutMock).not.toHaveBeenCalled();
  });

  it('login cierra la sesión recién abierta si falla la carga del perfil', async () => {
    await renderProvider();
    signInMock.mockResolvedValueOnce({ user: firebaseUser() } as UserCredential);
    apiGetMock.mockRejectedValueOnce(new ApiError('prohibido', 403));
    await act(async () => {
      await expect(latest().login('ana@example.com', 'x')).rejects.toThrow(DISABLED_MESSAGE);
    });
    expect(latest().error).toBe(DISABLED_MESSAGE);
    expect(signOutMock).toHaveBeenCalledTimes(1);
  });

  it('clearError vuelve a dejar el error vacío', async () => {
    await renderProvider();
    act(() => {
      window.dispatchEvent(new CustomEvent('garita:auth-error', { detail: 'Venció' }));
    });
    expect(latest().error).toBe('Venció');
    act(() => {
      latest().clearError();
    });
    expect(latest().error).toBe('');
  });

  it('logout sigue cerrando sesión aunque falle el desregistro del dispositivo', async () => {
    await renderProvider();
    unregisterMock.mockRejectedValueOnce(new Error('sin red'));
    await act(async () => {
      await latest().logout();
    });
    expect(signOutMock).toHaveBeenCalledTimes(1);
    expect(unregisterMock).toHaveBeenCalledTimes(1);
  });

  it('recover pide el correo de restablecimiento a Firebase', async () => {
    await renderProvider();
    resetMock.mockResolvedValueOnce(undefined);
    await act(async () => {
      await latest().recover('ana@example.com');
    });
    expect(resetMock).toHaveBeenCalledWith(expect.anything(), 'ana@example.com');
  });

  it('acceptLegal registra la versión vigente y quita el requisito del usuario', async () => {
    apiGetMock.mockResolvedValue(profile);
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    act(() => {
      emit(firebaseUser());
    });
    await screen.findByText('Ana');
    apiPostMock.mockResolvedValueOnce({ ok: true });
    await act(async () => {
      await latest().acceptLegal();
    });
    expect(apiPostMock).toHaveBeenCalledWith(
      '/auth/terminos',
      { version: LEGAL_VERSION },
      expect.anything(),
      expect.anything(),
    );
    expect(latest().user?.legalAcceptanceRequired).toBe(false);
  });

  it('acceptLegal sin usuario cargado no inventa una sesión', async () => {
    await renderProvider();
    apiPostMock.mockResolvedValueOnce({ ok: true });
    await act(async () => {
      await latest().acceptLegal();
    });
    expect(latest().user).toBeNull();
  });
});

describe('useAuth', () => {
  it('falla si se usa fuera de AuthProvider', () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => render(<Probe />)).toThrow('useAuth debe usarse dentro de AuthProvider');
  });
});
