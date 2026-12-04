import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UserEvent } from '@testing-library/user-event';
import { renderWithQueryClient } from '@/test/render';
import { fakeTab } from '@/test/fake-tab';
import type * as ApiClient from '@/lib/api-client';
import { ApiError, apiGet, apiPost } from '@/lib/api-client';
import { PlanChange } from './plan-change';
import { ChangesPanel, ChargesPanel } from './subscription-history';
import { openCheckoutTab, sendToCheckout } from './checkout-redirect';

let user: UserEvent;

jest.mock('@/lib/api-client', () => ({
  ...jest.requireActual<typeof ApiClient>('@/lib/api-client'),
  apiGet: jest.fn(),
  apiPost: jest.fn(),
}));
jest.mock('./checkout-redirect', () => ({ openCheckoutTab: jest.fn(), sendToCheckout: jest.fn() }));
const current = {
  id: 's',
  status: 'authorized' as const,
  plan: { id: 'basic', name: 'Inicial', monthlyPrice: '50000.00', maxGuards: 10 },
  payerEmail: 'a@example.invalid',
  startsAt: '2030-11-01T06:00:00Z',
  nextChargeAt: '2030-12-01T06:00:00Z',
  lastFailureReason: null,
  cancelAt: null,
  charges: [],
};
const plans = [
  current.plan,
  { id: 'premium', name: 'Ampliado', monthlyPrice: '90000.00', maxGuards: 25 },
];
const simulation = {
  type: 'upgrade',
  amount: '26666.67',
  effectiveAt: '2030-11-11T06:00:00Z',
  remainingDays: 20,
  cycleDays: 30,
  guardSelectionRequired: null,
};
const history = { pendingPlan: null, pendingEffectiveAt: null, payments: [], changes: [] };
beforeEach(() => {
  user = userEvent.setup();
  jest.clearAllMocks();
  // Un error o una respuesta pendiente de un test no debe llegar al siguiente.
  jest.mocked(apiPost).mockReset();
  jest
    .mocked(apiGet)
    .mockImplementation((path) =>
      Promise.resolve(path === '/planes' ? plans : path.includes('simular') ? simulation : history),
    );
  jest.mocked(apiPost).mockResolvedValue({
    initPoint: 'https://mp.example.invalid/pay',
    effectiveAt: simulation.effectiveAt,
  });
  jest.mocked(openCheckoutTab).mockReturnValue(null);
});

it('muestra diferencia y fecha antes de confirmar, funciona con teclado y abre el checkout existente', async () => {
  renderWithQueryClient(<PlanChange subscription={current} />);
  const select = await screen.findByRole('combobox', { name: 'Nuevo plan' });
  await waitFor(() => {
    expect(screen.getByRole('option', { name: /Ampliado/ })).toBeInTheDocument();
  });
  select.focus();
  await user.selectOptions(select, 'premium');
  expect(
    await screen.findByText(/Diferencia a pagar:.*26.666,67.*Rige desde el/),
  ).toHaveTextContent('11/11/2030');
  expect(apiPost).not.toHaveBeenCalled();
  await user.tab();
  expect(screen.getByRole('button', { name: 'Confirmar cambio de plan' })).toHaveFocus();
  await user.keyboard('{Enter}');
  await waitFor(() => {
    expect(sendToCheckout).toHaveBeenCalledWith(null, 'https://mp.example.invalid/pay');
  });
  expect(apiPost).toHaveBeenCalledWith(
    '/suscripcion/cambio-plan',
    { planId: 'premium' },
    expect.anything(),
    expect.anything(),
  );
});

it('muestra estado, motivo rechazado e historial con administrador', async () => {
  jest.mocked(apiGet).mockImplementation((path) =>
    Promise.resolve(
      path === '/planes'
        ? plans
        : {
            ...history,
            payments: [
              {
                id: 'p',
                amount: '26666.67',
                status: 'rejected',
                rejectionReason: 'Fondos insuficientes',
                expiresAt: simulation.effectiveAt,
                amountUpdatePending: false,
              },
            ],
            changes: [
              {
                id: 'c',
                type: 'upgrade',
                planName: 'Ampliado',
                effectiveAt: simulation.effectiveAt,
                createdAt: simulation.effectiveAt,
                adminName: 'Ana Pérez',
                reason: null,
              },
            ],
          },
    ),
  );
  renderWithQueryClient(
    <>
      <ChargesPanel subscription={current} />
      <ChangesPanel />
    </>,
  );
  expect(await screen.findByText('Fondos insuficientes')).toBeVisible();
  expect(screen.getByText('Rechazado')).toBeVisible();
  expect(await screen.findByRole('cell', { name: 'Ana Pérez' })).toBeVisible();
});

it('baja con selección reutiliza las casillas y envía elección sin abrir checkout', async () => {
  const required = {
    code: 'guard_selection_required',
    maxGuards: 1,
    guards: [
      { id: 'a', name: 'Ana', futureShiftCount: 0 },
      { id: 'b', name: 'Bruno', futureShiftCount: 0 },
    ],
  };
  jest
    .mocked(apiGet)
    .mockImplementation((path) =>
      Promise.resolve(
        path === '/planes'
          ? plans
          : path.includes('simular')
            ? { ...simulation, type: 'downgrade', amount: '0.00', guardSelectionRequired: required }
            : history,
      ),
    );
  jest.mocked(apiPost).mockResolvedValue({ initPoint: null, effectiveAt: current.nextChargeAt });
  renderWithQueryClient(
    <PlanChange
      subscription={{
        ...current,
        plan: { id: 'premium', name: 'Ampliado', monthlyPrice: '90000.00', maxGuards: 25 },
      }}
    />,
  );
  await waitFor(() => {
    expect(screen.getByRole('option', { name: /Inicial/ })).toBeInTheDocument();
  });
  await user.selectOptions(screen.getByRole('combobox', { name: 'Nuevo plan' }), 'basic');
  await user.click(await screen.findByRole('checkbox', { name: 'Ana' }));
  await user.click(screen.getByRole('button', { name: 'Confirmar cambio de plan' }));
  await waitFor(() => {
    expect(apiPost).toHaveBeenCalled();
  });
  expect(apiPost).toHaveBeenCalledWith(
    '/suscripcion/cambio-plan',
    {
      planId: 'basic',
      guardSelection: {
        guardsToKeep: ['a'],
        shiftDecisions: [{ guardId: 'b', shiftAction: 'unassign', confirmUnassignedCount: 0 }],
      },
    },
    expect.anything(),
    expect.anything(),
  );
  expect(openCheckoutTab).not.toHaveBeenCalled();
});

it('pago pendiente bloquea otro cambio y muestra vencimiento', async () => {
  jest.mocked(apiGet).mockImplementation((path) =>
    Promise.resolve(
      path === '/planes'
        ? plans
        : {
            ...history,
            payments: [
              {
                id: 'p',
                amount: '1.00',
                status: 'pending',
                rejectionReason: null,
                expiresAt: simulation.effectiveAt,
                amountUpdatePending: false,
              },
            ],
          },
    ),
  );
  renderWithQueryClient(<PlanChange subscription={current} />);
  expect(await screen.findByText(/El enlace vence/)).toBeVisible();
  expect(screen.getByRole('combobox', { name: 'Nuevo plan' })).toBeDisabled();
});

it('un pago pendiente con reintegro muestra el motivo y no el vencimiento', async () => {
  jest.mocked(apiGet).mockImplementation((path) =>
    Promise.resolve(
      path === '/planes'
        ? plans
        : {
            ...history,
            payments: [
              {
                id: 'p',
                amount: '1.00',
                status: 'pending',
                rejectionReason: 'La suscripción cambió desde la simulación: reintegrar el pago.',
                expiresAt: simulation.effectiveAt,
                amountUpdatePending: false,
              },
            ],
          },
    ),
  );
  renderWithQueryClient(<ChargesPanel subscription={current} />);
  expect(
    await screen.findByText('La suscripción cambió desde la simulación: reintegrar el pago.'),
  ).toBeVisible();
  expect(screen.queryByText(/El enlace vence/)).not.toBeInTheDocument();
});

it('si falla el historial avisa, ofrece reintentar y conserva los cobros mensuales', async () => {
  jest
    .mocked(apiGet)
    .mockImplementation((path) =>
      path === '/planes' ? Promise.resolve(plans) : Promise.reject(new Error('sin conexión')),
    );
  renderWithQueryClient(
    <ChargesPanel
      subscription={{
        ...current,
        charges: [
          {
            id: 'charge-1',
            amount: '50000.00',
            status: 'approved',
            statusDetail: 'accredited',
            chargedAt: '2030-11-01T06:00:00Z',
          },
        ],
      }}
    />,
  );
  expect(await screen.findByText(/No se pudieron cargar las diferencias de plan/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Reintentar' })).toBeVisible();
  expect(screen.getByRole('cell', { name: 'Acreditado' })).toBeVisible();
  expect(screen.queryByText('Todavía no hay cobros')).not.toBeInTheDocument();
});

it('un pago pendiente con motivo muestra el motivo en vez del vencimiento', async () => {
  jest.mocked(apiGet).mockImplementation((path) =>
    Promise.resolve(
      path === '/planes'
        ? plans
        : {
            ...history,
            payments: [
              {
                id: 'p',
                amount: '1.00',
                status: 'pending',
                rejectionReason: 'Fondos insuficientes',
                expiresAt: simulation.effectiveAt,
                amountUpdatePending: false,
              },
            ],
          },
    ),
  );
  renderWithQueryClient(<PlanChange subscription={current} />);
  expect(await screen.findByRole('status')).toHaveTextContent('Fondos insuficientes');
  expect(screen.queryByText(/El enlace vence/)).not.toBeInTheDocument();
});

it('con la suscripción pausada no pide los planes ni ofrece anular la baja', async () => {
  jest
    .mocked(apiGet)
    .mockImplementation((path) =>
      Promise.resolve(
        path === '/planes'
          ? plans
          : { ...history, pendingPlan: plans[1], pendingEffectiveAt: simulation.effectiveAt },
      ),
    );
  renderWithQueryClient(<PlanChange subscription={{ ...current, status: 'paused' }} />);
  expect(await screen.findByText(/Baja a Ampliado programada/)).toBeVisible();
  expect(screen.queryByText(/Elegí el plan vigente/)).not.toBeInTheDocument();
  expect(apiGet).not.toHaveBeenCalledWith('/planes', expect.anything());
});

it('si la suscripción se cancela con un plan elegido, deja de simular el cambio', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = (subscription: Omit<typeof current, 'cancelAt'> & { cancelAt: string | null }) => (
    <QueryClientProvider client={client}>
      <PlanChange subscription={subscription} />
    </QueryClientProvider>
  );
  const { rerender } = render(ui(current));
  await screen.findByRole('option', { name: /Ampliado/ });
  await user.selectOptions(screen.getByRole('combobox', { name: 'Nuevo plan' }), 'premium');
  await screen.findByText(/Diferencia a pagar/);
  rerender(ui({ ...current, cancelAt: simulation.effectiveAt }));
  jest.mocked(apiGet).mockClear();
  await client.invalidateQueries();
  expect(apiGet).toHaveBeenCalledWith('/suscripcion/historial', expect.anything());
  expect(apiGet).not.toHaveBeenCalledWith(expect.stringContaining('simular'), expect.anything());
});

/** Elige el plan premium y espera la diferencia calculada por la simulación. */
async function pickPremium() {
  renderWithQueryClient(<PlanChange subscription={current} />);
  await waitFor(() => {
    expect(screen.getByRole('option', { name: /Ampliado/ })).toBeInTheDocument();
  });
  await user.selectOptions(screen.getByRole('combobox', { name: 'Nuevo plan' }), 'premium');
  await screen.findByText(/Diferencia a pagar/);
}

const confirmButton = () => screen.getByRole('button', { name: 'Confirmar cambio de plan' });

it('si el servidor pide elegir vigiladores, muestra la decisión y no abre el checkout', async () => {
  const closeTab = jest.fn();
  jest.mocked(openCheckoutTab).mockReturnValue(fakeTab({ close: closeTab }));
  jest.mocked(apiPost).mockRejectedValueOnce(
    new ApiError('decisión requerida', 409, {
      code: 'guard_selection_required',
      maxGuards: 1,
      guards: [
        { id: 'a', name: 'Ana', futureShiftCount: 0 },
        { id: 'b', name: 'Bruno', futureShiftCount: 0 },
      ],
    }),
  );
  await pickPremium();
  await user.click(confirmButton());
  expect(await screen.findByRole('checkbox', { name: 'Ana' })).toBeInTheDocument();
  // El paso de vigiladores explica qué falta; el mensaje técnico del 409 no se muestra.
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(confirmButton()).toBeDisabled();
  expect(closeTab).toHaveBeenCalledTimes(1);
  expect(sendToCheckout).not.toHaveBeenCalled();
});

it('un error sin decisión pendiente solo se muestra y no pide vigiladores', async () => {
  jest.mocked(apiPost).mockRejectedValueOnce(new Error('El cupo del plan no alcanza'));
  await pickPremium();
  await user.click(confirmButton());
  expect(await screen.findByRole('alert')).toHaveTextContent('El cupo del plan no alcanza');
  expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  expect(confirmButton()).toBeEnabled();
});

it('mientras registra el cambio lo dice y no lo envía dos veces', async () => {
  let release: (value: unknown) => void = () => undefined;
  jest.mocked(apiPost).mockReturnValueOnce(
    new Promise((resolve) => {
      release = resolve;
    }),
  );
  await pickPremium();
  await user.click(confirmButton());
  expect(await screen.findByRole('button', { name: 'Registrando…' })).toBeDisabled();
  const form = screen.getByRole('button', { name: 'Registrando…' }).closest('form');
  if (!form) throw new Error('Falta el formulario');
  fireEvent.submit(form);
  expect(apiPost).toHaveBeenCalledTimes(1);
  await act(async () => {
    release({ initPoint: null, effectiveAt: simulation.effectiveAt });
    await Promise.resolve();
  });
});

it('no envía el cambio mientras la simulación del plan elegido no llegó', async () => {
  let release: (value: unknown) => void = () => undefined;
  jest.mocked(apiGet).mockImplementation((path) =>
    path.includes('simular')
      ? new Promise((resolve) => {
          release = resolve;
        })
      : Promise.resolve(path === '/planes' ? plans : history),
  );
  renderWithQueryClient(<PlanChange subscription={current} />);
  await screen.findByRole('option', { name: /Ampliado/ });
  await user.selectOptions(screen.getByRole('combobox', { name: 'Nuevo plan' }), 'premium');
  const form = confirmButton().closest('form');
  if (!form) throw new Error('Falta el formulario');
  // El botón está deshabilitado; el envío por teclado o por código igual no debe mandar nada.
  fireEvent.submit(form);
  expect(apiPost).not.toHaveBeenCalled();
  await act(async () => {
    release(simulation);
    await Promise.resolve();
  });
});

it('si el cambio no necesita checkout, cierra la pestaña vacía y avisa desde cuándo rige', async () => {
  const closeTab = jest.fn();
  jest.mocked(openCheckoutTab).mockReturnValue(fakeTab({ close: closeTab }));
  jest
    .mocked(apiPost)
    .mockResolvedValueOnce({ initPoint: null, effectiveAt: simulation.effectiveAt });
  await pickPremium();
  await user.click(confirmButton());
  expect(await screen.findByText(/Cambio registrado\. Rige desde el/)).toBeInTheDocument();
  expect(closeTab).toHaveBeenCalledTimes(1);
  expect(sendToCheckout).not.toHaveBeenCalled();
});

it('una baja programada sin fecha dice próximo ciclo y ofrece volver al plan vigente', async () => {
  jest
    .mocked(apiGet)
    .mockImplementation((path) =>
      Promise.resolve(
        path === '/planes'
          ? plans
          : { ...history, pendingPlan: plans[1], pendingEffectiveAt: null },
      ),
    );
  renderWithQueryClient(<PlanChange subscription={current} />);
  expect(await screen.findByText(/Baja a Ampliado programada para el próximo ciclo/)).toBeVisible();
  expect(screen.getByText(/Elegí el plan vigente para anularla/)).toBeVisible();
});

it('un cambio que no genera diferencia lo aclara antes de confirmar', async () => {
  jest
    .mocked(apiGet)
    .mockImplementation((path) =>
      Promise.resolve(
        path === '/planes'
          ? plans
          : path.includes('simular')
            ? { ...simulation, amount: '0.00' }
            : history,
      ),
    );
  await pickPremium();
  expect(screen.getByText('No se genera un cobro de diferencia.')).toBeVisible();
});
