import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError, apiGet, apiPatch, apiPost } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import { ShiftEditor, type ShiftEditorTarget } from './shift-form-dialog';

jest.mock('@/lib/api-client', () => ({
  ApiError: class ApiError extends Error {
    status?: number;
    body: unknown;
    constructor(message: string, status?: number, body?: unknown) {
      super(message);
      this.status = status;
      this.body = body;
    }
  },
  apiGet: jest.fn(),
  apiPost: jest.fn(),
  apiPatch: jest.fn(),
}));

const timezone = 'America/Argentina/Buenos_Aires';
const site = { id: 'site-1', name: 'Predio A', status: 'active', company: { timezone } };
const nightly = {
  id: 'round-1',
  name: 'Perimetral',
  status: 'active',
  currentVersion: { windowStartLocal: '22:00', windowEndLocal: '06:00', frequencyMinutes: 120 },
};

const listRow = (overrides: Record<string, unknown> = {}) => ({
  id: 'shift-1',
  siteId: 'site-1',
  startsAt: '2030-10-14T23:00:00.000Z',
  endsAt: '2030-10-15T11:00:00.000Z',
  serviceDate: '2030-10-14T00:00:00.000Z',
  status: 'scheduled',
  site,
  assignments: [
    { guard: { id: 'guard-1', firstName: 'Pedro', lastName: 'Díaz', status: 'active' } },
  ],
  rounds: [{ roundId: nightly.id, round: nightly }],
  ...overrides,
});

const personnel = (overrides: Record<string, unknown>) => ({
  id: 'guard-x',
  firstName: 'Lucía',
  lastName: 'Ruiz',
  email: 'lucia@example.invalid',
  phone: null,
  employeeNumber: null,
  role: 'guard',
  status: 'active',
  invitationStatus: null,
  ...overrides,
});

function mockApi({
  shift = listRow(),
  shiftError = false,
  rounds = [nightly] as unknown[],
  neighbours = [] as unknown[],
  guards = [] as unknown[],
} = {}) {
  jest.mocked(apiGet).mockImplementation((path: string) => {
    if (path.startsWith('/turnos/'))
      return shiftError
        ? Promise.reject(new ApiError('HTTP 500', 500))
        : Promise.resolve(shift as never);
    if (path.startsWith('/turnos?'))
      return Promise.resolve({ items: neighbours, total: neighbours.length } as never);
    if (path.startsWith('/predios?')) return Promise.resolve([site] as never);
    if (path.startsWith('/predios/site-1/rondas')) return Promise.resolve(rounds as never);
    if (path.startsWith('/usuarios'))
      return Promise.resolve({
        items: guards,
        pagina: 1,
        total: guards.length,
        paginas: 1,
        resumen: {
          active: guards.length,
          invitation_pending: 0,
          invitation_failed: 0,
          deactivated: 0,
        },
      } as never);
    return Promise.resolve([] as never);
  });
}

function renderEditor(target: ShiftEditorTarget | null) {
  const onClose = jest.fn();
  const onSaved = jest.fn();
  renderWithQueryClient(<ShiftEditor target={target} onClose={onClose} onSaved={onSaved} />);
  return { onClose, onSaved };
}

const newShift = { siteId: 'site-1', date: '2030-10-14' };

const saveButton = () => screen.getByRole('button', { name: 'Guardar turno' });

function formOf(button: HTMLElement) {
  const form = button.closest('form');
  if (!form) throw new Error('El botón no está dentro de un formulario');
  return form;
}

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(apiPost).mockResolvedValue({ id: 'created' });
  jest.mocked(apiPatch).mockResolvedValue({ id: 'shift-1' });
});

describe('ShiftEditor', () => {
  it('se cierra con Escape y con Cancelar', async () => {
    mockApi();
    const user = userEvent.setup();
    const { onClose } = renderEditor(newShift);
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('ofrece reintentar cuando no se pudo cargar el turno', async () => {
    mockApi({ shiftError: true });
    const user = userEvent.setup();
    renderEditor({ shiftId: 'shift-1' });
    expect(await screen.findByText('No se pudo cargar el turno.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => {
      expect(
        jest.mocked(apiGet).mock.calls.filter(([path]) => path.startsWith('/turnos/shift-1')),
      ).toHaveLength(2);
    });
  });

  it('pide elegir un predio antes de guardar', async () => {
    mockApi();
    renderEditor({ date: '2030-10-14' });
    fireEvent.submit(formOf(await screen.findByRole('button', { name: 'Guardar turno' })));
    expect(await screen.findByText('Seleccioná un predio.')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Predio del turno' })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(apiPost).not.toHaveBeenCalled();
  });

  it('exige al menos una ronda para guardar', async () => {
    mockApi();
    renderEditor(newShift);
    await screen.findByLabelText('Perimetral');
    fireEvent.submit(formOf(saveButton()));
    await waitFor(() => {
      expect(screen.getByRole('group', { name: 'Rondas del predio' })).toHaveAttribute(
        'aria-invalid',
        'true',
      );
    });
    expect(apiPost).not.toHaveBeenCalled();
  });

  it('marca y desmarca una ronda', async () => {
    mockApi();
    const user = userEvent.setup();
    renderEditor(newShift);
    const checkbox = await screen.findByLabelText('Perimetral');
    await user.click(checkbox);
    expect(checkbox).toBeChecked();
    await user.click(checkbox);
    expect(checkbox).not.toBeChecked();
  });

  it('no guarda un turno que termina antes de empezar y marca el campo del fin', async () => {
    mockApi();
    const user = userEvent.setup();
    renderEditor(newShift);
    await user.click(await screen.findByLabelText('Perimetral'));
    fireEvent.change(screen.getByLabelText('Hora de fin (24 h)'), { target: { value: '06:00' } });
    fireEvent.submit(formOf(saveButton()));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'El turno debe durar de 1 a 24 horas.',
    );
    expect(screen.getByLabelText('Fecha de fin')).toHaveAttribute(
      'aria-describedby',
      'shift-end-error',
    );
    expect(apiPost).not.toHaveBeenCalled();
  });

  it('al cambiar el día de inicio mueve el de fin solo si venían iguales', async () => {
    mockApi();
    renderEditor(newShift);
    await screen.findByLabelText('Perimetral');
    fireEvent.change(screen.getByLabelText('Fecha de inicio'), {
      target: { value: '2030-10-13' },
    });
    expect(screen.getByLabelText('Fecha de fin')).toHaveValue('2030-10-13');
    fireEvent.change(screen.getByLabelText('Fecha de fin'), { target: { value: '2030-10-15' } });
    fireEvent.change(screen.getByLabelText('Fecha de inicio'), {
      target: { value: '2030-10-12' },
    });
    expect(screen.getByLabelText('Fecha de fin')).toHaveValue('2030-10-15');
  });

  it('guarda los cambios de un turno existente con PATCH y avisa', async () => {
    mockApi();
    const user = userEvent.setup();
    const { onSaved } = renderEditor({ shiftId: 'shift-1' });
    await user.click(await screen.findByRole('button', { name: 'Guardar turno' }));
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledWith('Turno actualizado.');
    });
    expect(apiPatch).toHaveBeenCalledWith(
      '/turnos/shift-1',
      expect.objectContaining({ siteId: 'site-1', guardId: 'guard-1', roundIds: ['round-1'] }),
      expect.anything(),
      expect.anything(),
    );
  });

  it('muestra como "dada de baja" una ronda que el turno ya tenía', async () => {
    mockApi({ rounds: [{ ...nightly, status: 'inactive' }] });
    renderEditor({ shiftId: 'shift-1' });
    expect(await screen.findByLabelText(/Perimetral/)).toBeChecked();
    expect(screen.getByText('(dada de baja)')).toBeInTheDocument();
  });

  it.each([
    [
      { code: 'SHIFT_OVERLAP', shift: { site: { name: 'Predio B' } } },
      'El vigilador ya tiene un turno superpuesto. Turno en conflicto: Predio B.',
    ],
    [
      { code: 'SHIFT_OVERLAP' },
      'El vigilador ya tiene un turno superpuesto. Turno en conflicto: otro turno del vigilador.',
    ],
    [
      { code: 'SHIFT_STARTED' },
      'Solo se puede reasignar este turno porque ya pasó la hora de inicio.',
    ],
    [{ message: 'Ese turno ya existe' }, 'Ese turno ya existe'],
    [{}, 'No se pudo guardar el turno.'],
  ])('muestra el error de la API al crear el turno (%o)', async (body, text) => {
    mockApi();
    jest.mocked(apiPost).mockRejectedValueOnce(new ApiError('HTTP 409', 409, body));
    const user = userEvent.setup();
    const { onSaved } = renderEditor(newShift);
    await user.click(await screen.findByLabelText('Perimetral'));
    await user.click(saveButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('avisa la superposición solo con vecinos que comparten ronda y sin vigilador', async () => {
    const neighbours = [
      listRow({
        id: 'other-1',
        startsAt: '2030-10-14T12:00:00.000Z',
        endsAt: '2030-10-14T20:00:00.000Z',
        rounds: [],
      }),
      listRow({
        id: 'other-2',
        startsAt: '2030-10-14T12:00:00.000Z',
        endsAt: '2030-10-14T20:00:00.000Z',
        assignments: [{ guard: null }],
      }),
    ];
    mockApi({ neighbours });
    const user = userEvent.setup();
    renderEditor(newShift);
    await user.click(await screen.findByLabelText('Perimetral'));
    const warning = await screen.findByText(/Se superpone con el turno de/);
    expect(warning).toHaveTextContent('Sin vigilador');
    expect(warning).not.toHaveTextContent('Pedro Díaz');
  });

  it('ofrece solo vigiladores activos o con invitación pendiente, marcando la pendiente', async () => {
    mockApi({
      guards: [
        personnel({ id: 'g-active', firstName: 'Lucía', lastName: 'Ruiz', status: 'active' }),
        personnel({
          id: 'g-pending',
          firstName: 'Mario',
          lastName: 'Gil',
          status: 'invitation_pending',
        }),
        personnel({ id: 'g-off', firstName: 'Oscar', lastName: 'Paz', status: 'deactivated' }),
      ],
    });
    renderEditor(newShift);
    expect(
      await screen.findByRole('option', { name: 'Mario Gil · invitación pendiente' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Lucía Ruiz' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Oscar/ })).not.toBeInTheDocument();
  });

  it('separa las ventanas esperadas de las rondas que no tienen ninguna en el turno', async () => {
    const day = {
      id: 'round-day',
      name: 'Diurna',
      status: 'active',
      currentVersion: { windowStartLocal: '06:00', windowEndLocal: '22:00', frequencyMinutes: 120 },
    };
    const unversioned = {
      id: 'round-new',
      name: 'Sin versión',
      status: 'active',
      currentVersion: null,
    };
    mockApi({ rounds: [day, nightly, unversioned] });
    const user = userEvent.setup();
    renderEditor(newShift);
    await user.click(await screen.findByLabelText('Diurna'));
    await user.click(screen.getByLabelText('Perimetral'));
    await user.click(screen.getByLabelText('Sin versión'));
    expect(
      await screen.findByText(/Sin ventanas en este horario: Perimetral\./),
    ).toBeInTheDocument();
    expect(screen.getByText(/No se va a pedir en este turno/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Ventanas esperadas: [1-9]/ })).toBeInTheDocument();
  });
});
