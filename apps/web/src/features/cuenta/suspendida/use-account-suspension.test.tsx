import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { apiGet } from '@/lib/api-client';
import { useAuth } from '../../auth/auth-context';
import { useAccountSuspension } from './use-account-suspension';

jest.mock('@/lib/api-client', () => ({
  ...jest.requireActual<object>('@/lib/api-client'),
  apiGet: jest.fn(),
}));
jest.mock('../../auth/auth-context', () => ({ useAuth: jest.fn() }));

const apiGetMock = jest.mocked(apiGet);
const useAuthMock = jest.mocked(useAuth);

function company(accountStatus?: 'active' | 'suspended') {
  return {
    id: 'u1',
    firstName: 'Ana',
    lastName: 'García',
    email: 'ana@example.com',
    role: 'admin',
    status: 'active',
    company: { id: 'c1', name: 'Seguridad Norte', accountStatus },
    allowedChannels: ['web'],
  };
}

function setup(signedIn: boolean) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  useAuthMock.mockReturnValue({
    user: signedIn ? company('active') : null,
  } as unknown as ReturnType<typeof useAuth>);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, ...renderHook(() => useAccountSuspension(), { wrapper }) };
}

beforeEach(() => {
  apiGetMock.mockReset();
});

describe('useAccountSuspension', () => {
  it('sin sesión no consulta y no da la cuenta por suspendida', () => {
    const { result } = setup(false);
    expect(result.current).toBe(false);
    expect(apiGetMock).not.toHaveBeenCalled();
  });

  it('con la cuenta suspendida en la API lo informa', async () => {
    apiGetMock.mockResolvedValue(company('suspended'));
    const { result } = setup(true);
    await waitFor(() => {
      expect(result.current).toBe(true);
    });
  });

  it('una cuenta sin estado informado cuenta como activa y limpia las consultas de otras pantallas', async () => {
    apiGetMock.mockResolvedValue(company());
    const { queryClient, result } = setup(true);
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
    await waitFor(() => {
      expect(invalidate).toHaveBeenCalledTimes(1);
    });
    expect(result.current).toBe(false);
    const { predicate } = invalidate.mock.calls[0][0] as {
      predicate: (query: { queryKey: readonly unknown[] }) => boolean;
    };
    expect(predicate({ queryKey: ['account-suspension', 'u1'] })).toBe(false);
    expect(predicate({ queryKey: ['alertas-panico'] })).toBe(true);
  });

  it('el aviso de suspensión de la API la marca suspendida sin esperar la consulta', async () => {
    // La consulta queda pendiente: el aviso tiene que bastar por sí solo.
    apiGetMock.mockReturnValue(new Promise(() => undefined));
    const { result } = setup(true);
    await waitFor(() => {
      expect(apiGetMock).toHaveBeenCalledTimes(1);
    });
    act(() => {
      window.dispatchEvent(new CustomEvent('garita:account-suspended', { detail: '/predios' }));
    });
    await waitFor(() => {
      expect(result.current).toBe(true);
    });
  });
});
