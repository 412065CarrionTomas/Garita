import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UserEvent } from '@testing-library/user-event';
import type * as ApiClient from '@/lib/api-client';
import { ApiError, apiGet, apiPost } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import { row, shiftRow } from '@/test/supervision-fixtures';
import { mockSupervisionApi } from '@/test/supervision-api';
import { ReassignDialog } from './reassign-dialog';

let user: UserEvent;

jest.mock('@/lib/api-client', () => ({
  ...jest.requireActual<typeof ApiClient>('@/lib/api-client'),
  apiGet: jest.fn(),
  apiPost: jest.fn(),
}));

beforeEach(() => {
  user = userEvent.setup();
  jest.clearAllMocks();
  // Un error o una respuesta pendiente de un test no debe llegar al siguiente.
  jest.mocked(apiPost).mockReset();
  mockSupervisionApi();
});

function renderReassign(onOpenChange = jest.fn()) {
  return renderWithQueryClient(
    <ReassignDialog
      shiftId="s1"
      endsAt={row.endsAt}
      minutesToSignal={null}
      covering={false}
      open
      onOpenChange={onOpenChange}
    />,
  );
}

const START_LABEL = 'Inicio del reemplazo (opcional: ahora)';

/** Valor de datetime-local para ese instante UTC, en la zona del entorno: el test no depende de TZ. */
function localInput(utcIso: string) {
  const at = new Date(utcIso);
  return new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

/** Turno con las rondas dadas: el diálogo calcula si el reemplazo entra a mitad de una vuelta. */
function withShiftRounds(rounds: unknown[]) {
  mockSupervisionApi({ shiftRounds: rounds });
}

const HOURLY_ROUND = {
  windowStartLocal: '00:00',
  windowEndLocal: '00:00',
  frequencyMinutes: 60,
};

it('valida el horario, mantiene el foco en el diálogo y permite cancelar con Escape', async () => {
  const onOpenChange = jest.fn();
  renderReassign(onOpenChange);
  const guard = await screen.findByLabelText('Vigilador');
  await waitFor(() => {
    expect(guard).toBeEnabled();
  });
  guard.focus();
  expect(guard).toHaveFocus();
  await user.selectOptions(guard, 'u2');
  await user.tab();
  const start = screen.getByLabelText(START_LABEL);
  expect(start).toHaveFocus();
  fireEvent.change(start, { target: { value: localInput('2030-01-02T09:00:00Z') } });
  expect(start).toHaveAttribute('aria-invalid', 'true');
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Elegí una hora entre ahora y el fin del turno.',
  );
  expect(screen.getByRole('button', { name: 'Reasignar' })).toBeDisabled();
  await user.keyboard('{Escape}');
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

it('muestra el motivo de la carrera y conserva el formulario', async () => {
  jest
    .mocked(apiPost)
    .mockRejectedValueOnce(
      new ApiError('conflicto', 409, { message: 'El vigilador acaba de iniciar el turno' }),
    );
  renderReassign();
  await screen.findByRole('option', { name: 'Juan Pérez' });
  await user.selectOptions(await screen.findByLabelText('Vigilador'), 'u2');
  await user.click(screen.getByRole('button', { name: 'Reasignar' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'El vigilador acaba de iniciar el turno',
  );
  expect(screen.getByRole('dialog')).toBeInTheDocument();
});

it('muestra la advertencia del servidor después de confirmar y evita otro envío', async () => {
  jest
    .mocked(apiPost)
    .mockResolvedValueOnce({ shiftId: 's1', assignmentId: 'a2', warning: 'replacement_late' });
  renderReassign();
  await screen.findByRole('option', { name: 'Juan Pérez' });
  await user.selectOptions(await screen.findByLabelText('Vigilador'), 'u2');
  await user.click(screen.getByRole('button', { name: 'Reasignar' }));
  expect(await screen.findByText(/Turno reasignado/)).toHaveTextContent('podría no llegar');
  expect(screen.queryByText(/Podés confirmar igual/)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Cerrar' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Reasignar' })).toBeDisabled();
});

it('avisa antes de confirmar que el reemplazo entra a mitad de una vuelta', async () => {
  withShiftRounds([{ roundId: 'r1', round: { name: 'Perímetro', currentVersion: HOURLY_ROUND } }]);
  renderReassign();
  await screen.findByRole('option', { name: 'Juan Pérez' });
  fireEvent.change(screen.getByLabelText(START_LABEL), {
    target: { value: localInput('2030-01-01T15:20:00Z') },
  });
  const notice = await screen.findByText(/entra a mitad de la vuelta/);
  expect(notice).toHaveTextContent(/vuelta \d\d:00–\d\d:00 de Perímetro: va a tener 40 minutos/);
  expect(notice).toHaveTextContent('podés validar la vuelta desde la revisión');
  expect(notice).toHaveTextContent('Podés confirmar igual');
});

it('después de confirmar muestra solo los avisos que devolvió la API', async () => {
  withShiftRounds([{ roundId: 'r1', round: { name: 'Perímetro', currentVersion: HOURLY_ROUND } }]);
  // La API ya no ve la vuelta partida (por ejemplo, porque pasó el minuto): solo el aviso de demora.
  jest.mocked(apiPost).mockResolvedValueOnce({
    shiftId: 's1',
    assignmentId: 'a2',
    warning: 'replacement_late',
  });
  renderReassign();
  const start = screen.getByLabelText(START_LABEL);
  fireEvent.change(start, { target: { value: localInput('2030-01-01T15:20:00Z') } });
  await screen.findByText(/entra a mitad de la vuelta/);
  await user.selectOptions(await screen.findByLabelText('Vigilador'), 'u2');
  await user.click(screen.getByRole('button', { name: 'Reasignar' }));
  expect(await screen.findByText(/Turno reasignado/)).toHaveTextContent(
    'El reemplazo podría no llegar',
  );
  expect(screen.queryByText(/entra a mitad de la vuelta/)).not.toBeInTheDocument();
  expect(start).toBeDisabled();
});

it('muestra el aviso de vuelta empezada que devuelve la API al reasignar', async () => {
  jest.mocked(apiPost).mockResolvedValueOnce({
    shiftId: 's1',
    assignmentId: 'a2',
    midWindow: { roundName: 'Perímetro', label: '10:00–11:00', minutesLeft: 40 },
  });
  renderReassign();
  await screen.findByRole('option', { name: 'Juan Pérez' });
  await user.selectOptions(await screen.findByLabelText('Vigilador'), 'u2');
  await user.click(screen.getByRole('button', { name: 'Reasignar' }));
  expect(await screen.findByText(/Turno reasignado/)).toHaveTextContent(
    'El reemplazo entra a mitad de la vuelta 10:00–11:00 de Perímetro: va a tener 40 minutos.',
  );
  expect(screen.getByRole('button', { name: 'Reasignar' })).toBeDisabled();
});

describe('reasignar turno', () => {
  it('si el servidor no dice por qué falló, muestra un aviso genérico', async () => {
    jest.mocked(apiPost).mockRejectedValueOnce(new Error('se cortó'));
    renderReassign();
    await screen.findByRole('option', { name: 'Juan Pérez' });
    await user.selectOptions(await screen.findByLabelText('Vigilador'), 'u2');
    await user.click(screen.getByRole('button', { name: 'Reasignar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No pudimos reasignar el turno. Volvé a intentar.',
    );
  });

  it('no envía un horario que ya pasó, aunque se fuerce el envío', async () => {
    renderReassign();
    await screen.findByRole('option', { name: 'Juan Pérez' });
    const start = screen.getByLabelText(START_LABEL);
    fireEvent.change(start, { target: { value: '2000-01-01T10:00' } });
    expect(start).toHaveAttribute('aria-invalid', 'true');
    const form = screen.getByRole('button', { name: 'Reasignar' }).closest('form');
    if (!form) throw new Error('Falta el formulario');
    fireEvent.submit(form);
    expect(apiPost).not.toHaveBeenCalled();
    // El aviso del campo y el del formulario pueden mostrarse a la vez; con que aparezca alcanza.
    expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);
  });

  it('si la hora elegida vence con el diálogo abierto, no envía al confirmar', async () => {
    const opened = new Date(2030, 0, 1, 12, 0).getTime();
    let now = opened;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      renderReassign();
      await screen.findByRole('option', { name: 'Juan Pérez' });
      // Hora futura cuando se abrió el diálogo, pasada cuando se confirma.
      fireEvent.change(screen.getByLabelText(START_LABEL), {
        target: { value: '2030-01-01T12:30' },
      });
      expect(screen.getByLabelText(START_LABEL)).toHaveAttribute('aria-invalid', 'false');
      // Cambiar la hora limpia el vigilador: se elige después, con la lista ya recargada.
      await screen.findByRole('option', { name: 'Juan Pérez' });
      await user.selectOptions(screen.getByLabelText('Vigilador'), 'u2');
      now = new Date(2030, 0, 1, 12, 31).getTime();
      await user.click(screen.getByRole('button', { name: 'Reasignar' }));
      expect(apiPost).not.toHaveBeenCalled();
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Elegí una hora entre ahora y el fin del turno.',
      );
    } finally {
      clock.mockRestore();
    }
  });

  it('sin vigiladores disponibles para el horario lo dice y no deja confirmar', async () => {
    jest
      .mocked(apiGet)
      .mockImplementation((path) =>
        Promise.resolve((path.includes('/reemplazos') ? [] : shiftRow()) as never),
      );
    renderReassign();
    expect(
      await screen.findByText('No hay vigiladores disponibles para ese horario.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reasignar' })).toBeDisabled();
  });

  it('una ronda sin versión vigente no impide calcular la vuelta de las demás', async () => {
    withShiftRounds([
      { roundId: 'r1', round: { name: 'Perímetro', currentVersion: null } },
      { roundId: 'r2', round: { name: 'Ronda 2', currentVersion: HOURLY_ROUND } },
    ]);
    renderReassign();
    await screen.findByRole('option', { name: 'Juan Pérez' });
    fireEvent.change(screen.getByLabelText(START_LABEL), {
      target: { value: localInput('2030-01-01T15:20:00Z') },
    });
    expect(await screen.findByText(/entra a mitad de la vuelta .* de Ronda 2/)).toBeInTheDocument();
    expect(screen.queryByText(/de Perímetro/)).not.toBeInTheDocument();
  });

  it('si no carga los vigiladores disponibles, deja reintentar', async () => {
    let failing = true;
    jest
      .mocked(apiGet)
      .mockImplementation((path) =>
        path.includes('/reemplazos') && failing
          ? Promise.reject(new ApiError('caído', 500))
          : Promise.resolve(
              (path.includes('/reemplazos')
                ? [{ id: 'u2', firstName: 'Juan', lastName: 'Pérez' }]
                : shiftRow()) as never,
            ),
      );
    renderReassign();
    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos cargar los reemplazos.');
    failing = false;
    await user.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByRole('option', { name: 'Juan Pérez' })).toBeInTheDocument();
  });

  it('Cancelar cierra el diálogo sin reasignar', async () => {
    const onOpenChange = jest.fn();
    renderReassign(onOpenChange);
    await user.click(await screen.findByRole('button', { name: 'Cancelar' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(apiPost).not.toHaveBeenCalled();
  });
});
