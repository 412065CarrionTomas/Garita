import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UserEvent } from '@testing-library/user-event';
import { renderWithQueryClient } from '@/test/render';
import { apiGet } from '@/lib/api-client';
import { ChangesPanel, ChargesPanel } from './subscription-history';

let user: UserEvent;

jest.mock('@/lib/api-client', () => ({ apiGet: jest.fn() }));

const subscription = {
  id: 'sub-1',
  status: 'authorized' as const,
  plan: { id: 'basic', name: 'Inicial', monthlyPrice: '50000.00', maxGuards: 10 },
  payerEmail: 'a@example.invalid',
  startsAt: '2030-11-01T12:00:00Z',
  nextChargeAt: '2030-12-01T12:00:00Z',
  lastFailureReason: null,
  cancelAt: null,
  charges: [],
};
const history = { pendingPlan: null, pendingEffectiveAt: null, payments: [], changes: [] };
const mockHistory = (value: unknown) => {
  jest.mocked(apiGet).mockResolvedValue(value);
};

beforeEach(() => {
  user = userEvent.setup();
  jest.clearAllMocks();
  // Un mock con error o respuesta pendiente de un test no debe llegar al siguiente.
  jest.mocked(apiGet).mockReset();
});

it('ordena los cobros por monto y estado, y deja sin fecha los que todavía no se cobraron', async () => {
  mockHistory(history);
  renderWithQueryClient(
    <ChargesPanel
      subscription={{
        ...subscription,
        charges: [
          {
            id: 'c1',
            amount: '50000.00',
            status: 'approved',
            statusDetail: 'accredited',
            chargedAt: '2030-11-01T12:00:00Z',
          },
          { id: 'c2', amount: '50000.00', status: 'pending', statusDetail: null, chargedAt: null },
          {
            id: 'c3',
            amount: '45000.00',
            status: 'rejected',
            statusDetail: 'cc_rejected_insufficient_amount',
            chargedAt: null,
            createdAt: '2030-12-01T12:00:00Z',
          },
        ],
      }}
    />,
  );
  expect(await screen.findByRole('cell', { name: 'Pendiente' })).toBeVisible();
  // Sin fecha de cobro ni de generación, la fila va primero: todavía no se cobró.
  expect(screen.getAllByRole('row')[1]).toHaveTextContent('Pendiente');
  expect(screen.getAllByRole('row')[1]).toHaveTextContent('—');
  // Lo que se generó y no se cobró lo aclara en la fecha.
  expect(screen.getByTitle('Fecha en que se generó')).toBeInTheDocument();

  await user.click(screen.getByRole('button', { name: 'Monto' }));
  expect(screen.getAllByRole('row')[1]).toHaveTextContent('Rechazado');

  await user.click(screen.getByRole('button', { name: 'Estado' }));
  expect(screen.getAllByRole('row')[1]).toHaveTextContent('Aprobado');

  await user.click(screen.getByRole('button', { name: 'Fecha' }));
  expect(screen.getByRole('columnheader', { name: 'Fecha' })).toHaveAttribute(
    'aria-sort',
    'ascending',
  );
  // Ascendente por fecha: el cobro del 1 de noviembre antes que el del 1 de diciembre.
  const order = screen
    .getAllByRole('row')
    .slice(1)
    .map((row) => row.textContent);
  expect(order.findIndex((text) => text.includes('Aprobado'))).toBeLessThan(
    order.findIndex((text) => text.includes('Rechazado')),
  );
});

it('sin cobros mensuales ni diferencias, lo dice', async () => {
  mockHistory(history);
  renderWithQueryClient(<ChargesPanel subscription={subscription} />);
  expect(await screen.findByText('Todavía no hay cobros')).toBeVisible();
});

it('un pago pendiente sin motivo muestra hasta cuándo vale el enlace', async () => {
  mockHistory({
    ...history,
    payments: [
      {
        id: 'p1',
        amount: '26666.67',
        status: 'pending',
        rejectionReason: null,
        createdAt: '2030-11-10T12:00:00Z',
        expiresAt: '2030-11-11T12:00:00Z',
        amountUpdatePending: false,
      },
    ],
  });
  renderWithQueryClient(<ChargesPanel subscription={subscription} />);
  expect(await screen.findByText(/El enlace vence el/)).toBeVisible();
  expect(screen.getByText('Diferencia de plan')).toBeVisible();
});

it('si no carga las diferencias y no hay cobros mensuales, avisa sin decir que no hay cobros', async () => {
  jest.mocked(apiGet).mockRejectedValue(new Error('sin conexión'));
  renderWithQueryClient(<ChargesPanel subscription={subscription} />);
  expect(await screen.findByText(/No se pudieron cargar las diferencias de plan/)).toBeVisible();
  expect(screen.queryByText('Todavía no hay cobros')).not.toBeInTheDocument();
  expect(screen.queryByText('Cargando los cobros…')).not.toBeInTheDocument();
});

it('reintenta cargar las diferencias desde el aviso', async () => {
  jest
    .mocked(apiGet)
    .mockRejectedValueOnce(new Error('sin conexión'))
    .mockResolvedValueOnce({
      ...history,
      payments: [
        {
          id: 'p1',
          amount: '26666.67',
          status: 'approved',
          rejectionReason: null,
          createdAt: '2030-11-10T12:00:00Z',
          expiresAt: '2030-11-11T12:00:00Z',
          amountUpdatePending: false,
        },
      ],
    });
  renderWithQueryClient(<ChargesPanel subscription={subscription} />);
  await user.click(await screen.findByRole('button', { name: 'Reintentar' }));
  expect(await screen.findByRole('cell', { name: 'Diferencia de plan' })).toBeVisible();
  expect(screen.queryByText(/No se pudieron cargar/)).not.toBeInTheDocument();
  expect(apiGet).toHaveBeenCalledTimes(2);
});

it('si no carga el historial de cambios lo dice y ofrece reintentar', async () => {
  jest
    .mocked(apiGet)
    .mockRejectedValueOnce(new Error('sin conexión'))
    .mockResolvedValueOnce(history);
  renderWithQueryClient(<ChangesPanel />);
  expect(await screen.findByText('No se pudo cargar el historial de cambios.')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect(await screen.findByText('Todavía no hay cambios registrados.')).toBeVisible();
});

it('ordena el historial de cambios por motivo y por fecha de vigencia', async () => {
  mockHistory({
    ...history,
    changes: [
      {
        id: 'c1',
        type: 'upgrade',
        planName: 'Ampliado',
        effectiveAt: '2030-11-11T12:00:00Z',
        createdAt: '2030-11-10T12:00:00Z',
        adminName: 'Ana Pérez',
        reason: 'Pedido del cliente',
      },
      {
        id: 'c2',
        type: 'cancellation',
        planName: 'Inicial',
        effectiveAt: '2030-12-01T12:00:00Z',
        createdAt: '2030-11-20T12:00:00Z',
        adminName: 'Luis Gil',
        reason: null,
      },
    ],
  });
  renderWithQueryClient(<ChangesPanel />);
  await user.click(await screen.findByRole('button', { name: 'Motivo' }));
  expect(screen.getByRole('columnheader', { name: /Motivo/ })).toHaveAttribute(
    'aria-sort',
    'ascending',
  );
  // Sin motivo va al final; el que tiene motivo queda primero.
  expect(screen.getAllByRole('row')[1]).toHaveTextContent('Pedido del cliente');

  await user.click(screen.getByRole('button', { name: 'Rige desde' }));
  expect(screen.getAllByRole('row')[1]).toHaveTextContent('Ampliado');
  await user.click(screen.getByRole('button', { name: 'Rige desde' }));
  expect(screen.getAllByRole('row')[1]).toHaveTextContent('Cancelación');
});
