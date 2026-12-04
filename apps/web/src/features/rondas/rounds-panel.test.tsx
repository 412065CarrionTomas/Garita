import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UserRole } from '@garita/shared';
import { renderWithQueryClient } from '@/test/render';
import { ApiError, apiGet, apiPatch, apiPost } from '@/lib/api-client';
import { useAuth } from '../auth/auth-context';
import { RoundsPanel } from './rounds-panel';

jest.mock('../auth/auth-context', () => ({ useAuth: jest.fn() }));
jest.mock('@/lib/api-client', () => ({
  ApiError: jest.requireActual<{ ApiError: unknown }>('@/lib/api-client').ApiError,
  apiGet: jest.fn(),
  apiPost: jest.fn(() => Promise.resolve({ id: 'round-1' })),
  apiPatch: jest.fn(() => Promise.resolve({ id: 'round-1' })),
}));

const site = { id: 'site-1', status: 'active' as const };
const points = [
  { id: 'p1', name: 'Portón', latitude: -31.4, longitude: -64.2 },
  { id: 'p2', name: 'Depósito', latitude: -31.401, longitude: -64.201 },
];
function setup() {
  jest
    .mocked(useAuth)
    .mockReturnValue({ user: { role: 'admin' }, loading: false } as ReturnType<typeof useAuth>);
  jest
    .mocked(apiGet)
    .mockImplementation((path: string) => Promise.resolve(path.includes('puntos') ? points : []));
  return renderWithQueryClient(<RoundsPanel site={site} />);
}
/** Abre el editor de una ronda nueva. */
async function openNew() {
  const view = setup();
  await userEvent.setup().click(await screen.findByRole('button', { name: 'Nueva ronda' }));
  await screen.findByLabelText('Nombre');
  return view;
}

// Las llamadas de un test no cuentan en el siguiente, aunque un expect falle a mitad.
afterEach(() => {
  jest.clearAllMocks();
  // Los spies (como window.confirm) vuelven a su implementación real.
  jest.restoreAllMocks();
  // Un *Once sin consumir no pasa al siguiente test; la API vuelve a su respuesta por defecto.
  jest.mocked(apiPost).mockReset().mockResolvedValue({ id: 'round-1' });
  jest.mocked(apiPatch).mockReset().mockResolvedValue({ id: 'round-1' });
});

describe('RoundsPanel', () => {
  it('elige la ronda del mapa y la da de baja desde su menú con confirmación', async () => {
    const version = (ids: string[]) => ({
      frequencyMinutes: 120,
      windowStartLocal: '22:00',
      windowEndLocal: '06:00',
      graceMinutes: 15,
      route: null,
      checkpoints: ids.map((id, position) => ({ position, checkpoint: { id, name: id } })),
    });
    const rounds = [
      { id: 'r-old', name: 'Vieja', status: 'inactive', currentVersion: version(['p1']) },
      { id: 'r1', name: 'Perimetral', status: 'active', currentVersion: version(['p1', 'p2']) },
    ];
    jest
      .mocked(useAuth)
      .mockReturnValue({ user: { role: 'admin' }, loading: false } as ReturnType<typeof useAuth>);
    jest
      .mocked(apiGet)
      .mockImplementation((path: string) =>
        Promise.resolve(path.includes('puntos') ? points : rounds),
      );
    renderWithQueryClient(<RoundsPanel site={site} />);
    const user = userEvent.setup();
    // Activas primero y elegida por defecto; la inactiva va al final con su sello.
    const list = await screen.findByRole('list', { name: 'Rondas del predio' });
    const first = within(list).getByRole('button', { name: /^Perimetral/ });
    const second = within(list).getByRole('button', { name: /^Vieja/ });
    expect(list.firstElementChild).toContainElement(first);
    expect(first).toHaveTextContent('Perimetral');
    expect(first).toHaveAttribute('aria-pressed', 'true');
    expect(first).toHaveTextContent('2 puntos · Sin recorrido');
    expect(second).toHaveTextContent('Inactiva');
    expect(screen.getByRole('heading', { name: 'Recorrido · Perimetral' })).toBeInTheDocument();
    await user.click(second);
    expect(screen.getByRole('heading', { name: 'Recorrido · Vieja' })).toBeInTheDocument();
    // La inactiva solo se duplica; la activa además se edita y se da de baja.
    await user.click(screen.getByRole('button', { name: 'Acciones de Vieja' }));
    expect(await screen.findByRole('menuitem', { name: 'Duplicar' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Editar' })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Acciones de Perimetral' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Dar de baja' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Dar de baja la ronda' });
    await user.click(within(dialog).getByRole('button', { name: 'Confirmar baja' }));
    expect(apiPost).toHaveBeenCalledWith(
      '/rondas/r1/baja',
      {},
      expect.anything(),
      expect.anything(),
    );
  });

  it.each(['light', 'dark'])('conserva el editor y los tokens en tema %s', async (theme) => {
    setup().unmount();
    const { container } = renderWithQueryClient(
      <div className={theme}>
        <RoundsPanel site={site} />
      </div>,
    );
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Nueva ronda' }));
    expect(
      await screen.findByRole('heading', { name: 'Nueva ronda', level: 3 }),
    ).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Puntos fuera de la ronda' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Herramienta del mapa' })).toBeInTheDocument();
    expect(container.querySelector('section')).toHaveClass('bg-card');
    expect(container.innerHTML).not.toMatch(
      /(?:bg|text|border)-(?:white|black|red|amber|gray|slate|zinc|blue|green)(?:-|\b)|#[0-9a-f]{3,8}\b|rgb\(|oklch\(/i,
    );
  });

  it('vuelve a la lista sin guardar y deshace el último cambio de puntos', async () => {
    await openNew();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Sumar Portón' }));
    await user.click(screen.getByRole('button', { name: 'Sumar Depósito' }));
    expect(screen.getByRole('list', { name: 'Orden de puntos' }).children).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: 'Deshacer' }));
    expect(screen.getByRole('list', { name: 'Orden de puntos' }).children).toHaveLength(1);
    // Con cambios, salir pide confirmación: si se rechaza, el editor sigue abierto.
    const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(confirm).toHaveBeenCalledWith('¿Descartar los cambios de la ronda?');
    expect(screen.getByLabelText('Nombre')).toBeInTheDocument();
    confirm.mockReturnValue(true);
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(await screen.findByRole('button', { name: 'Nueva ronda' })).toBeInTheDocument();
    expect(apiPost).not.toHaveBeenCalledWith(
      expect.stringContaining('/rondas'),
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
  });

  it('muestra las ventanas nocturnas y recorta la última', async () => {
    await openNew();
    expect(await screen.findByText('22:00–00:00')).toBeInTheDocument();
    expect(screen.getByText('00:00–02:00')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Inicio de franja'), { target: { value: '20:00' } });
    fireEvent.change(screen.getByLabelText('Fin de franja'), { target: { value: '01:00' } });
    expect(screen.getByText('00:00–01:00')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Inicio de franja'), { target: { value: '06:00' } });
    fireEvent.change(screen.getByLabelText('Fin de franja'), { target: { value: '06:00' } });
    expect(screen.getByText(/Todo el día \(24 h\)/)).toBeInTheDocument();
    expect(
      screen.getAllByRole('list', { name: 'Vista previa de ventanas' })[0]?.querySelectorAll('li'),
    ).toHaveLength(12);
  });

  it('rechaza una gracia mayor que la mitad de la frecuencia y ordena con botones', async () => {
    await openNew();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Nombre'), 'Perimetral');
    await user.click(await screen.findByRole('button', { name: 'Sumar Portón' }));
    await user.click(screen.getByRole('button', { name: 'Sumar Depósito' }));
    fireEvent.change(screen.getByLabelText('Frecuencia (min)'), { target: { value: '30' } });
    fireEvent.change(screen.getByLabelText(/Gracia/), { target: { value: '20' } });
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByText(/como máximo, 15 minutos/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Gracia/), { target: { value: '10' } });
    await user.click(screen.getByRole('button', { name: 'Bajar Portón' }));
    const ordered = screen.getByRole('list', { name: 'Orden de puntos' });
    expect(ordered.firstElementChild).toHaveTextContent('Depósito');
  });

  it('sin puntos, guardar desde Tramos vuelve a Orden y muestra el error', async () => {
    await openNew();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Nombre'), 'Perimetral');
    await user.click(screen.getByRole('button', { name: 'Tramos' }));
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByText('Sumá al menos un punto a la ronda.')).toBeVisible();
    expect(apiPost).not.toHaveBeenCalled();
  });

  it('muestra los errores de frecuencia y gracia junto a sus campos', async () => {
    await openNew();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Nombre'), 'Perimetral');
    await user.click(await screen.findByRole('button', { name: 'Sumar Portón' }));
    fireEvent.change(screen.getByLabelText('Frecuencia (min)'), { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText(/Gracia/), { target: { value: '10' } });
    const form = screen.getByRole('button', { name: 'Guardar' }).closest('form');
    if (!form) throw new Error('No se encontró el formulario de ronda.');
    form.noValidate = true;
    await user.click(screen.getByRole('button', { name: 'Guardar' }));

    const frequencyInput = screen.getByLabelText('Frecuencia (min)');
    const graceInput = screen.getByLabelText(/Gracia/);
    await waitFor(() => {
      expect(frequencyInput).toHaveAttribute('aria-invalid', 'true');
    });
    expect(frequencyInput).toHaveAttribute('aria-describedby', 'round-frequency-error');
    expect(graceInput).toHaveAttribute('aria-invalid', 'true');
    expect(graceInput).toHaveAttribute('aria-describedby', 'round-grace-error');
    expect(
      screen.getAllByText('La frecuencia debe estar entre 15 minutos y 24 horas.'),
    ).toHaveLength(2);
    expect(screen.getAllByText(/La gracia puede ser, como máximo, 5 minutos/)).toHaveLength(2);
  });

  it('pide confirmar al salir si solo cambió el horario', async () => {
    await openNew();
    const user = userEvent.setup();
    const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.change(screen.getByLabelText('Gracia (minutos)'), { target: { value: '10' } });
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(confirm).toHaveBeenCalledWith('¿Descartar los cambios de la ronda?');
    expect(screen.getByLabelText('Nombre')).toBeInTheDocument();
  });

  it('Ctrl+Mayús+Z no deshace y las teclas no tocan el editor con la ayuda abierta', async () => {
    await openNew();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Sumar Portón' }));
    await user.keyboard('{Control>}{Shift>}z{/Shift}{/Control}');
    expect(screen.getByRole('list', { name: 'Orden de puntos' }).children).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Ayuda del editor de rondas' }));
    await user.keyboard('e');
    await user.keyboard('{Escape}');
    const tools = screen.getByRole('group', { name: 'Herramienta del mapa' });
    expect(within(tools).getByRole('button', { name: 'Seleccionar' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  describe('recorrido', () => {
    async function fillRound() {
      const view = await openNew();
      const user = userEvent.setup();
      await user.type(screen.getByLabelText('Nombre'), 'Perimetral');
      await user.click(screen.getByRole('button', { name: 'Sumar Portón' }));
      await user.click(screen.getByRole('button', { name: 'Sumar Depósito' }));
      return { view, user };
    }
    /** Le suma al tramo 1 → 2 un punto de guía desde la lista y lo vuelve cambio de modo. */
    async function splitFirstLeg(user: ReturnType<typeof userEvent.setup>) {
      await user.click(screen.getByRole('button', { name: 'Tramos' }));
      await user.click(screen.getByRole('button', { name: 'Sumar punto de guía a Tramo 1 → 2' }));
      expect(screen.getByText(/Punto de guía 1 · Tramo 1 → 2/)).toBeInTheDocument();
      await user.click(screen.getByRole('switch', { name: /Cambiar de modo en este punto/ }));
      expect(
        screen.getByText('De Por calles a Trazo libre. No se escanea ni se controla.'),
      ).toBeInTheDocument();
    }
    const sentRoute = () => {
      const call = jest.mocked(apiPost).mock.calls.find(([path]) => path.endsWith('/rondas'));
      return call?.[1] as { route: unknown; allowStraight?: boolean } | undefined;
    };

    beforeEach(() => {
      jest.mocked(apiPost).mockClear();
      jest.mocked(apiPost).mockResolvedValue({ id: 'round-1' });
    });

    it('arma un circuito por calles y lo manda al guardar', async () => {
      const { user } = await fillRound();
      expect(screen.getByRole('switch', { name: 'Volver al inicio' })).toBeChecked();
      await user.click(screen.getByRole('button', { name: 'Tramos' }));
      expect(screen.getByText('Tramo 2 → 1 (vuelta)')).toBeInTheDocument();
      expect(screen.getByText('2 partes sin calcular · hasta 1 pedido')).toBeInTheDocument();
      // Plegar un tramo esconde sus partes.
      const leg = screen.getByRole('button', { name: /^Tramo 1 → 2/ });
      await user.click(leg);
      expect(leg).toHaveAttribute('aria-expanded', 'false');
      expect(
        screen.queryByRole('button', { name: 'Sumar punto de guía a Tramo 1 → 2' }),
      ).not.toBeInTheDocument();
      await user.click(leg);
      expect(
        screen.getByRole('button', { name: 'Sumar punto de guía a Tramo 1 → 2' }),
      ).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Guardar' }));
      await waitFor(() => {
        expect(sentRoute()?.route).toEqual({
          closed: true,
          legs: [
            { waypoints: [], sections: [{ mode: 'streets', via: [] }] },
            { waypoints: [], sections: [{ mode: 'streets', via: [] }] },
          ],
        });
      });
    });

    it('despliega los puntos de guía de una parte, elige uno y lo borra', async () => {
      const { user } = await fillRound();
      await user.click(screen.getByRole('switch', { name: 'Volver al inicio' }));
      await user.click(screen.getByRole('button', { name: 'Tramos' }));
      const add = screen.getByRole('button', { name: 'Sumar punto de guía a Tramo 1 → 2' });
      await user.click(add);
      await user.click(add);
      await user.click(screen.getByRole('button', { name: 'Ver puntos de guía de Tramo 1 → 2' }));
      const guides = screen.getByRole('list', { name: 'Puntos de guía de Tramo 1 → 2' });
      expect(within(guides).getAllByRole('listitem')).toHaveLength(2);
      await user.click(within(guides).getByRole('button', { name: /^2 ?Punto de guía$/ }));
      expect(screen.getByText(/Punto de guía 2 · Tramo 1 → 2/)).toBeInTheDocument();
      await user.click(
        screen.getByRole('button', { name: 'Eliminar punto de guía 2 de Tramo 1 → 2' }),
      );
      expect(within(guides).getAllByRole('listitem')).toHaveLength(1);
    });

    it('suma trazo libre hasta el destino desde la lista y quita la vuelta', async () => {
      const { user } = await fillRound();
      await user.click(screen.getByRole('switch', { name: 'Volver al inicio' }));
      await user.click(screen.getByRole('button', { name: 'Tramos' }));
      expect(screen.queryByText(/\(vuelta\)/)).not.toBeInTheDocument();
      await user.click(
        screen.getByRole('button', { name: 'Sumar Trazo libre al final de Tramo 1 → 2' }),
      );
      // Solo la última parte ofrece el otro modo.
      expect(
        screen.queryByRole('button', { name: /Sumar .* al final de Tramo 1 → 2, parte 1/ }),
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Sumar Por calles al final de Tramo 1 → 2, parte 2' }),
      ).toBeInTheDocument();
      const mode = screen.getByRole('group', { name: 'Modo de Tramo 1 → 2, parte 2' });
      expect(within(mode).getByRole('button', { name: 'Trazo libre' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await user.click(screen.getByRole('button', { name: 'Guardar' }));
      await waitFor(() => {
        expect(sentRoute()?.route).toEqual({
          closed: false,
          legs: [
            {
              waypoints: [[expect.closeTo(-64.2005), expect.closeTo(-31.4005)]],
              sections: [
                { mode: 'streets', via: [] },
                { mode: 'manual', via: [] },
              ],
            },
          ],
        });
      });
    });

    it('si el ruteo falla avisa la parte, la muestra y permite guardarla recta', async () => {
      const { user } = await fillRound();
      await user.click(screen.getByRole('switch', { name: 'Volver al inicio' }));
      await splitFirstLeg(user);
      const failure = () =>
        new ApiError('422', 422, {
          message: 'No se pudo calcular',
          failures: [{ leg: 0, section: 0, reason: 'unreachable_point' }],
        });
      jest.mocked(apiPost).mockRejectedValueOnce(failure());
      await user.click(screen.getByRole('button', { name: 'Guardar' }));
      const dialog = await screen.findByRole('alertdialog', {
        name: 'No se pudo calcular el recorrido',
      });
      expect(dialog).toHaveTextContent('Tramo 1 → 2, parte 1: Un punto no está cerca');
      await user.click(within(dialog).getByRole('button', { name: 'Ver la parte con falla' }));
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      expect(screen.getByRole('group', { name: 'Modo de Tramo 1 → 2, parte 1' })).toBeVisible();
      expect(screen.getAllByText(/Falló/).length).toBeGreaterThan(0);
      expect(screen.getByLabelText('Nombre')).toHaveValue('Perimetral');

      jest.mocked(apiPost).mockRejectedValueOnce(failure());
      await user.click(screen.getByRole('button', { name: 'Guardar' }));
      await user.click(
        await screen.findByRole('button', { name: 'Guardar con esas partes rectas' }),
      );
      await waitFor(() => {
        expect(jest.mocked(apiPost).mock.calls.at(-1)?.[1]).toMatchObject({ allowStraight: true });
      });
      expect(await screen.findByText('Ronda creada.')).toBeInTheDocument();
    });
  });

  it('duplica una ronda como una nueva y ajusta el ancho de la lista con el teclado', async () => {
    const rounds = [
      {
        id: 'r1',
        name: 'Perimetral',
        status: 'active',
        currentVersion: {
          frequencyMinutes: 60,
          windowStartLocal: '20:00',
          windowEndLocal: '08:00',
          graceMinutes: 10,
          route: null,
          checkpoints: [
            { position: 0, checkpoint: { id: 'p1', name: 'Portón' } },
            { position: 1, checkpoint: { id: 'p2', name: 'Depósito' } },
          ],
        },
      },
    ];
    jest
      .mocked(useAuth)
      .mockReturnValue({ user: { role: 'admin' }, loading: false } as ReturnType<typeof useAuth>);
    jest
      .mocked(apiGet)
      .mockImplementation((path: string) =>
        Promise.resolve(path.includes('puntos') ? points : rounds),
      );
    renderWithQueryClient(<RoundsPanel site={site} />);
    const user = userEvent.setup();
    const resizer = await screen.findByRole('separator', { name: 'Ancho de la lista de rondas' });
    const before = Number(resizer.getAttribute('aria-valuenow'));
    resizer.focus();
    await user.keyboard('{ArrowRight}');
    expect(Number(resizer.getAttribute('aria-valuenow'))).toBe(before + 2);
    await user.keyboard('{End}');
    expect(resizer).toHaveAttribute('aria-valuenow', '75');

    await user.click(screen.getByRole('button', { name: 'Acciones de Perimetral' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Duplicar' }));
    expect(
      await screen.findByRole('heading', { name: 'Duplicar ronda', level: 3 }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Nombre')).toHaveValue('Copia de Perimetral');
    expect(screen.getByLabelText('Velocidad')).toHaveValue('');
    // Personalizada sin km/h: error junto al campo, que se va al cambiar de perfil.
    await user.selectOptions(screen.getByLabelText('Velocidad'), 'custom');
    await user.clear(screen.getByLabelText('Velocidad personalizada (km/h)'));
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(
      await screen.findByText('El perfil personalizado requiere indicar la velocidad en km/h'),
    ).toBeInTheDocument();
    expect(apiPost).not.toHaveBeenCalled();
    await user.selectOptions(screen.getByLabelText('Velocidad'), 'vehicle');
    expect(
      screen.queryByText('El perfil personalizado requiere indicar la velocidad en km/h'),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => {
      expect(apiPost).toHaveBeenCalledWith(
        '/predios/site-1/rondas',
        expect.objectContaining({
          name: 'Copia de Perimetral',
          checkpointIds: ['p1', 'p2'],
          frequencyMinutes: 60,
          windowStartLocal: '20:00',
          windowEndLocal: '08:00',
          graceMinutes: 10,
          speedProfile: 'vehicle',
        }),
        expect.anything(),
        expect.anything(),
      );
    });
    expect(apiPatch).not.toHaveBeenCalled();
  });

  it('al editar avisa cuántos turnos programados alcanza el cambio; al duplicar, no', async () => {
    const rounds = [
      {
        id: 'r1',
        name: 'Perimetral',
        status: 'active',
        scheduledShifts: 3,
        currentVersion: {
          frequencyMinutes: 60,
          windowStartLocal: '20:00',
          windowEndLocal: '08:00',
          graceMinutes: 10,
          route: null,
          checkpoints: [{ position: 0, checkpoint: { id: 'p1', name: 'Portón' } }],
        },
      },
    ];
    jest
      .mocked(useAuth)
      .mockReturnValue({ user: { role: 'admin' }, loading: false } as ReturnType<typeof useAuth>);
    jest
      .mocked(apiGet)
      .mockImplementation((path: string) =>
        Promise.resolve(path.includes('puntos') ? points : rounds),
      );
    renderWithQueryClient(<RoundsPanel site={site} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Acciones de Perimetral' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Editar' }));
    expect(await screen.findByRole('note', { name: 'Turnos afectados' })).toHaveTextContent(
      'Los cambios se aplican a los 3 turnos programados con esta ronda. Los turnos en curso y el historial no cambian.',
    );
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    await user.click(await screen.findByRole('button', { name: 'Acciones de Perimetral' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Duplicar' }));
    await screen.findByRole('heading', { name: 'Duplicar ronda', level: 3 });
    expect(screen.queryByRole('note', { name: 'Turnos afectados' })).not.toBeInTheDocument();
  });

  it('avisa qué turnos quedan sin ventanas y guarda si se acepta', async () => {
    const rounds = [
      {
        id: 'r1',
        name: 'Perimetral',
        status: 'active',
        currentVersion: {
          frequencyMinutes: 60,
          windowStartLocal: '20:00',
          windowEndLocal: '08:00',
          graceMinutes: 10,
          route: null,
          checkpoints: [{ position: 0, checkpoint: { id: 'p1', name: 'Portón' } }],
        },
      },
    ];
    jest
      .mocked(useAuth)
      .mockReturnValue({ user: { role: 'admin' }, loading: false } as ReturnType<typeof useAuth>);
    jest
      .mocked(apiGet)
      .mockImplementation((path: string) =>
        Promise.resolve(path.includes('puntos') ? points : rounds),
      );
    jest
      .mocked(apiPatch)
      .mockRejectedValueOnce(
        new ApiError('422', 422, {
          code: 'SHIFTS_WITHOUT_WINDOWS',
          message: 'x',
          timezone: 'America/Argentina/Buenos_Aires',
          total: 7,
          shifts: [{ startsAt: '2030-01-02T01:00:00.000Z', endsAt: '2030-01-02T09:00:00.000Z' }],
        }),
      )
      .mockResolvedValueOnce({ id: 'r1' });
    renderWithQueryClient(<RoundsPanel site={site} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Acciones de Perimetral' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Editar' }));
    await user.click(await screen.findByRole('button', { name: 'Guardar' }));
    const warning = await screen.findByRole('alertdialog', { name: 'Turnos sin ventanas' });
    expect(warning).toHaveTextContent('7 turnos programados quedan sin ventanas');
    expect(warning).toHaveTextContent('y 6 más');
    await user.click(screen.getByRole('button', { name: 'Guardar igual' }));
    await waitFor(() => {
      expect(apiPatch).toHaveBeenLastCalledWith(
        '/rondas/r1',
        expect.objectContaining({ allowShiftsWithoutWindows: true }),
        expect.anything(),
        expect.anything(),
      );
    });
  });

  it('avisa qué turnos quedan cortando una vuelta, pide corregirlos y guarda si se acepta', async () => {
    const rounds = [
      {
        id: 'r1',
        name: 'Perimetral',
        status: 'active',
        currentVersion: {
          frequencyMinutes: 60,
          windowStartLocal: '20:00',
          windowEndLocal: '08:00',
          graceMinutes: 10,
          route: null,
          checkpoints: [{ position: 0, checkpoint: { id: 'p1', name: 'Portón' } }],
        },
      },
    ];
    jest
      .mocked(useAuth)
      .mockReturnValue({ user: { role: 'admin' }, loading: false } as ReturnType<typeof useAuth>);
    jest
      .mocked(apiGet)
      .mockImplementation((path: string) =>
        Promise.resolve(path.includes('puntos') ? points : rounds),
      );
    jest
      .mocked(apiPatch)
      .mockRejectedValueOnce(
        new ApiError('422', 422, {
          code: 'SHIFTS_MISALIGNED',
          message: 'x',
          timezone: 'America/Argentina/Buenos_Aires',
          total: 1,
          shifts: [{ startsAt: '2030-01-02T01:00:00.000Z', endsAt: '2030-01-02T09:00:00.000Z' }],
        }),
      )
      .mockResolvedValueOnce({ id: 'r1' });
    renderWithQueryClient(<RoundsPanel site={site} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Acciones de Perimetral' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Editar' }));
    await user.click(await screen.findByRole('button', { name: 'Guardar' }));
    const warning = await screen.findByRole('alertdialog', {
      name: 'Turnos que cortan una vuelta',
    });
    expect(warning).toHaveTextContent('1 turno programado queda cortando una vuelta');
    expect(warning).toHaveTextContent('vas a tener que corregir estos turnos y sus programaciones');
    await user.click(screen.getByRole('button', { name: 'Guardar igual' }));
    await waitFor(() => {
      expect(apiPatch).toHaveBeenLastCalledWith(
        '/rondas/r1',
        expect.objectContaining({ allowMisalignedShifts: true }),
        expect.anything(),
        expect.anything(),
      );
    });
    expect(apiPatch).toHaveBeenLastCalledWith(
      '/rondas/r1',
      expect.not.objectContaining({ allowShiftsWithoutWindows: true }),
      expect.anything(),
      expect.anything(),
    );
  });

  it('cierra el aviso de turnos al cambiar el horario: aceptarlo no vale para el horario nuevo', async () => {
    const rounds = [
      {
        id: 'r1',
        name: 'Perimetral',
        status: 'active',
        currentVersion: {
          frequencyMinutes: 60,
          windowStartLocal: '20:00',
          windowEndLocal: '08:00',
          graceMinutes: 10,
          route: null,
          checkpoints: [{ position: 0, checkpoint: { id: 'p1', name: 'Portón' } }],
        },
      },
    ];
    jest
      .mocked(useAuth)
      .mockReturnValue({ user: { role: 'admin' }, loading: false } as ReturnType<typeof useAuth>);
    jest
      .mocked(apiGet)
      .mockImplementation((path: string) =>
        Promise.resolve(path.includes('puntos') ? points : rounds),
      );
    jest.mocked(apiPatch).mockRejectedValueOnce(
      new ApiError('422', 422, {
        code: 'SHIFTS_MISALIGNED',
        message: 'x',
        timezone: 'America/Argentina/Buenos_Aires',
        total: 1,
        shifts: [{ startsAt: '2030-01-02T01:00:00.000Z', endsAt: '2030-01-02T09:00:00.000Z' }],
      }),
    );
    renderWithQueryClient(<RoundsPanel site={site} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Acciones de Perimetral' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Editar' }));
    await user.click(await screen.findByRole('button', { name: 'Guardar' }));
    await screen.findByRole('alertdialog', { name: 'Turnos que cortan una vuelta' });
    fireEvent.change(screen.getByLabelText('Frecuencia (min)'), { target: { value: '120' } });
    expect(
      screen.queryByRole('alertdialog', { name: 'Turnos que cortan una vuelta' }),
    ).not.toBeInTheDocument();
  });

  it('con una frecuencia que no divide la franja, sugiere las válidas y no guarda', async () => {
    const rounds = [
      {
        id: 'r1',
        name: 'Perimetral',
        status: 'active',
        currentVersion: {
          frequencyMinutes: 60,
          windowStartLocal: '06:00',
          windowEndLocal: '14:00',
          graceMinutes: 10,
          route: null,
          checkpoints: [{ position: 0, checkpoint: { id: 'p1', name: 'Portón' } }],
        },
      },
    ];
    jest
      .mocked(useAuth)
      .mockReturnValue({ user: { role: 'admin' }, loading: false } as ReturnType<typeof useAuth>);
    jest
      .mocked(apiGet)
      .mockImplementation((path: string) =>
        Promise.resolve(path.includes('puntos') ? points : rounds),
      );
    renderWithQueryClient(<RoundsPanel site={site} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Acciones de Perimetral' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Editar' }));
    fireEvent.change(await screen.findByLabelText('Frecuencia (min)'), {
      target: { value: '90' },
    });
    expect(screen.getByText(/la última vuelta queda más corta/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(
      await screen.findAllByText(/La franja dura 8 horas: la frecuencia tiene que dividirla/),
    ).not.toHaveLength(0);
    expect(screen.getByLabelText('Frecuencia (min)')).toHaveAttribute('aria-invalid', 'true');
    expect(apiPatch).not.toHaveBeenCalled();
    // Al corregir, el error del guardado se va y vuelve la ayuda en vivo.
    fireEvent.change(screen.getByLabelText('Frecuencia (min)'), { target: { value: '120' } });
    expect(screen.getByLabelText('Frecuencia (min)')).toHaveAttribute('aria-invalid', 'false');
    expect(screen.getByText(/La franja dura 8 horas: 4 vueltas iguales/)).toBeInTheDocument();
  });

  it('el horario sugiere frecuencias válidas mientras se escribe', async () => {
    const rounds = [
      {
        id: 'r1',
        name: 'Perimetral',
        status: 'active',
        currentVersion: {
          frequencyMinutes: 90,
          windowStartLocal: '06:00',
          windowEndLocal: '14:00',
          graceMinutes: 10,
          route: null,
          checkpoints: [{ position: 0, checkpoint: { id: 'p1', name: 'Portón' } }],
        },
      },
    ];
    jest
      .mocked(useAuth)
      .mockReturnValue({ user: { role: 'admin' }, loading: false } as ReturnType<typeof useAuth>);
    jest
      .mocked(apiGet)
      .mockImplementation((path: string) =>
        Promise.resolve(path.includes('puntos') ? points : rounds),
      );
    renderWithQueryClient(<RoundsPanel site={site} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Acciones de Perimetral' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Editar' }));
    await user.click(
      await screen.findByRole('button', { name: 'Usar una frecuencia de 120 minutos' }),
    );
    expect(screen.getByLabelText('Frecuencia (min)')).toHaveValue(120);
    expect(screen.getByText(/La franja dura 8 horas: 4 vueltas iguales/)).toBeInTheDocument();
    // La gracia sugerida es entera aunque la mitad de la frecuencia no lo sea.
    const frequency = screen.getByLabelText('Frecuencia (min)');
    fireEvent.change(frequency, { target: { value: '15' } });
    expect(screen.getByLabelText('Gracia (minutos)')).toHaveValue(7);
    // Con una frecuencia fuera de rango no se dice que divide la franja.
    fireEvent.change(frequency, { target: { value: '10' } });
    expect(screen.queryByText(/La franja dura/)).not.toBeInTheDocument();
    // Sin frecuencias sugeridas no queda una frase colgada.
    fireEvent.change(frequency, { target: { value: '60' } });
    fireEvent.change(screen.getByLabelText('Fin de franja'), { target: { value: '07:05' } });
    expect(screen.getByText(/Cambiá la franja o la frecuencia/)).toBeInTheDocument();
    expect(screen.queryByText(/Frecuencias que la dividen/)).not.toBeInTheDocument();
  });

  it('al duplicar omite los puntos dados de baja y avisa cuáles', async () => {
    const rounds = [
      {
        id: 'r-old',
        name: 'Vieja',
        status: 'inactive',
        currentVersion: {
          frequencyMinutes: 120,
          windowStartLocal: '22:00',
          windowEndLocal: '06:00',
          graceMinutes: 15,
          // Recorrido guardado con el punto que después se dio de baja.
          route: {
            v: 1,
            closed: false,
            legs: [
              {
                from: [-64.2, -31.4],
                to: [-64.3, -31.5],
                waypoints: [],
                sections: [
                  {
                    mode: 'streets',
                    via: [],
                    geometry: [
                      [-64.2, -31.4],
                      [-64.3, -31.5],
                    ],
                    fallback: false,
                  },
                ],
              },
              {
                from: [-64.3, -31.5],
                to: [-64.201, -31.401],
                waypoints: [],
                sections: [
                  {
                    mode: 'streets',
                    via: [],
                    geometry: [
                      [-64.3, -31.5],
                      [-64.201, -31.401],
                    ],
                    fallback: false,
                  },
                ],
              },
            ],
          },
          checkpoints: [
            { position: 0, checkpoint: { id: 'p1', name: 'Portón' } },
            { position: 1, checkpoint: { id: 'gone', name: 'Garita vieja' } },
            { position: 2, checkpoint: { id: 'p2', name: 'Depósito' } },
          ],
        },
      },
    ];
    jest
      .mocked(useAuth)
      .mockReturnValue({ user: { role: 'admin' }, loading: false } as ReturnType<typeof useAuth>);
    jest
      .mocked(apiGet)
      .mockImplementation((path: string) =>
        Promise.resolve(path.includes('puntos') ? points : rounds),
      );
    renderWithQueryClient(<RoundsPanel site={site} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Acciones de Vieja' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Duplicar' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      'No se copiaron puntos dados de baja: Garita vieja.',
    );
    expect(screen.getByRole('list', { name: 'Orden de puntos' }).children).toHaveLength(2);
    // Ningún punto se movió: lo guardado no se compara contra la lista sin el omitido.
    expect(screen.queryByText(/se movió un punto/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => {
      expect(apiPost).toHaveBeenCalledWith(
        '/predios/site-1/rondas',
        expect.objectContaining({ checkpointIds: ['p1', 'p2'] }),
        expect.anything(),
        expect.anything(),
      );
    });
  });
});

describe('RoundsPanel: permisos, carga y casos sin recorrido', () => {
  const version = {
    frequencyMinutes: 60,
    windowStartLocal: '08:00',
    windowEndLocal: '08:00',
    graceMinutes: 5,
    route: null,
    checkpoints: [{ position: 0, checkpoint: { id: 'p1', name: 'p1' } }],
  };

  function mount(options: {
    role?: UserRole;
    status?: 'active' | 'inactive';
    rounds?: unknown;
    roundsError?: boolean;
    points?: unknown;
  }) {
    jest
      .mocked(useAuth)
      .mockReturnValue({ user: { role: options.role ?? 'admin' }, loading: false } as ReturnType<
        typeof useAuth
      >);
    jest.mocked(apiGet).mockImplementation((path: string) => {
      if (path.includes('puntos'))
        return options.points === undefined
          ? Promise.resolve(points)
          : Promise.resolve(options.points);
      if (options.roundsError) return Promise.reject(new ApiError('falla', 500));
      return Promise.resolve(options.rounds ?? []);
    });
    return renderWithQueryClient(
      <RoundsPanel site={{ id: 'site-1', status: options.status ?? 'active' }} />,
    );
  }

  it('sin permiso de escritura no ofrece crear rondas', async () => {
    mount({ role: 'client', rounds: [] });
    expect(await screen.findByText('Todavía no hay rondas')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Nueva ronda' })).not.toBeInTheDocument();
  });

  it('un predio dado de baja no permite escribir aunque el rol sí', async () => {
    mount({ status: 'inactive', rounds: [] });
    expect(await screen.findByText('Todavía no hay rondas')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Nueva ronda' })).not.toBeInTheDocument();
  });

  it('un supervisor sí puede crear rondas', async () => {
    mount({ role: 'supervisor', rounds: [] });
    expect(await screen.findByRole('button', { name: 'Nueva ronda' })).toBeInTheDocument();
  });

  it('si no se pueden leer las rondas, lo avisa', async () => {
    mount({ roundsError: true });
    expect(await screen.findByText('No se pudieron cargar las rondas.')).toBeInTheDocument();
  });

  it('mientras cargan las rondas lo indica', () => {
    jest
      .mocked(useAuth)
      .mockReturnValue({ user: { role: 'admin' }, loading: false } as ReturnType<typeof useAuth>);
    jest.mocked(apiGet).mockImplementation(() => new Promise(() => undefined));
    renderWithQueryClient(<RoundsPanel site={site} />);
    expect(screen.getByText('Cargando rondas…')).toBeInTheDocument();
  });

  it('una ronda sin versión vigente muestra cero puntos y sin recorrido, y las ventanas en singular', async () => {
    mount({
      rounds: [
        { id: 'r-sin', name: 'Sin versión', status: 'active', currentVersion: null },
        {
          id: 'r-dia',
          name: 'Todo el día',
          status: 'active',
          currentVersion: { ...version, frequencyMinutes: 1440, checkpoints: [] },
        },
      ],
    });
    const list = await screen.findByRole('list', { name: 'Rondas del predio' });
    expect(within(list).getByRole('button', { name: /^Sin versión/ })).toHaveTextContent(
      '0 puntos · Sin recorrido',
    );
    expect(within(list).getByRole('button', { name: /^Todo el día/ })).toHaveTextContent(
      'Todo el día · cada 1440 min · 1 ventana',
    );
  });

  it('con un solo punto, la ronda dice el singular', async () => {
    mount({
      rounds: [{ id: 'r1', name: 'Perimetral', status: 'active', currentVersion: version }],
    });
    const list = await screen.findByRole('list', { name: 'Rondas del predio' });
    expect(within(list).getByRole('button', { name: /^Perimetral/ })).toHaveTextContent(
      '1 punto · Sin recorrido',
    );
  });

  it('ronda con varias ventanas y dos puntos dice ambos en plural', async () => {
    mount({
      rounds: [
        {
          id: 'r-varias',
          name: 'Varias',
          status: 'active',
          currentVersion: {
            ...version,
            windowStartLocal: '00:00',
            windowEndLocal: '08:00',
            checkpoints: [
              { position: 0, checkpoint: { id: 'p1', name: 'p1' } },
              { position: 1, checkpoint: { id: 'p2', name: 'p2' } },
            ],
          },
        },
      ],
    });
    const list = await screen.findByRole('list', { name: 'Rondas del predio' });
    expect(within(list).getByRole('button', { name: /^Varias/ })).toHaveTextContent(
      '00:00–08:00 · cada 60 min · 8 ventanas',
    );
    expect(within(list).getByRole('button', { name: /^Varias/ })).toHaveTextContent('2 puntos');
  });

  it('editar una ronda sin versión vigente abre el editor vacío de esa ronda', async () => {
    mount({
      rounds: [{ id: 'r-sin', name: 'Sin versión', status: 'active', currentVersion: null }],
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Acciones de Sin versión' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Editar' }));
    expect(
      await screen.findByRole('heading', { name: 'Editar ronda', level: 3 }),
    ).toBeInTheDocument();
  });

  it('con puntos sin ubicación, el mapa del recorrido no arma', async () => {
    mount({
      rounds: [],
      points: [{ id: 'p1', name: 'Sin lugar' }],
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Nueva ronda' }));
    await screen.findByLabelText('Nombre');
    await user.click(screen.getByRole('button', { name: 'Sumar Sin lugar' }));
    expect(
      screen.getByText('Algunos puntos no tienen ubicación: el recorrido se armará por calles.'),
    ).toBeInTheDocument();
  });

  it('si no se puede dar de baja, avisa y la ronda sigue activa', async () => {
    mount({
      rounds: [{ id: 'r1', name: 'Perimetral', status: 'active', currentVersion: version }],
    });
    jest.mocked(apiPost).mockRejectedValueOnce(new ApiError('falla', 500));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Acciones de Perimetral' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Dar de baja' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Dar de baja la ronda' });
    await user.click(within(dialog).getByRole('button', { name: 'Confirmar baja' }));
    expect(
      await screen.findByText('No se pudo dar de baja la ronda. Intentá de nuevo.'),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('list', { name: 'Rondas del predio' })).getByRole('button', {
        name: /^Perimetral/,
      }),
    ).not.toHaveTextContent('Inactiva');
  });
});
