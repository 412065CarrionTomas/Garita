import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import type { ShiftScheduleListItem } from '@garita/shared';
import { ApiError, apiGet, apiPatch, apiPost } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import { SchedulePreviewTable, WeekdaySelector } from './schedule-form-dialog';
import { numericPeriod, scheduleResultText } from './schedule-format';
import { SchedulesPage } from './schedules-page';

jest.mock('@/lib/api-client', () => ({
  apiGet: jest.fn(),
  apiPost: jest.fn(),
  apiPatch: jest.fn(),
  ApiError: class extends Error {},
}));
const schedule = {
  id: 'schedule',
  siteId: 'site',
  guardId: 'guard',
  roundIds: ['round'],
  weekdays: [1, 3, 5],
  startTime: '22:00',
  endTime: '06:00',
  startDate: '2030-10-05',
  endDate: '2030-10-30',
  status: 'active' as const,
  siteName: 'Depósito',
  guardName: 'Pedro Díaz',
  roundNames: ['Perimetral'],
  daysToEnd: 6,
  upcomingCount: 9,
  modifiedCount: 2,
};
const preview = {
  timezone: 'America/Argentina/Buenos_Aires',
  invitationPending: false,
  shifts: [
    {
      serviceDate: '2030-10-05',
      startsAt: '2030-10-06T01:00:00Z',
      endsAt: '2030-10-06T09:00:00Z',
      conflicts: [
        {
          shiftId: 'conflicting',
          startsAt: '2030-10-05T23:00:00Z',
          endsAt: '2030-10-06T11:00:00Z',
        },
      ],
    },
  ],
  skippedDates: ['2030-10-04'],
  roundsWithoutWindows: ['round'],
  uncoveredWindows: [
    {
      roundId: 'round',
      startUtc: '2030-10-06T07:00:00Z',
      endUtc: '2030-10-06T10:00:00Z',
      label: '04:00–07:00',
    },
  ],
};
const result = {
  schedule,
  generated: ['new'],
  replaced: ['old'],
  conserved: ['manual'],
  conflicts: [],
};
const site = {
  id: 'site',
  name: 'Depósito',
  company: { timezone: preview.timezone },
  status: 'active',
};
beforeEach(() => {
  jest.resetAllMocks();
  window.history.replaceState({}, '', '/programaciones-turnos');
  globalThis.ResizeObserver = jest.fn().mockImplementation(() => ({
    observe: jest.fn(),
    unobserve: jest.fn(),
    disconnect: jest.fn(),
  }));
  jest.mocked(apiGet).mockImplementation((path) => {
    if (path.startsWith('/programaciones-turnos'))
      return Promise.resolve({ items: [schedule], total: 1, pagina: 1, expiring: 1 } as never);
    if (path.startsWith('/predios?')) return Promise.resolve([site] as never);
    if (path.includes('/rondas'))
      return Promise.resolve([{ id: 'round', name: 'Perimetral', status: 'active' }] as never);
    if (path.startsWith('/usuarios'))
      return Promise.resolve({
        items: [{ id: 'guard', firstName: 'Pedro', lastName: 'Díaz', status: 'active' }],
        paginas: 1,
      } as never);
    return Promise.resolve([] as never);
  });
  jest.mocked(apiPost).mockResolvedValue(result);
  jest.mocked(apiPatch).mockResolvedValue(result);
});

async function openMenu(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    await screen.findByRole('button', { name: 'Acciones de la programación de Depósito' }),
  );
}

it('el selector anuncia días y selección, con Tab y Espacio', async () => {
  function Harness() {
    const [value, setValue] = useState<number[]>([]);
    return <WeekdaySelector value={value} onChange={setValue} />;
  }
  render(<Harness />);
  const user = userEvent.setup();
  await user.tab();
  expect(screen.getByRole('checkbox', { name: 'Lunes' })).toHaveFocus();
  await user.keyboard(' ');
  expect(screen.getByRole('checkbox', { name: 'Lunes' })).toBeChecked();
  expect(screen.getByRole('status')).toHaveTextContent('1 elegido');
  await user.keyboard(' ');
  expect(screen.getByRole('checkbox', { name: 'Lunes' })).not.toBeChecked();
});

it('resume la vista previa: conflictos primero y ventanas con el nombre de la ronda', () => {
  render(
    <SchedulePreviewTable preview={preview} roundNames={new Map([['round', 'Perimetral']])} />,
  );
  expect(screen.getByRole('status')).toHaveTextContent(
    '0 turnos a generar · 1 con conflicto · 1 ventanas sin cubrir',
  );
  expect(screen.getByText(/Conflicto: no se generará 1 turno/)).toBeInTheDocument();
  expect(screen.getByText(/el vigilador ya tiene un turno de/)).toBeInTheDocument();
  expect(screen.getByText(/ventanas que ningún turno cubre/)).toBeInTheDocument();
  expect(screen.getByText(/El turno de hoy no se genera/)).toBeInTheDocument();
  expect(screen.getByText(/Sin ventanas en este horario/)).toHaveTextContent('Perimetral');
  expect(screen.getByText(/04:00–07:00 · Perimetral/)).toBeInTheDocument();
});

it('informa los generados, afectados y conservados', () => {
  expect(scheduleResultText(result)).toContain('1 turnos generados, 1 afectados y 1 conservados');
});

it('escribe la vigencia en el ancho de la columna, con año solo si no es el actual', () => {
  expect(numericPeriod('2026-10-27', '2027-01-06', 2026)).toBe('27/10 – 6/1/27');
  expect(numericPeriod('2026-11-01', '2026-12-09', 2026)).toBe('1/11 – 9/12');
});

it('muestra la semana tipo, la vigencia y los turnos de cada programación', async () => {
  renderWithQueryClient(<SchedulesPage />);
  const table = await screen.findByRole('table', { name: 'Programaciones' });
  expect(within(table).getByText('Pedro Díaz')).toBeInTheDocument();
  expect(within(table).getByRole('img', { name: 'Lunes, Miércoles, Viernes' })).toBeVisible();
  expect(within(table).getByText('Vence en 6 días')).toBeInTheDocument();
  expect(within(table).getByText('9 próximos')).toBeInTheDocument();
  expect(within(table).getByText('2 editados a mano')).toBeInTheDocument();
  expect(within(table).getByTitle('Termina al día siguiente')).toBeInTheDocument();
});

it('filtra por vencer desde el resumen y guarda el filtro en la URL', async () => {
  renderWithQueryClient(<SchedulesPage />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: '1 por vencer en 14 días' }));
  expect(window.location.search).toContain('estado=por_vencer');
  await waitFor(() => {
    expect(apiGet).toHaveBeenCalledWith(
      '/programaciones-turnos?estado=por_vencer&pagina=1&porPagina=10',
      expect.anything(),
    );
  });
});

it('la búsqueda de la URL se recorta a 100 caracteres sin espacios en los extremos', async () => {
  window.history.replaceState({}, '', `/programaciones-turnos?q=%20${'c'.repeat(120)}`);
  renderWithQueryClient(<SchedulesPage />);
  await waitFor(() => {
    expect(apiGet).toHaveBeenCalledWith(
      `/programaciones-turnos?q=${'c'.repeat(100)}&pagina=1&porPagina=10`,
      expect.anything(),
    );
  });
});

it('abre el modal, calcula la vista previa sola, la invalida al cambiar datos y confirma', async () => {
  jest.mocked(apiPost).mockResolvedValue({
    ...preview,
    shifts: preview.shifts.map((shift) => ({ ...shift, conflicts: [] })),
  });
  renderWithQueryClient(<SchedulesPage />);
  const user = userEvent.setup();
  await openMenu(user);
  await user.click(screen.getByRole('menuitem', { name: 'Modificar' }));
  const panel = await screen.findByRole('dialog', { name: 'Modificar programación' });
  expect(within(panel).getByText(/Termina al día siguiente/)).toBeInTheDocument();
  expect(within(panel).queryByRole('button', { name: 'Previsualizar' })).not.toBeInTheDocument();
  const confirm = within(panel).getByRole('button', { name: 'Confirmar modificación' });
  await waitFor(() => {
    expect(confirm).toBeEnabled();
  });
  expect(apiPost).toHaveBeenCalledWith(
    '/programaciones-turnos/previsualizar?programacion=schedule',
    expect.objectContaining({ siteId: 'site' }),
    expect.anything(),
    expect.anything(),
    expect.objectContaining({ signal: expect.anything() as unknown }),
  );
  fireEvent.change(within(panel).getByLabelText('Hora de inicio'), {
    target: { value: '21:00' },
  });
  expect(confirm).toBeDisabled();
  await waitFor(() => {
    expect(apiPost).toHaveBeenLastCalledWith(
      '/programaciones-turnos/previsualizar?programacion=schedule',
      expect.objectContaining({ startTime: '21:00' }),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ signal: expect.anything() as unknown }),
    );
  });
  await waitFor(() => {
    expect(confirm).toBeEnabled();
  });
  jest.mocked(apiPatch).mockResolvedValue(result);
  await user.click(confirm);
  await waitFor(() => {
    expect(apiPatch).toHaveBeenCalledWith(
      '/programaciones-turnos/schedule',
      expect.objectContaining({ startTime: '21:00' }),
      expect.anything(),
      expect.anything(),
    );
  });
  expect(
    await screen.findByText(/1 turnos generados, 1 afectados y 1 conservados/),
  ).toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

it.each(['Extender', 'Cancelar programación'])(
  'confirma la acción %s desde el menú de la fila',
  async (name) => {
    renderWithQueryClient(<SchedulesPage />);
    const user = userEvent.setup();
    await openMenu(user);
    await user.click(screen.getByRole('menuitem', { name }));
    if (name === 'Extender')
      fireEvent.change(screen.getByLabelText('Nueva fecha final incluida'), {
        target: { value: '2030-11-06' },
      });
    await user.click(screen.getByRole('button', { name: 'Confirmar' }));
    await waitFor(() => {
      expect(apiPost).toHaveBeenCalledWith(
        `/programaciones-turnos/schedule/${name === 'Extender' ? 'extender' : 'cancelar'}`,
        name === 'Extender' ? { endDate: '2030-11-06' } : {},
        expect.anything(),
        expect.anything(),
      );
    });
  },
);

it('extender empieza el día siguiente al fin actual', async () => {
  renderWithQueryClient(<SchedulesPage />);
  const user = userEvent.setup();
  await openMenu(user);
  await user.click(screen.getByRole('menuitem', { name: 'Extender' }));
  expect(screen.getByLabelText('Nueva fecha final incluida')).toHaveAttribute('min', '2030-10-31');
  expect(screen.getByText(/Se agregan turnos desde el 31 oct/)).toBeInTheDocument();
});

it('con un horario que corta una vuelta no pide la vista previa y sugiere las horas válidas', async () => {
  const fallback = jest.mocked(apiGet).getMockImplementation();
  if (!fallback) throw new Error('Falta el mock de consultas');
  jest.mocked(apiGet).mockImplementation((path, schema) =>
    path.includes('/rondas')
      ? Promise.resolve([
          {
            id: 'round',
            name: 'Perimetral',
            status: 'active',
            currentVersion: {
              windowStartLocal: '22:00',
              windowEndLocal: '06:00',
              frequencyMinutes: 120,
            },
          },
        ] as never)
      : fallback(path, schema),
  );
  renderWithQueryClient(<SchedulesPage />);
  const user = userEvent.setup();
  await openMenu(user);
  await user.click(screen.getByRole('menuitem', { name: 'Modificar' }));
  const panel = await screen.findByRole('dialog', { name: 'Modificar programación' });
  fireEvent.change(within(panel).getByLabelText('Hora de inicio'), {
    target: { value: '23:00' },
  });
  expect(
    await within(panel).findByText('El turno corta la vuelta 22:00–00:00 de la ronda Perimetral.'),
  ).toBeInTheDocument();
  expect(within(panel).getByText('Corregí el horario para calcular los turnos.')).toBeVisible();
  expect(within(panel).getByRole('button', { name: 'Confirmar modificación' })).toBeDisabled();
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(apiPost).not.toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ startTime: '23:00' }),
    expect.anything(),
    expect.anything(),
    expect.anything(),
  );
  await user.click(
    within(panel).getByRole('button', { name: /^Empezar el turno a las 00:00 \(ronda / }),
  );
  expect(within(panel).getByLabelText('Hora de inicio')).toHaveValue('00:00');
  expect(within(panel).queryByText(/El turno corta la vuelta/)).not.toBeInTheDocument();
});

it('sin las rondas no pide la vista previa ni dice que está calculando', async () => {
  const fallback = jest.mocked(apiGet).getMockImplementation();
  if (!fallback) throw new Error('Falta el mock de consultas');
  jest
    .mocked(apiGet)
    .mockImplementation((path, schema) =>
      path.includes('/rondas') ? Promise.reject(new Error('Sin conexión')) : fallback(path, schema),
    );
  renderWithQueryClient(<SchedulesPage />);
  const user = userEvent.setup();
  await openMenu(user);
  await user.click(screen.getByRole('menuitem', { name: 'Modificar' }));
  const panel = await screen.findByRole('dialog', { name: 'Modificar programación' });
  expect(await within(panel).findByText(/No se pudieron cargar las rondas/)).toBeVisible();
  expect(within(panel).queryByText('Calculando los turnos…')).not.toBeInTheDocument();
  expect(apiPost).not.toHaveBeenCalled();
});

it('al extender una programación desalineada explica que hay que modificar el horario', async () => {
  jest.mocked(apiPost).mockRejectedValueOnce(
    Object.assign(new ApiError('desalineado'), {
      status: 400,
      body: {
        code: 'SHIFT_MISALIGNED_WITH_ROUND',
        message: 'El turno corta la vuelta 04:00–06:00 de la ronda Perimetral',
        misaligned: [
          {
            roundId: 'round',
            roundName: 'Perimetral',
            border: 'end',
            label: '04:00–06:00',
            previousBorderUtc: '2030-11-01T07:00:00.000Z',
            nextBorderUtc: '2030-11-01T09:00:00.000Z',
          },
        ],
      },
    }),
  );
  renderWithQueryClient(<SchedulesPage />);
  const user = userEvent.setup();
  await openMenu(user);
  await user.click(screen.getByRole('menuitem', { name: 'Extender' }));
  fireEvent.change(screen.getByLabelText('Nueva fecha final incluida'), {
    target: { value: '2030-11-06' },
  });
  await user.click(screen.getByRole('button', { name: 'Confirmar' }));
  expect(await screen.findByText(/modificá el horario antes de extenderla/)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Modificar programación' }));
  expect(await screen.findByRole('dialog', { name: 'Modificar programación' })).toBeVisible();
});

it('con las fechas al revés explica qué corregir en lugar de esperar la vista previa', async () => {
  renderWithQueryClient(<SchedulesPage />);
  const user = userEvent.setup();
  await openMenu(user);
  await user.click(screen.getByRole('menuitem', { name: 'Modificar' }));
  const panel = await screen.findByRole('dialog', { name: 'Modificar programación' });
  fireEvent.change(within(panel).getByLabelText('Hasta (incluido)'), {
    target: { value: '2030-10-01' },
  });
  expect(
    await within(panel).findByText('La fecha final debe ser posterior o igual a la inicial.'),
  ).toBeInTheDocument();
  expect(within(panel).getByRole('button', { name: 'Confirmar modificación' })).toBeDisabled();
});

it('si la vista previa falla, muestra el motivo y deja reintentar', async () => {
  jest.mocked(apiPost).mockRejectedValueOnce(new Error('Sin conexión con la API'));
  renderWithQueryClient(<SchedulesPage />);
  const user = userEvent.setup();
  await openMenu(user);
  await user.click(screen.getByRole('menuitem', { name: 'Modificar' }));
  const panel = await screen.findByRole('dialog', { name: 'Modificar programación' });
  expect(
    await within(panel).findByText('No se pudo calcular: Sin conexión con la API'),
  ).toBeInTheDocument();
  jest.mocked(apiPost).mockResolvedValueOnce({
    ...preview,
    shifts: preview.shifts.map((shift) => ({ ...shift, conflicts: [] })),
  });
  await user.click(within(panel).getByRole('button', { name: 'Reintentar' }));
  await waitFor(() => {
    expect(within(panel).getByRole('button', { name: 'Confirmar modificación' })).toBeEnabled();
  });
});

it('si la página pedida ya no existe vuelve a la última con resultados', async () => {
  window.history.replaceState({}, '', '/programaciones-turnos?pagina=5');
  jest.mocked(apiGet).mockImplementation((path) => {
    if (path.startsWith('/programaciones-turnos'))
      return Promise.resolve({
        items: path.includes('pagina=1&') ? [schedule] : [],
        total: 1,
        pagina: 1,
        expiring: 0,
      } as never);
    if (path.startsWith('/predios?')) return Promise.resolve([site] as never);
    return Promise.resolve({ items: [], paginas: 1 } as never);
  });
  renderWithQueryClient(<SchedulesPage />);
  await waitFor(() => {
    expect(window.location.search).not.toContain('pagina=5');
  });
  // La primera página vuelve a mostrar la programación.
  const table = await screen.findByRole('table', { name: 'Programaciones' });
  expect(await within(table).findByText('Depósito')).toBeInTheDocument();
});

/** Lista de programaciones con el total que devuelve la API (puede ser mayor a los items). */
function mockSchedules(items: ShiftScheduleListItem[], total = items.length, expiring = 0) {
  jest.mocked(apiGet).mockImplementation((path) => {
    if (path.startsWith('/programaciones-turnos'))
      return Promise.resolve({ items, total, pagina: 1, expiring } as never);
    if (path.startsWith('/predios?')) return Promise.resolve([site] as never);
    if (path.includes('/rondas'))
      return Promise.resolve([{ id: 'round', name: 'Perimetral', status: 'active' }] as never);
    if (path.startsWith('/usuarios'))
      return Promise.resolve({
        items: [{ id: 'guard', firstName: 'Pedro', lastName: 'Díaz', status: 'active' }],
        paginas: 1,
      } as never);
    return Promise.resolve([] as never);
  });
}

describe('<SchedulesPage /> vigencia y filas', () => {
  it.each<[Partial<ShiftScheduleListItem>, string]>([
    [{ status: 'cancelled', daysToEnd: -3 }, 'Cancelada'],
    [{ status: 'finished', daysToEnd: -3 }, 'Finalizada'],
    [{ status: 'active', daysToEnd: -2 }, 'Finalizó el 30 oct'],
    [{ status: 'active', daysToEnd: 0 }, 'Vence hoy'],
    [{ status: 'active', daysToEnd: 1 }, 'Vence en 1 día'],
    [{ status: 'active', daysToEnd: 30 }, 'Vence en 30 días'],
  ])('describe la vigencia según el estado y los días que quedan (%j)', async (overrides, text) => {
    mockSchedules([{ ...schedule, ...overrides }]);
    renderWithQueryClient(<SchedulesPage />);
    const table = await screen.findByRole('table', { name: 'Programaciones' });
    expect(within(table).getByText(text)).toBeInTheDocument();
  });

  it.each([
    [14, true],
    [15, false],
  ])('resalta la fila solo si vence en 14 días o menos (%i días)', async (daysToEnd, expiring) => {
    mockSchedules([{ ...schedule, daysToEnd }]);
    renderWithQueryClient(<SchedulesPage />);
    const table = await screen.findByRole('table', { name: 'Programaciones' });
    const row = within(table).getByText(`Vence en ${daysToEnd} días`).closest('tr');
    if (!row) throw new Error('La vigencia no está en una fila');
    expect(row.classList.contains('bg-warning-soft')).toBe(expiring);
  });

  it('singulariza turnos y ediciones de a uno', async () => {
    mockSchedules([{ ...schedule, upcomingCount: 1, modifiedCount: 1 }]);
    renderWithQueryClient(<SchedulesPage />);
    const table = await screen.findByRole('table', { name: 'Programaciones' });
    expect(within(table).getByText('1 próximo')).toBeInTheDocument();
    expect(within(table).getByText('1 editado a mano')).toBeInTheDocument();
  });

  it('una programación cancelada o terminada no ofrece acciones', async () => {
    mockSchedules([{ ...schedule, status: 'cancelled', daysToEnd: 30 }]);
    renderWithQueryClient(<SchedulesPage />);
    await screen.findByRole('table', { name: 'Programaciones' });
    expect(
      screen.queryByRole('button', { name: 'Acciones de la programación de Depósito' }),
    ).not.toBeInTheDocument();
  });
});

describe('<SchedulesPage /> filtros, paginación y estados', () => {
  it('escribir en la búsqueda la guarda en la URL', async () => {
    mockSchedules([schedule], 1, 0);
    const user = userEvent.setup();
    renderWithQueryClient(<SchedulesPage />);
    await user.type(await screen.findByLabelText('Buscar programaciones'), 'depósito');
    await waitFor(() => {
      expect(window.location.search).toContain('q=dep%C3%B3sito');
    });
  });

  it('cada filtro se guarda en la URL, y "Limpiar filtros" los quita todos', async () => {
    mockSchedules([schedule]);
    const user = userEvent.setup();
    renderWithQueryClient(<SchedulesPage />);
    // Las opciones llegan con la consulta de predios y vigiladores: se espera a que estén.
    const predio = await screen.findByLabelText('Predio');
    await waitFor(() => {
      expect(within(predio).getByRole('option', { name: 'Depósito' })).toBeInTheDocument();
    });
    await user.selectOptions(predio, 'site');
    expect(window.location.search).toContain('predio=site');
    const vigilador = screen.getByLabelText('Vigilador');
    await waitFor(() => {
      expect(within(vigilador).getByRole('option', { name: 'Pedro Díaz' })).toBeInTheDocument();
    });
    await user.selectOptions(vigilador, 'guard');
    expect(window.location.search).toContain('vigilador=guard');
    await user.selectOptions(screen.getByLabelText('Estado'), 'finalizada');
    expect(window.location.search).toContain('estado=finalizada');
    await user.click(screen.getByRole('button', { name: 'Limpiar filtros' }));
    expect(window.location.search).toBe('');
  });

  it('quitar el filtro "por vencer" desde el resumen lo saca de la URL', async () => {
    window.history.replaceState({}, '', '/programaciones-turnos?estado=por_vencer');
    mockSchedules([schedule], 1, 1);
    const user = userEvent.setup();
    renderWithQueryClient(<SchedulesPage />);
    await user.click(await screen.findByRole('button', { name: '1 por vencer en 14 días' }));
    expect(window.location.search).not.toContain('estado=');
  });

  it('"Vigentes" se muestra como estado vacío en el selector', async () => {
    window.history.replaceState({}, '', '/programaciones-turnos?estado=vigente');
    mockSchedules([schedule]);
    renderWithQueryClient(<SchedulesPage />);
    expect(await screen.findByLabelText('Estado')).toHaveValue('');
  });

  it('paginar cambia de página y, en la primera, saca la página de la URL', async () => {
    window.history.replaceState({}, '', '/programaciones-turnos?porPagina=20');
    mockSchedules([schedule], 25);
    const user = userEvent.setup();
    renderWithQueryClient(<SchedulesPage />);
    await user.click(await screen.findByRole('button', { name: 'Página 2' }));
    expect(window.location.search).toContain('pagina=2');
    await user.click(screen.getByRole('button', { name: 'Página 1' }));
    expect(window.location.search).not.toContain('pagina=');
  });

  it('cambiar el tamaño de página guarda solo los que no son el de por defecto', async () => {
    mockSchedules([schedule], 25);
    const user = userEvent.setup();
    renderWithQueryClient(<SchedulesPage />);
    await user.selectOptions(await screen.findByLabelText('Por página'), '20');
    expect(window.location.search).toContain('porPagina=20');
    await user.selectOptions(screen.getByLabelText('Por página'), '10');
    expect(window.location.search).not.toContain('porPagina=');
  });

  it('si la página pedida no existe, la lleva a la última que tiene resultados', async () => {
    window.history.replaceState({}, '', '/programaciones-turnos?pagina=9');
    mockSchedules([schedule], 25);
    renderWithQueryClient(<SchedulesPage />);
    await waitFor(() => {
      expect(window.location.search).toContain('pagina=3');
    });
  });

  it('sin resultados explica si hay filtros o si no hay vigentes', async () => {
    mockSchedules([], 0);
    window.history.replaceState({}, '', '/programaciones-turnos?q=zzz');
    const { unmount } = renderWithQueryClient(<SchedulesPage />);
    expect(await screen.findByText('Ninguna programación coincide')).toBeInTheDocument();
    unmount();
    window.history.replaceState({}, '', '/programaciones-turnos');
    renderWithQueryClient(<SchedulesPage />);
    expect(await screen.findByText('Sin programaciones vigentes')).toBeInTheDocument();
  });

  it('si la lista falla, "Reintentar" la vuelve a pedir', async () => {
    mockSchedules([schedule]);
    const base = jest.mocked(apiGet).getMockImplementation();
    if (!base) throw new Error('Falta el mock de consultas');
    let failing = true;
    jest
      .mocked(apiGet)
      .mockImplementation((path, schema) =>
        path.startsWith('/programaciones-turnos') && failing
          ? Promise.reject(new Error('caído'))
          : base(path, schema),
      );
    const user = userEvent.setup();
    renderWithQueryClient(<SchedulesPage />);
    const retry = await screen.findByRole('button', { name: 'Reintentar' });
    failing = false;
    await user.click(retry);
    expect(await screen.findByRole('table', { name: 'Programaciones' })).toBeInTheDocument();
  });
});

describe('<SchedulesPage /> acciones', () => {
  it('"Nueva programación" abre el formulario vacío y Escape lo cierra', async () => {
    mockSchedules([schedule]);
    const user = userEvent.setup();
    renderWithQueryClient(<SchedulesPage />);
    await user.click(await screen.findByRole('button', { name: 'Nueva programación' }));
    expect(await screen.findByRole('dialog', { name: 'Nueva programación' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Nueva programación' })).not.toBeInTheDocument();
    });
  });

  it('extender con conflictos avisa en rojo cuántos no se generaron', async () => {
    mockSchedules([schedule]);
    jest.mocked(apiPost).mockResolvedValueOnce({ ...result, conflicts: preview.shifts });
    const user = userEvent.setup();
    renderWithQueryClient(<SchedulesPage />);
    await openMenu(user);
    await user.click(screen.getByRole('menuitem', { name: 'Extender' }));
    fireEvent.change(screen.getByLabelText('Nueva fecha final incluida'), {
      target: { value: '2030-11-06' },
    });
    await user.click(screen.getByRole('button', { name: 'Confirmar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Programación actualizada: 1 turnos generados, 1 afectados y 1 conservados; 1 no se generaron por conflicto.',
    );
  });

  it('extender con un error que no es de alineación muestra el mensaje tal cual', async () => {
    mockSchedules([schedule]);
    jest.mocked(apiPost).mockRejectedValueOnce(new Error('La fecha ya pasó'));
    const user = userEvent.setup();
    renderWithQueryClient(<SchedulesPage />);
    await openMenu(user);
    await user.click(screen.getByRole('menuitem', { name: 'Extender' }));
    fireEvent.change(screen.getByLabelText('Nueva fecha final incluida'), {
      target: { value: '2030-11-06' },
    });
    await user.click(screen.getByRole('button', { name: 'Confirmar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('La fecha ya pasó');
    expect(
      screen.queryByRole('button', { name: 'Modificar programación' }),
    ).not.toBeInTheDocument();
  });

  it('mientras confirma, el botón dice que está en curso y no se puede repetir', async () => {
    mockSchedules([schedule]);
    jest.mocked(apiPost).mockReturnValueOnce(new Promise(() => undefined));
    const user = userEvent.setup();
    renderWithQueryClient(<SchedulesPage />);
    await openMenu(user);
    await user.click(screen.getByRole('menuitem', { name: 'Cancelar programación' }));
    await user.click(screen.getByRole('button', { name: 'Confirmar' }));
    expect(await screen.findByRole('button', { name: 'Confirmando…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Volver' })).toBeDisabled();
  });

  it('"Volver" y Escape cierran la acción sin llamar a la API', async () => {
    mockSchedules([schedule]);
    const user = userEvent.setup();
    renderWithQueryClient(<SchedulesPage />);
    await openMenu(user);
    await user.click(screen.getByRole('menuitem', { name: 'Cancelar programación' }));
    await user.click(screen.getByRole('button', { name: 'Volver' }));
    await waitFor(() => {
      expect(
        screen.queryByRole('dialog', { name: 'Cancelar programación' }),
      ).not.toBeInTheDocument();
    });
    await openMenu(user);
    await user.click(screen.getByRole('menuitem', { name: 'Cancelar programación' }));
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(
        screen.queryByRole('dialog', { name: 'Cancelar programación' }),
      ).not.toBeInTheDocument();
    });
    expect(apiPost).not.toHaveBeenCalled();
  });
});
