import type * as ReactModule from 'react';
import { render } from '@testing-library/react-native';
import ConfigurationLayout from '@/app/(configuration)/_layout';
import { useAuth } from '@/features/auth/auth-context';
import { useLegalGate } from '@/features/legal/legal-screens';

jest.mock('expo-router', () => {
  const { createElement } = jest.requireActual<typeof ReactModule>('react');
  return {
    Redirect: ({ href }: { href: string }) => createElement('redirect', { href }),
    Stack: () => createElement('stack-navigator'),
  };
});
jest.mock('@/ui', () => ({ useStackOptions: () => ({}) }));
jest.mock('@/features/auth/auth-context', () => ({ useAuth: jest.fn() }));
jest.mock('@/features/legal/legal-screens', () => ({
  ACCEPT_LEGAL_PATH: '/aceptar-terminos',
  useLegalGate: jest.fn(() => 'allow'),
}));

function redirects(view: Awaited<ReturnType<typeof render>>) {
  return view.container.queryAll((node) => node.type === 'redirect').map((node) => node.props.href);
}

function signedIn(role: string, loading = false) {
  jest.mocked(useAuth).mockReturnValue({ user: { role, id: 'u1' }, loading } as never);
}

describe('ConfigurationLayout', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(useLegalGate).mockReturnValue('allow');
  });

  it('no muestra nada mientras carga la sesión', async () => {
    jest.mocked(useAuth).mockReturnValue({ user: null, loading: true } as never);
    const view = await render(<ConfigurationLayout />);
    expect(view.toJSON()).toBeNull();
  });

  it('manda al inicio de sesión si no hay usuario', async () => {
    jest.mocked(useAuth).mockReturnValue({ user: null, loading: false } as never);
    expect(redirects(await render(<ConfigurationLayout />))).toEqual(['/(auth)/login']);
  });

  it.each(['client', 'guard'])('no deja entrar a configuración con el rol %s', async (role) => {
    signedIn(role);
    expect(redirects(await render(<ConfigurationLayout />))).toEqual(['/(auth)/login']);
  });

  it('espera la verificación legal antes de decidir', async () => {
    signedIn('admin');
    jest.mocked(useLegalGate).mockReturnValue('checking');
    const view = await render(<ConfigurationLayout />);
    expect(view.toJSON()).toBeNull();
  });

  it('pide aceptar los términos si todavía no se aceptaron', async () => {
    signedIn('admin');
    jest.mocked(useLegalGate).mockReturnValue('require');
    expect(redirects(await render(<ConfigurationLayout />))).toEqual(['/aceptar-terminos']);
  });

  it('muestra la configuración para un administrador con términos aceptados', async () => {
    signedIn('admin');
    const view = await render(<ConfigurationLayout />);
    expect(redirects(view)).toEqual([]);
    expect(view.container.queryAll((node) => node.type === 'stack-navigator')).toHaveLength(1);
  });
});
