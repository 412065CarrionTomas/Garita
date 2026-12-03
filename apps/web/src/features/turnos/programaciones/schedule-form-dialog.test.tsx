import { configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SchedulePreview, ShiftScheduleListItem } from '@garita/shared';
import { ApiError, apiGet, apiPatch, apiPost } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import { ScheduleFormDialog, SchedulePreviewTable } from './schedule-form-dialog';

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

// La vista previa se pide con un debounce de 400 ms: los waits necesitan más margen que el de 1 s.
configure({ asyncUtilTimeout: 3000 });

const timezone = 'America/Argentina/Buenos_Aires';
const site = { id: 'site', name: 'Depósito', company: { timezone } };
const round = {
  id: 'round',
  name: 'Perimetral',
  status: 'active',
  currentVersion: { windowStartLocal: '22:00', windowEndLocal: '06:00', frequencyMinutes: 120 },
};
const guard = { id: 'guard', firstName: 'Pedro', lastName: 'Díaz', status: 'active' };
const slot = { startsAt: '2030-10-07T01:00:00Z', endsAt: '2030-10-07T09:00:00Z' };
const conflict = {
  shiftId: 'other',
  startsAt: '2030-10-07T00:00:00Z',
  endsAt: '2030-10-07T08:00:00Z',
};

const previewOk: SchedulePreview = {
  timezone,
  invitationPending: false,
  shifts: [{ serviceDate: '2030-10-07', ...slot, conflicts: [] }],
  skippedDates: [],
  roundsWithoutWindows: [],
  uncoveredWindows: [],
};

const saved = {
  schedule: { id: 'schedule' },
  generated: ['new'],
  replaced: [],
  conserved: [],
  conflicts: [],
};

const editing = {
  id: 'schedule',
  siteId: 'site',
  guardId: 'guard',
  roundIds: ['round'],
  weekdays: [1, 3, 5],
  startTime: '22:00',
  endTime: '06:00',
  startDate: '2030-10-05',
  endDate: '2030-10-30',
  status: 'active',
  siteName: 'Depósito',
  guardName: 'Pedro Díaz',
  roundNames: ['Perimetral'],
  daysToEnd: 6,
  upcomingCount: 9,
  modifiedCount: 2,
} satisfies ShiftScheduleListItem;

/** Respuestas de la API: las consultas de opciones y, en el POST, la vista previa o el guardado. */
function mockApi({
  rounds = [round] as unknown[],
  guards = [guard] as unknown[],
  guardsError = false,
} = {}) {
  jest.mocked(apiGet).mockImplementation((path: string) => {
    if (path.startsWith('/predios?')) return Promise.resolve([site] as never);
    if (path.includes('/rondas')) return Promise.resolve(rounds as never);
    if (path.startsWith('/usuarios'))
      return guardsError
        ? Promise.reject(new ApiError('HTTP 500', 500))
        : Promise.resolve({ items: guards, paginas: 1 } as never);
    return Promise.resolve([] as never);
  });
  jest
    .mocked(apiPost)
    .mockImplementation((path: string) =>
      Promise.resolve((path.includes('previsualizar') ? previewOk : saved) as never),
    );
}

function renderDialog(editingItem: ShiftScheduleListItem | null = null) {
  const onClose = jest.fn();
  const onSaved = jest.fn();
  renderWithQueryClient(
    <ScheduleFormDialog open editing={editingItem} onClose={onClose} onSaved={onSaved} />,
  );
  return { onClose, onSaved };
}

/** Elige el predio cuando ya llegó la lista de predios. */
async function pickSite(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole('option', { name: 'Depósito' });
  await user.selectOptions(screen.getByLabelText('Predio'), 'site');
}

/** Completa un alta válida; la vista previa se pide sola al terminar. */
async function fillNewSchedule(user: ReturnType<typeof userEvent.setup>) {
  await pickSite(user);
  await screen.findByRole('option', { name: 'Pedro Díaz' });
  await user.selectOptions(screen.getByLabelText('Vigilador'), 'guard');
  await user.click(screen.getByRole('checkbox', { name: 'Lunes' }));
  fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2030-10-07' } });
  fireEvent.change(screen.getByLabelText('Hasta (incluido)'), {
    target: { value: '2030-10-20' },
  });
  await user.click(await screen.findByRole('checkbox', { name: 'Perimetral' }));
}

function formOf(element: HTMLElement) {
  const form = element.closest('form');
  if (!form) throw new Error('El elemento no está dentro de un formulario');
  return form;
}

const callsTo = (fragment: string) =>
  jest.mocked(apiGet).mock.calls.filter(([path]) => path.includes(fragment)).length;
const previewCalls = () =>
  jest.mocked(apiPost).mock.calls.filter(([path]) => path.includes('previsualizar')).length;

beforeEach(() => {
  jest.resetAllMocks();
  // Los checkbox de Radix miden su tamaño; jsdom no trae ResizeObserver.
  globalThis.ResizeObserver = jest.fn().mockImplementation(() => ({
    observe: jest.fn(),
    unobserve: jest.fn(),
    disconnect: jest.fn(),
  }));
  mockApi();
  jest.mocked(apiPatch).mockResolvedValue(saved);
});

describe('ScheduleFormDialog', () => {
  it('guarda una programación nueva con la vista previa confirmada', async () => {
    const user = userEvent.setup();
    const { onSaved } = renderDialog();
    await fillNewSchedule(user);
    const confirm = screen.getByRole('button', { name: 'Confirmar programación' });
    await waitFor(() => {
      expect(confirm).toBeEnabled();
    });
    await user.click(confirm);
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledTimes(1);
    });
    // React Query agrega argumentos de contexto (el tercero es undefined): se fija el resultado y el resto.
    expect(onSaved).toHaveBeenCalledWith(saved, expect.anything(), undefined, expect.anything());
    expect(apiPost).toHaveBeenLastCalledWith(
      '/programaciones-turnos',
      expect.objectContaining({ siteId: 'site', guardId: 'guard', roundIds: ['round'] }),
      expect.anything(),
      expect.anything(),
    );
  });

  it('no permite confirmar una programación nueva que no genera turnos', async () => {
    jest
      .mocked(apiPost)
      .mockImplementation((path: string) =>
        Promise.resolve(
          (path.includes('previsualizar') ? { ...previewOk, shifts: [] } : saved) as never,
        ),
      );
    const user = userEvent.setup();
    renderDialog();
    await fillNewSchedule(user);
    await waitFor(() => {
      expect(previewCalls()).toBeGreaterThan(0);
    });
    expect(await screen.findByRole('button', { name: 'Confirmar programación' })).toBeDisabled();
  });

  it('no guarda al enviar el formulario mientras no hay vista previa', () => {
    renderDialog();
    fireEvent.submit(formOf(screen.getByRole('button', { name: 'Confirmar programación' })));
    expect(apiPost).not.toHaveBeenCalledWith(
      '/programaciones-turnos',
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
  });

  it('vuelve a pedir la vista previa si el guardado indica que los turnos cambiaron', async () => {
    const user = userEvent.setup();
    renderDialog();
    await fillNewSchedule(user);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Confirmar programación' })).toBeEnabled();
    });
    const before = previewCalls();
    jest
      .mocked(apiPost)
      .mockImplementation((path: string) =>
        path.includes('previsualizar')
          ? Promise.resolve(previewOk as never)
          : Promise.reject(new ApiError('HTTP 409', 409, { code: 'SCHEDULE_CHANGED' })),
      );
    await user.click(screen.getByRole('button', { name: 'Confirmar programación' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await waitFor(() => {
      expect(previewCalls()).toBeGreaterThan(before);
    });
  });

  it('muestra el error del guardado en un aviso', async () => {
    const user = userEvent.setup();
    renderDialog();
    await fillNewSchedule(user);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Confirmar programación' })).toBeEnabled();
    });
    jest
      .mocked(apiPost)
      .mockImplementation((path: string) =>
        path.includes('previsualizar')
          ? Promise.resolve(previewOk as never)
          : Promise.reject(new Error('La fecha ya pasó')),
      );
    await user.click(screen.getByRole('button', { name: 'Confirmar programación' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('La fecha ya pasó');
  });

  it('recalcula las rondas cuando la API rechaza la vista previa por desalineación', async () => {
    jest.mocked(apiPost).mockImplementation(() =>
      Promise.reject(
        new ApiError('HTTP 400', 400, {
          code: 'SHIFT_MISALIGNED_WITH_ROUND',
          message: 'El turno corta una vuelta',
          misaligned: [
            {
              roundId: 'round',
              roundName: 'Perimetral',
              border: 'start',
              label: '22:00–00:00',
              previousBorderUtc: '2030-10-07T01:00:00.000Z',
              nextBorderUtc: '2030-10-07T03:00:00.000Z',
            },
          ],
        }),
      ),
    );
    const user = userEvent.setup();
    renderDialog();
    await fillNewSchedule(user);
    await waitFor(() => {
      expect(previewCalls()).toBeGreaterThan(0);
      expect(callsTo('/rondas')).toBeGreaterThanOrEqual(2);
    });
  });

  it('elige la hora de fin que propone la alerta de desalineación', async () => {
    const user = userEvent.setup();
    renderDialog();
    await pickSite(user);
    await user.click(await screen.findByRole('checkbox', { name: 'Perimetral' }));
    fireEvent.change(screen.getByLabelText('Hora de fin'), { target: { value: '03:00' } });
    const alert = (await screen.findByText(/El turno corta la vuelta 02:00–04:00/)).closest(
      '[role="alert"]',
    );
    if (!(alert instanceof HTMLElement)) throw new Error('Falta la alerta de desalineación');
    await user.click(
      within(alert).getByRole('button', {
        name: 'Terminar el turno a las 02:00 (ronda Perimetral)',
      }),
    );
    expect(screen.getByLabelText('Hora de fin')).toHaveValue('02:00');
  });

  it('marca y desmarca una ronda', async () => {
    const user = userEvent.setup();
    renderDialog();
    await pickSite(user);
    const checkbox = await screen.findByRole('checkbox', { name: 'Perimetral' });
    await user.click(checkbox);
    expect(checkbox).toBeChecked();
    await user.click(checkbox);
    expect(checkbox).not.toBeChecked();
  });

  it('muestra como dada de baja una ronda que la programación ya tenía', async () => {
    mockApi({
      rounds: [round, { id: 'old', name: 'Vieja', status: 'inactive', currentVersion: null }],
    });
    renderDialog({ ...editing, roundIds: ['round', 'old'] });
    expect(await screen.findByRole('checkbox', { name: 'Vieja' })).toBeChecked();
    expect(screen.getByText('(dada de baja)')).toBeInTheDocument();
  });

  it('marca como pendiente a un vigilador con invitación pendiente', async () => {
    mockApi({
      guards: [{ id: 'guard-2', firstName: 'Ana', lastName: 'Paz', status: 'invitation_pending' }],
    });
    renderDialog();
    expect(
      await screen.findByRole('option', { name: 'Ana Paz (invitación pendiente)' }),
    ).toBeInTheDocument();
  });

  it('reintenta las opciones con error y recarga las rondas si ya hay predio', async () => {
    mockApi({ guardsError: true });
    const user = userEvent.setup();
    renderDialog(editing);
    expect(
      await screen.findByText('No se pudieron cargar las opciones del formulario.'),
    ).toBeInTheDocument();
    const guardsBefore = callsTo('/usuarios');
    const roundsBefore = callsTo('/rondas');
    await user.click(screen.getByRole('button', { name: 'Reintentar opciones' }));
    await waitFor(() => {
      expect(callsTo('/usuarios')).toBeGreaterThan(guardsBefore);
      expect(callsTo('/rondas')).toBeGreaterThan(roundsBefore);
    });
  });

  it('reintenta sin predio elegido sin pedir rondas', async () => {
    mockApi({ guardsError: true });
    const user = userEvent.setup();
    renderDialog();
    await user.click(await screen.findByRole('button', { name: 'Reintentar opciones' }));
    await waitFor(() => {
      expect(callsTo('/usuarios')).toBeGreaterThan(1);
    });
    expect(callsTo('/rondas')).toBe(0);
  });
  it('modifica una programación existente con PATCH y no crea otra', async () => {
    const user = userEvent.setup();
    const { onSaved } = renderDialog(editing);
    const confirm = await screen.findByRole('button', { name: 'Confirmar modificación' });
    await waitFor(() => {
      expect(confirm).toBeEnabled();
    });
    await user.click(confirm);
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledTimes(1);
    });
    expect(apiPatch).toHaveBeenCalledWith(
      '/programaciones-turnos/schedule',
      expect.objectContaining({ guardId: 'guard', roundIds: ['round'] }),
      expect.anything(),
      expect.anything(),
    );
    expect(apiPost).not.toHaveBeenCalledWith(
      '/programaciones-turnos',
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
  });
});

describe('SchedulePreviewTable', () => {
  const busy: SchedulePreview = {
    ...previewOk,
    shifts: [
      { serviceDate: '2030-10-07', ...slot, conflicts: [conflict] },
      { serviceDate: '2030-10-08', ...slot, conflicts: [conflict] },
    ],
    roundsWithoutWindows: ['ronda-sin-nombre'],
    uncoveredWindows: [
      {
        roundId: 'ronda-sin-nombre',
        startUtc: '2030-10-07T07:00:00Z',
        endUtc: '2030-10-07T10:00:00Z',
        label: '04:00–07:00',
      },
    ],
  };

  it('resume dos conflictos en plural y usa un nombre genérico para rondas desconocidas', () => {
    render(<SchedulePreviewTable preview={busy} />);
    expect(screen.getByText(/Conflicto: no se generarán 2 turnos/)).toBeInTheDocument();
    expect(screen.getByText(/Sin ventanas en este horario: Ronda\./)).toBeInTheDocument();
    expect(screen.getByText(/04:00–07:00 · Ronda/)).toBeInTheDocument();
  });

  it('explica que no queda otro día cuando la única fecha ya pasó', () => {
    render(
      <SchedulePreviewTable
        preview={{ ...previewOk, shifts: [], skippedDates: ['2030-10-04'] }}
        roundNames={new Map([['round', 'Perimetral']])}
      />,
    );
    expect(screen.getByText(/No queda ningún otro día para generar\./)).toBeInTheDocument();
  });
});
