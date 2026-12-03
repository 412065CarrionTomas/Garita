import type * as ReactModule from 'react';
import { render } from '@testing-library/react-native';
import * as SplashScreen from 'expo-splash-screen';
import Index from '@/app/index';
import RootLayout from '@/app/_layout';
import { useAuth } from '@/features/auth/auth-context';
import { roleHome } from '@/features/legal/legal-screens';
import { useAppFonts, useTheme } from '@/ui';

jest.mock('expo-router', () => {
  const { createElement } = jest.requireActual<typeof ReactModule>('react');
  return {
    Redirect: ({ href }: { href: string }) => createElement('redirect', { href }),
    Stack: () => createElement('stack-navigator'),
  };
});
jest.mock('expo-status-bar', () => {
  const { createElement } = jest.requireActual<typeof ReactModule>('react');
  return { StatusBar: ({ style }: { style: string }) => createElement('status-bar', { style }) };
});
jest.mock('expo-splash-screen', () => ({
  preventAutoHideAsync: jest.fn(async () => true),
  hideAsync: jest.fn(async () => true),
}));
jest.mock('@/features/auth/auth-context', () => {
  const { createElement } = jest.requireActual<typeof ReactModule>('react');
  return {
    useAuth: jest.fn(),
    AuthProvider: ({ children }: { children: unknown }) =>
      createElement('auth-provider', null, children as never),
  };
});
jest.mock('@/features/legal/legal-screens', () => ({ roleHome: jest.fn(() => '/(guard)') }));
jest.mock('@/features/notificaciones/notification-navigation', () => ({
  NotificationNavigation: () => null,
}));
jest.mock('@/ui', () => {
  const { createElement } = jest.requireActual<typeof ReactModule>('react');
  return {
    ThemeProvider: ({ children }: { children: unknown }) =>
      createElement('theme-provider', null, children as never),
    useAppFonts: jest.fn(),
    useStackOptions: () => ({}),
    useTheme: jest.fn(),
  };
});

function redirects(view: Awaited<ReturnType<typeof render>>) {
  return view.container.queryAll((node) => node.type === 'redirect').map((node) => node.props.href);
}

describe('Index', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('no decide la ruta mientras carga la sesión', async () => {
    jest.mocked(useAuth).mockReturnValue({ user: null, loading: true } as never);
    expect((await render(<Index />)).toJSON()).toBeNull();
  });

  it('manda al inicio de sesión si nadie está conectado', async () => {
    jest.mocked(useAuth).mockReturnValue({ user: null, loading: false } as never);
    expect(redirects(await render(<Index />))).toEqual(['/(auth)/login']);
  });

  it('manda a la pantalla de inicio de cada rol', async () => {
    const user = { role: 'guard', id: 'u1' };
    jest.mocked(useAuth).mockReturnValue({ user, loading: false } as never);
    jest
      .mocked<(...args: Parameters<typeof roleHome>) => string>(roleHome)
      .mockReturnValueOnce('/(guard)/turnos');
    expect(redirects(await render(<Index />))).toEqual(['/(guard)/turnos']);
    expect(roleHome).toHaveBeenCalledWith(user);
  });
});

describe('RootLayout', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(useTheme).mockReturnValue({ scheme: 'light' } as never);
  });

  it('no muestra la app hasta que las fuentes estén listas', async () => {
    jest.mocked(useAppFonts).mockReturnValue(false);
    const view = await render(<RootLayout />);
    expect(view.toJSON()).toBeNull();
    expect(SplashScreen.hideAsync).not.toHaveBeenCalled();
  });

  it('oculta la pantalla de carga y muestra la navegación con la barra de estado oscura', async () => {
    jest.mocked(useAppFonts).mockReturnValue(true);
    const view = await render(<RootLayout />);
    expect(SplashScreen.hideAsync).toHaveBeenCalledTimes(1);
    expect(view.container.queryAll((node) => node.type === 'status-bar')[0]?.props.style).toBe(
      'dark',
    );
    expect(view.container.queryAll((node) => node.type === 'stack-navigator')).toHaveLength(1);
  });

  it('usa la barra de estado clara en el tema oscuro', async () => {
    jest.mocked(useAppFonts).mockReturnValue(true);
    jest.mocked(useTheme).mockReturnValue({ scheme: 'dark' } as never);
    const view = await render(<RootLayout />);
    expect(view.container.queryAll((node) => node.type === 'status-bar')[0]?.props.style).toBe(
      'light',
    );
  });
});
