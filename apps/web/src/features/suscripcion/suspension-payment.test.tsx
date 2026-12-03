import type * as ApiClient from '@/lib/api-client';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountStateResponse } from '@garita/shared';
import { renderWithQueryClient } from '@/test/render';
import { ApiError, apiGet, apiPost } from '@/lib/api-client';
import { openCheckoutTab, sendToCheckout } from './checkout-redirect';
import { SuspensionPayment } from './suspension-payment';

jest.mock('@/lib/api-client', () => ({
  ...jest.requireActual<typeof ApiClient>('@/lib/api-client'),
  apiGet: jest.fn(),
  apiPost: jest.fn(),
}));
jest.mock('./checkout-redirect', () => ({ openCheckoutTab: jest.fn(), sendToCheckout: jest.fn() }));

const close = jest.fn();
const tab = { close } as unknown as Window;

const plans = [
  { id: 'plan-10', name: 'Hasta 10 vigiladores', monthlyPrice: '45000.00', maxGuards: 10 },
  { id: 'plan-25', name: 'Hasta 25 vigiladores', monthlyPrice: '95000.00', maxGuards: 25 },
];
const guardRequired = {
  code: 'guard_selection_required' as const,
  maxGuards: 1,
  guards: [
    { id: 'a', name: 'Ana', futureShiftCount: 2 },
    { id: 'b', name: 'Bruno', futureShiftCount: 1 },
  ],
};

function mockAccount(overrides: Partial<AccountStateResponse>) {
  const account: AccountStateResponse = {
    status: 'suspended',
    suspensionReason: 'grace_expired',
    trialEndsAt: null,
    trialDaysLeft: null,
    graceEndsAt: null,
    graceDaysLeft: null,
    amountDue: '12000.00',
    guardLimit: 10,
    guardsCounted: 3,
    ...overrides,
  };
  jest
    .mocked(apiGet)
    .mockImplementation((path: string) => Promise.resolve(path === '/planes' ? plans : account));
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(openCheckoutTab).mockReturnValue(tab);
});

it('no muestra nada si la cuenta no está suspendida y no pide los planes', async () => {
  mockAccount({ status: 'active', suspensionReason: null });
  renderWithQueryClient(<SuspensionPayment />);
  await waitFor(() => {
    expect(apiGet).toHaveBeenCalledWith('/cuenta/estado', expect.anything());
  });
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  expect(apiGet).not.toHaveBeenCalledWith('/planes', expect.anything());
});

it('pide elegir un plan cuando la suspensión no es por gracia vencida', async () => {
  mockAccount({ suspensionReason: 'trial_expired', amountDue: null });
  renderWithQueryClient(<SuspensionPayment />);
  expect(
    await screen.findByText('La cuenta está suspendida. Elegí un plan para volver a suscribirte.'),
  ).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Pagar lo adeudado' })).not.toBeInTheDocument();
});

it('muestra el monto adeudado, o aclara que está por confirmarse si no hay monto', async () => {
  mockAccount({ amountDue: '12000.00' });
  const { unmount } = renderWithQueryClient(<SuspensionPayment amountDue="12000.00" />);
  expect(await screen.findByText(/ARS 12000.00, incluidos los días/)).toBeInTheDocument();
  unmount();

  renderWithQueryClient(<SuspensionPayment />);
  expect(await screen.findByText(/ARS Por confirmar/)).toBeInTheDocument();
});

it('ofrece conservar el plan y los planes disponibles', async () => {
  mockAccount({});
  renderWithQueryClient(<SuspensionPayment />);
  expect(
    await screen.findByRole('option', { name: 'Hasta 10 vigiladores · hasta 10 vigiladores' }),
  ).toBeInTheDocument();
  expect(screen.getByRole('option', { name: 'Conservar mi plan' })).toHaveValue('');
  expect(
    screen.getByRole('option', { name: 'Hasta 25 vigiladores · hasta 25 vigiladores' }),
  ).toBeInTheDocument();
});

it('abre Mercado Pago con el plan elegido y confirma que el pago quedó abierto', async () => {
  mockAccount({});
  jest
    .mocked(apiPost)
    .mockResolvedValue({ initPoint: 'https://mp.test/pay', expiresAt: '2030-12-02T15:00:00Z' });
  renderWithQueryClient(<SuspensionPayment />);
  await screen.findByRole('option', { name: 'Hasta 25 vigiladores · hasta 25 vigiladores' });
  await userEvent.selectOptions(screen.getByLabelText('Plan al reactivar'), 'plan-25');
  await userEvent.click(screen.getByRole('button', { name: 'Pagar lo adeudado' }));

  expect(
    await screen.findByText('Pago abierto en Mercado Pago. Esperando su aprobación.'),
  ).toBeInTheDocument();
  expect(apiPost).toHaveBeenCalledWith(
    '/suscripcion/pagar-adeudado',
    { planId: 'plan-25' },
    expect.anything(),
    expect.anything(),
  );
  expect(sendToCheckout).toHaveBeenCalledWith(tab, 'https://mp.test/pay');
  expect(close).not.toHaveBeenCalled();
});

it('no envía planId si se conserva el plan actual', async () => {
  mockAccount({});
  jest
    .mocked(apiPost)
    .mockResolvedValue({ initPoint: 'https://mp.test/pay', expiresAt: '2030-12-02T15:00:00Z' });
  renderWithQueryClient(<SuspensionPayment />);
  await userEvent.click(await screen.findByRole('button', { name: 'Pagar lo adeudado' }));
  await waitFor(() => {
    expect(apiPost).toHaveBeenCalledWith(
      '/suscripcion/pagar-adeudado',
      {},
      expect.anything(),
      expect.anything(),
    );
  });
});

it('muestra "Preparando el pago" y bloquea el botón mientras se crea el cobro', async () => {
  mockAccount({});
  let finish: (value: { initPoint: string; expiresAt: string }) => void = () => undefined;
  jest.mocked(apiPost).mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  renderWithQueryClient(<SuspensionPayment />);
  await userEvent.click(await screen.findByRole('button', { name: 'Pagar lo adeudado' }));
  expect(await screen.findByText('Preparando el pago…')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Pagar lo adeudado' })).toBeDisabled();

  finish({ initPoint: 'https://mp.test/pay', expiresAt: '2030-12-02T15:00:00Z' });
  expect(
    await screen.findByText('Pago abierto en Mercado Pago. Esperando su aprobación.'),
  ).toBeInTheDocument();
});

it('muestra el error de la API y cierra la pestaña que se había abierto', async () => {
  mockAccount({});
  jest.mocked(apiPost).mockRejectedValue(new Error('Mercado Pago no está disponible'));
  renderWithQueryClient(<SuspensionPayment />);
  await userEvent.click(await screen.findByRole('button', { name: 'Pagar lo adeudado' }));
  expect(await screen.findByText('Mercado Pago no está disponible')).toBeInTheDocument();
  expect(close).toHaveBeenCalledTimes(1);
  expect(sendToCheckout).not.toHaveBeenCalled();
});

it('muestra el error aunque no haya pestaña abierta, porque el popup fue bloqueado', async () => {
  mockAccount({});
  jest.mocked(openCheckoutTab).mockReturnValue(null);
  jest.mocked(apiPost).mockRejectedValue(new ApiError('Sin conexión con la pasarela', 503));
  renderWithQueryClient(<SuspensionPayment />);
  await userEvent.click(await screen.findByRole('button', { name: 'Pagar lo adeudado' }));
  expect(await screen.findByText('Sin conexión con la pasarela')).toBeInTheDocument();
  expect(close).not.toHaveBeenCalled();
});

it('pide la elección de vigiladores cuando el backend la requiere y exige mantener a alguno', async () => {
  mockAccount({});
  jest.mocked(apiPost).mockRejectedValueOnce(new ApiError('conflicto', 409, guardRequired));
  jest
    .mocked(apiPost)
    .mockResolvedValueOnce({ initPoint: 'https://mp.test/pay', expiresAt: '2030-12-02T15:00:00Z' });
  renderWithQueryClient(<SuspensionPayment />);
  await screen.findByRole('option', { name: 'Hasta 10 vigiladores · hasta 10 vigiladores' });
  await userEvent.selectOptions(screen.getByLabelText('Plan al reactivar'), 'plan-10');
  await userEvent.click(screen.getByRole('button', { name: 'Pagar lo adeudado' }));

  expect(await screen.findByText('Elegí qué vigiladores siguen activos')).toBeInTheDocument();
  // El mensaje genérico no se muestra: el paso de vigiladores explica qué falta.
  expect(screen.queryByText('conflicto')).not.toBeInTheDocument();
  const pay = screen.getByRole('button', { name: 'Pagar lo adeudado' });
  expect(pay).toBeDisabled();

  await userEvent.click(screen.getByRole('checkbox', { name: 'Ana' }));
  expect(pay).toBeEnabled();
  await userEvent.click(pay);

  expect(
    await screen.findByText('Pago abierto en Mercado Pago. Esperando su aprobación.'),
  ).toBeInTheDocument();
  expect(apiPost).toHaveBeenLastCalledWith(
    '/suscripcion/pagar-adeudado',
    expect.objectContaining({
      planId: 'plan-10',
      guardSelection: expect.objectContaining({ guardsToKeep: ['a'] }) as {
        guardsToKeep: string[];
      },
    }),
    expect.anything(),
    expect.anything(),
  );
});

it('descarta el paso de vigiladores al cambiar de plan', async () => {
  mockAccount({});
  jest.mocked(apiPost).mockRejectedValue(new ApiError('conflicto', 409, guardRequired));
  renderWithQueryClient(<SuspensionPayment />);
  await userEvent.click(await screen.findByRole('button', { name: 'Pagar lo adeudado' }));
  expect(await screen.findByText('Elegí qué vigiladores siguen activos')).toBeInTheDocument();

  await userEvent.selectOptions(screen.getByLabelText('Plan al reactivar'), 'plan-25');
  expect(screen.queryByText('Elegí qué vigiladores siguen activos')).not.toBeInTheDocument();
});
