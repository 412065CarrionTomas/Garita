import type { ComponentProps } from 'react';
import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { RoundRoute, RoundRoutePreviewResponse } from '@garita/shared';
import { renderWithQueryClient } from '@/test/render';
import { ApiError, apiPatch, apiPost } from '@/lib/api-client';
import { RouteEditor, type RouteEditorProps } from './route-editor';
import { RoundEditor, type EditorRound } from './round-editor';

jest.mock('@/lib/api-client', () => ({
  ApiError: jest.requireActual<{ ApiError: unknown }>('@/lib/api-client').ApiError,
  apiPatch: jest.fn(() => Promise.resolve({ id: 'round-1' })),
  apiPost: jest.fn(() => Promise.resolve({ id: 'round-1' })),
}));
// El mapa no se dibuja en jsdom: el editor le pasa los handlers y el test los invoca.
jest.mock('./route-editor', () => ({ RouteEditor: jest.fn(() => null) }));

const points = [
  { id: 'p1', name: 'Portón', latitude: -31.4, longitude: -64.2 },
  { id: 'p2', name: 'Depósito', latitude: -31.41, longitude: -64.21 },
  { id: 'p3', name: 'Garita', latitude: -31.402, longitude: -64.202 },
];

/** Recorrido guardado para dos puntos cerrados: p1 → p2 → p1, por calles y sin puntos de guía. */
function savedRoute(from: [number, number] = [-64.2, -31.4]): RoundRoute {
  const a: [number, number] = [-64.2, -31.4];
  const b: [number, number] = [-64.21, -31.41];
  const section = (start: [number, number], end: [number, number]) => ({
    mode: 'streets' as const,
    via: [],
    geometry: [start, end],
    fallback: false,
  });
  return {
    v: 1,
    closed: true,
    legs: [
      { from, to: b, waypoints: [], sections: [section(from, b)] },
      { from: b, to: a, waypoints: [], sections: [section(b, a)] },
    ],
  };
}

function editRound(
  overrides: Partial<NonNullable<EditorRound['currentVersion']>> = {},
): EditorRound {
  return {
    id: 'round-1',
    name: 'Perimetral',
    currentVersion: {
      frequencyMinutes: 120,
      windowStartLocal: '22:00',
      windowEndLocal: '06:00',
      graceMinutes: 15,
      checkpoints: [
        { checkpoint: { id: 'p1', name: 'Portón' } },
        { checkpoint: { id: 'p2', name: 'Depósito' } },
      ],
      ...overrides,
    },
  };
}

function renderEditor(overrides: Partial<ComponentProps<typeof RoundEditor>> = {}) {
  const onClose = jest.fn();
  const view = renderWithQueryClient(
    <RoundEditor
      siteId="site-1"
      points={points}
      sharedIds={new Set()}
      onClose={onClose}
      {...overrides}
    />,
  );
  return { onClose, ...view };
}

/** Props del último render del mapa: los handlers que el editor le da al recorrido. */
function mapProps(): RouteEditorProps {
  const props = jest.mocked(RouteEditor).mock.lastCall?.[0];
  if (!props) throw new Error('El mapa no se renderizó');
  return props;
}

/** Corre un handler del mapa dentro de act, con los props más recientes. */
function onMap(run: (props: RouteEditorProps) => void) {
  act(() => {
    run(mapProps());
  });
}

const routeOf = () => mapProps().route;

/** Respuesta de «Calcular por calles» con las partes ya calculadas. */
function previewResponse(
  failures: RoundRoutePreviewResponse['failures'] = [],
): RoundRoutePreviewResponse {
  return {
    route: {
      ...savedRoute(),
      legs: savedRoute().legs.map((leg) => ({
        ...leg,
        sections: leg.sections.map((section) => ({ ...section, geometry: section.geometry })),
      })),
    },
    failures,
  };
}

async function sumar(user: ReturnType<typeof userEvent.setup>, ...names: string[]) {
  for (const name of names) {
    await user.click(screen.getByRole('button', { name: `Sumar ${name}` }));
  }
}

afterEach(() => {
  jest.clearAllMocks();
  // Un *Once sin consumir no pasa al siguiente test; la API vuelve a su respuesta por defecto.
  jest.mocked(apiPost).mockReset().mockResolvedValue({ id: 'round-1' });
  jest.mocked(apiPatch).mockReset().mockResolvedValue({ id: 'round-1' });
  jest.restoreAllMocks();
});

describe('RoundEditor', () => {
  it('una ronda nueva arranca vacía y se guarda con su nombre, puntos y horario', async () => {
    const { onClose } = renderEditor();
    const user = userEvent.setup();
    expect(screen.getByRole('heading', { name: 'Nueva ronda', level: 3 })).toBeInTheDocument();
    await user.type(screen.getByLabelText('Nombre'), 'Perimetral');
    await sumar(user, 'Portón', 'Depósito');
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(apiPost).toHaveBeenCalledWith(
      '/predios/site-1/rondas',
      expect.objectContaining({
        name: 'Perimetral',
        checkpointIds: ['p1', 'p2'],
        frequencyMinutes: 120,
        windowStartLocal: '22:00',
        windowEndLocal: '06:00',
        graceMinutes: 15,
        speedProfile: null,
      }),
      expect.anything(),
      expect.anything(),
    );
    expect(onClose).toHaveBeenCalledWith('Ronda creada.');
  });

  it('una ronda sin ubicación de todos sus puntos no arma el mapa y avisa', () => {
    renderEditor({
      points: [...points, { id: 'p4', name: 'Sin lugar' }],
      round: editRound({
        checkpoints: [
          { checkpoint: { id: 'p1', name: 'Portón' } },
          { checkpoint: { id: 'p4', name: 'Sin lugar' } },
        ],
      }),
    });
    expect(
      screen.getByText('Algunos puntos no tienen ubicación: el recorrido se armará por calles.'),
    ).toBeInTheDocument();
    expect(jest.mocked(RouteEditor)).not.toHaveBeenCalled();
  });

  describe('edición', () => {
    it('edita una ronda con su recorrido guardado', () => {
      renderEditor({
        round: editRound({ route: savedRoute() }),
      });
      expect(screen.getByRole('heading', { name: 'Editar ronda', level: 3 })).toBeInTheDocument();
      expect(screen.getByLabelText('Nombre')).toHaveValue('Perimetral');
      expect(mapProps().route.legs).toHaveLength(2);
      expect(mapProps().route.legs[0]?.sections[0]?.mode).toBe('streets');
    });

    it('un turno programado en singular y en plural', () => {
      const { unmount } = renderEditor({
        round: { ...editRound(), scheduledShifts: 1 },
      });
      expect(
        screen.getByText(/Los cambios se aplican al turno programado con esta ronda/),
      ).toBeInTheDocument();
      unmount();
      renderEditor({ round: { ...editRound(), scheduledShifts: 3 } });
      expect(
        screen.getByText(/Los cambios se aplican a los 3 turnos programados/),
      ).toBeInTheDocument();
    });

    it('si el recorrido guardado ya no coincide con los puntos, las partes por calles avisan', () => {
      renderEditor({ round: editRound({ route: savedRoute([-64.3, -31.5]) }) });
      expect(screen.getByRole('list', { name: 'Orden de puntos' })).toHaveTextContent(
        'se movió un punto',
      );
    });

    it('si el recorrido guardado coincide, no hay avisos de movimiento', () => {
      renderEditor({ round: editRound({ route: savedRoute() }) });
      expect(screen.getByRole('list', { name: 'Orden de puntos' })).not.toHaveTextContent(
        'se movió un punto',
      );
    });

    it('si el recorrido guardado no es válido se arma de nuevo por defecto', () => {
      renderEditor({ round: editRound({ route: { nope: true } }) });
      expect(mapProps().route.legs).toHaveLength(2);
    });

    it('si el recorrido guardado es de otra cantidad de puntos, el primer tramo conserva lo guardado', () => {
      // Primer tramo por trazo libre: si se descartara el recorrido guardado, volvería a «streets».
      const saved = savedRoute();
      const manualFirst: RoundRoute = {
        ...saved,
        legs: saved.legs.map((leg, l) =>
          l === 0
            ? { ...leg, sections: leg.sections.map((s) => ({ ...s, mode: 'manual' as const })) }
            : leg,
        ),
      };
      renderEditor({
        round: editRound({
          route: manualFirst,
          checkpoints: [
            { checkpoint: { id: 'p1', name: 'Portón' } },
            { checkpoint: { id: 'p2', name: 'Depósito' } },
            { checkpoint: { id: 'p3', name: 'Garita' } },
          ],
        }),
      });
      expect(mapProps().route.legs).toHaveLength(3);
      expect(mapProps().route.legs[0]?.sections[0]?.mode).toBe('manual');
    });

    it('la velocidad guardada se muestra en el campo', () => {
      renderEditor({ round: editRound({ speedProfile: 'bicycle' }) });
      expect(screen.getByRole('combobox', { name: 'Velocidad' })).toHaveValue('bicycle');
    });

    it('una velocidad personalizada guardada muestra su valor', () => {
      renderEditor({ round: editRound({ speedProfile: 'custom', maxSpeedKmh: 18 }) });
      expect(screen.getByLabelText('Velocidad personalizada (km/h)')).toHaveValue(18);
    });
  });

  describe('deshacer y salir', () => {
    it('Ctrl+Z deshace el último cambio de puntos y Ctrl+Shift+Z no', async () => {
      renderEditor();
      const user = userEvent.setup();
      await sumar(user, 'Portón');
      expect(screen.getByRole('list', { name: 'Orden de puntos' }).children).toHaveLength(1);
      fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true, shiftKey: true });
      expect(screen.getByRole('list', { name: 'Orden de puntos' }).children).toHaveLength(1);
      fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
      expect(screen.getByRole('list', { name: 'Orden de puntos' }).children).toHaveLength(0);
    });

    it('quitar un punto de la ronda lo devuelve a la lista de afuera', async () => {
      renderEditor();
      const user = userEvent.setup();
      await sumar(user, 'Portón');
      await user.click(screen.getByRole('button', { name: 'Quitar Portón' }));
      expect(screen.getByRole('list', { name: 'Puntos fuera de la ronda' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Sumar Portón' })).toBeInTheDocument();
    });

    it('sin cambios, Cancelar sale sin pedir confirmación', async () => {
      const confirm = jest.spyOn(window, 'confirm');
      const { onClose } = renderEditor();
      await userEvent.setup().click(screen.getByRole('button', { name: 'Cancelar' }));
      expect(confirm).not.toHaveBeenCalled();
      expect(onClose).toHaveBeenCalledWith();
    });

    it('si cambió solo el horario, Cancelar pide confirmación', async () => {
      const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);
      const { onClose } = renderEditor({ round: editRound() });
      const user = userEvent.setup();
      await user.clear(screen.getByLabelText('Inicio de franja'));
      await user.type(screen.getByLabelText('Inicio de franja'), '23:00');
      await user.click(screen.getByRole('button', { name: 'Cancelar' }));
      expect(confirm).toHaveBeenCalledWith('¿Descartar los cambios de la ronda?');
      expect(onClose).not.toHaveBeenCalled();
    });

    it('un cambio de velocidad sin guardar pide confirmación al salir', async () => {
      const confirm = jest.spyOn(window, 'confirm').mockReturnValue(true);
      const { onClose } = renderEditor({ round: editRound({ speedProfile: 'walking' }) });
      const user = userEvent.setup();
      await user.selectOptions(screen.getByRole('combobox', { name: 'Velocidad' }), 'vehicle');
      await user.click(screen.getByRole('button', { name: 'Cancelar' }));
      expect(confirm).toHaveBeenCalled();
      expect(onClose).toHaveBeenCalled();
    });
  });

  describe('atajos de teclado', () => {
    it('E pasa a sumar puntos, V vuelve a seleccionar y Escape limpia la selección', () => {
      renderEditor({ round: editRound() });
      fireEvent.keyDown(document.body, { key: 'e' });
      expect(mapProps().tool).toBe('chain');
      fireEvent.keyDown(document.body, { key: 'v' });
      expect(mapProps().tool).toBe('select');
      onMap((props) => {
        props.onSelect?.({ kind: 'point', id: 'p1' });
      });
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(mapProps().tool).toBe('select');
      expect(mapProps().selection).toBeNull();
    });

    it('las teclas con Ctrl, Alt o Meta no cambian la herramienta', () => {
      renderEditor({ round: editRound() });
      fireEvent.keyDown(document.body, { key: 'e', altKey: true });
      fireEvent.keyDown(document.body, { key: 'e', ctrlKey: true });
      fireEvent.keyDown(document.body, { key: 'e', metaKey: true });
      expect(mapProps().tool).toBe('select');
    });

    it('en un campo de texto las teclas son del campo', () => {
      renderEditor({ round: editRound() });
      fireEvent.keyDown(screen.getByLabelText('Nombre'), { key: 'e' });
      expect(mapProps().tool).toBe('select');
    });

    it('con un diálogo abierto las teclas son del diálogo', () => {
      renderEditor({ round: editRound() });
      const dialog = document.createElement('div');
      dialog.setAttribute('role', 'dialog');
      document.body.append(dialog);
      try {
        fireEvent.keyDown(document.body, { key: 'e' });
      } finally {
        dialog.remove();
      }
      expect(mapProps().tool).toBe('select');
    });

    it('un evento sin elemento de origen también se atiende', () => {
      renderEditor({ round: editRound() });
      fireEvent.keyDown(window, { key: 'e' });
      expect(mapProps().tool).toBe('chain');
    });

    it('Ctrl+Z sin nada para deshacer no hace nada', () => {
      renderEditor({ round: editRound() });
      fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
      expect(screen.getByRole('list', { name: 'Orden de puntos' }).children).toHaveLength(2);
    });
  });

  describe('clic sobre un punto en el mapa', () => {
    it('en seleccionar, un punto de control pasa a ser lo elegido y lo muestra en Orden', () => {
      renderEditor({ round: editRound() });
      onMap((props) => {
        props.onPointClick?.('p1');
      });
      expect(mapProps().selection).toEqual({ kind: 'point', id: 'p1' });
    });

    it('con la herramienta de sumar, un punto del predio se suma al final', async () => {
      renderEditor({ round: editRound() });
      await userEvent
        .setup()
        .click(screen.getByRole('button', { name: 'Sumar puntos de control' }));
      onMap((props) => {
        props.onPointClick?.('p3');
      });
      expect(routeOf().legs).toHaveLength(3);
      expect(screen.getByRole('list', { name: 'Orden de puntos' }).children).toHaveLength(3);
    });

    it('con la herramienta de sumar, el último punto de la ronda se quita', async () => {
      renderEditor({ round: editRound() });
      await userEvent
        .setup()
        .click(screen.getByRole('button', { name: 'Sumar puntos de control' }));
      onMap((props) => {
        props.onPointClick?.('p2');
      });
      expect(screen.getByRole('list', { name: 'Orden de puntos' }).children).toHaveLength(1);
    });

    it('con la herramienta de sumar, un punto ya en la ronda que no es el último se elige', async () => {
      renderEditor({ round: editRound() });
      await userEvent
        .setup()
        .click(screen.getByRole('button', { name: 'Sumar puntos de control' }));
      onMap((props) => {
        props.onPointClick?.('p1');
      });
      expect(mapProps().selection).toEqual({ kind: 'point', id: 'p1' });
      expect(screen.getByRole('list', { name: 'Orden de puntos' }).children).toHaveLength(2);
    });
  });

  describe('puntos de guía desde el mapa', () => {
    it('tocar la línea suma un punto de guía y lo elige', () => {
      renderEditor({ round: editRound() });
      onMap((props) => {
        props.onAddVia?.(0, 0, [-64.2005, -31.4005]);
      });
      expect(routeOf().legs[0]?.sections[0]?.via).toHaveLength(1);
      expect(mapProps().selection).toEqual({ kind: 'via', l: 0, s: 0, i: 0 });
    });

    it('con el tope de puntos de guía, avisa y no suma más', () => {
      renderEditor({ round: editRound() });
      for (let i = 0; i < 48; i++) {
        onMap((props) => {
          props.onAddVia?.(0, 0, [-64.2 - i * 0.0001, -31.4 - i * 0.00001]);
        });
      }
      expect(routeOf().legs[0]?.sections[0]?.via).toHaveLength(48);
      onMap((props) => {
        props.onAddVia?.(0, 0, [-64.3, -31.5]);
      });
      expect(routeOf().legs[0]?.sections[0]?.via).toHaveLength(48);
      expect(screen.getByText('Una parte admite hasta 48 puntos de guía.')).toBeInTheDocument();
    });

    it('arrastrar un punto de guía lo mueve', () => {
      renderEditor({ round: editRound() });
      onMap((props) => {
        props.onAddVia?.(0, 0, [-64.2005, -31.4005]);
      });
      onMap((props) => {
        props.onRouteChange?.({
          ...routeOf(),
          legs: routeOf().legs.map((leg, l) =>
            l === 0
              ? {
                  ...leg,
                  sections: leg.sections.map((s, i) =>
                    i === 0 ? { ...s, via: [[-64.25, -31.45]] } : s,
                  ),
                }
              : leg,
          ),
        });
      });
      expect(routeOf().legs[0]?.sections[0]?.via).toEqual([[-64.25, -31.45]]);
    });

    it('elegir una parte desde el mapa la muestra en Tramos', () => {
      renderEditor({ round: editRound() });
      onMap((props) => {
        props.onSelect?.({ kind: 'part', l: 1, s: 0 });
      });
      expect(mapProps().selection).toEqual({ kind: 'part', l: 1, s: 0 });
      expect(screen.getByRole('button', { name: 'Tramos' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    });

    it('elegir un punto de guía desde el mapa despliega su tramo en la lista', async () => {
      renderEditor({ round: editRound() });
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Tramos' }));
      const leg = screen.getByRole('button', { name: /^Tramo 1 → 2/ });
      await user.click(leg);
      expect(leg).toHaveAttribute('aria-expanded', 'false');
      onMap((props) => {
        props.onAddVia?.(0, 0, [-64.2005, -31.4005]);
      });
      expect(leg).toHaveAttribute('aria-expanded', 'true');
      expect(mapProps().selection).toEqual({ kind: 'via', l: 0, s: 0, i: 0 });
    });
  });

  describe('cálculo por calles', () => {
    it('calcula las partes por calles y avisa cuántas quedaron', async () => {
      jest.mocked(apiPost).mockResolvedValueOnce(previewResponse());
      renderEditor({ round: editRound() });
      await userEvent.setup().click(screen.getByRole('button', { name: 'Calcular por calles' }));
      expect(apiPost).toHaveBeenCalledWith(
        '/rondas/ruteo-previsualizar',
        expect.objectContaining({ siteId: 'site-1', checkpointIds: ['p1', 'p2'] }),
        expect.anything(),
        expect.anything(),
      );
      expect(await screen.findByText('Se calcularon las 2 partes por calles.')).toBeInTheDocument();
    });

    it('si alguna parte falla, avisa cuáles no se pudieron calcular y por qué', async () => {
      jest
        .mocked(apiPost)
        .mockResolvedValueOnce(previewResponse([{ leg: 0, section: 0, reason: 'no_route' }]));
      renderEditor({ round: editRound() });
      await userEvent.setup().click(screen.getByRole('button', { name: 'Calcular por calles' }));
      expect(
        await screen.findByText(
          /Se calcularon 1 de 2 partes por calles\. 1 no se pudieron calcular/,
        ),
      ).toBeInTheDocument();
    });

    it('si el servicio de ruteo no responde, avisa y no cambia el recorrido', async () => {
      jest.mocked(apiPost).mockRejectedValueOnce(new Error('caído'));
      renderEditor({ round: editRound() });
      await userEvent.setup().click(screen.getByRole('button', { name: 'Calcular por calles' }));
      expect(
        await screen.findByText(
          'No se pudo calcular el recorrido. Tu recorrido no se modificó: reintentá.',
        ),
      ).toBeInTheDocument();
    });

    it('si cambió el perfil de velocidad mientras calculaba, descarta la respuesta', async () => {
      let resolve: (value: RoundRoutePreviewResponse) => void = () => undefined;
      jest.mocked(apiPost).mockReturnValueOnce(
        new Promise<RoundRoutePreviewResponse>((done) => {
          resolve = done;
        }),
      );
      renderEditor({ round: editRound() });
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Calcular por calles' }));
      await user.selectOptions(screen.getByRole('combobox', { name: 'Velocidad' }), 'vehicle');
      expect(screen.getByRole('button', { name: 'Calculando…' })).toBeInTheDocument();
      act(() => {
        resolve(previewResponse());
      });
      // El botón vuelve a su texto cuando la mutación ya corrió sus callbacks.
      await screen.findByRole('button', { name: 'Calcular por calles' });
      expect(screen.queryByText(/Se calcularon las/)).not.toBeInTheDocument();
    });

    it('si cambió el perfil mientras falla, descarta el error también', async () => {
      let reject: (reason: unknown) => void = () => undefined;
      jest.mocked(apiPost).mockReturnValueOnce(
        new Promise<RoundRoutePreviewResponse>((_done, fail) => {
          reject = fail;
        }),
      );
      renderEditor({ round: editRound() });
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Calcular por calles' }));
      await user.selectOptions(screen.getByRole('combobox', { name: 'Velocidad' }), 'bicycle');
      expect(screen.getByRole('button', { name: 'Calculando…' })).toBeInTheDocument();
      act(() => {
        reject(new Error('caído'));
      });
      await screen.findByRole('button', { name: 'Calcular por calles' });
      expect(screen.queryByText(/No se pudo calcular el recorrido/)).not.toBeInTheDocument();
    });

    it('sin partes por calles sin calcular, el botón no calcula', () => {
      renderEditor({ round: editRound({ route: savedRoute() }) });
      expect(screen.getByRole('button', { name: 'Calcular por calles' })).toBeDisabled();
    });
  });

  describe('errores al guardar', () => {
    it('un error inesperado al guardar se muestra en el aviso de arriba', async () => {
      jest.mocked(apiPatch).mockRejectedValueOnce(new Error('sin red'));
      renderEditor({ round: editRound() });
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Guardar' }));
      expect(
        await screen.findByText('No se pudo guardar la ronda. Verificá los puntos y el nombre.'),
      ).toBeInTheDocument();
    });

    it('un 422 que no trae ninguno de los cuerpos conocidos cae en el mismo aviso', async () => {
      jest.mocked(apiPatch).mockRejectedValueOnce(new ApiError('raro', 422, { foo: 1 }));
      renderEditor({ round: editRound() });
      await userEvent.setup().click(screen.getByRole('button', { name: 'Guardar' }));
      expect(
        await screen.findByText('No se pudo guardar la ronda. Verificá los puntos y el nombre.'),
      ).toBeInTheDocument();
    });

    it('un 422 de fallas de ruteo muestra el aviso y se puede cerrar', async () => {
      jest.mocked(apiPost).mockRejectedValueOnce(
        new ApiError('422', 422, {
          message: 'No se pudo calcular',
          failures: [{ leg: 0, section: 0, reason: 'unreachable_point' }],
        }),
      );
      renderEditor();
      const user = userEvent.setup();
      await user.type(screen.getByLabelText('Nombre'), 'Perimetral');
      await sumar(user, 'Portón', 'Depósito');
      await user.click(screen.getByRole('button', { name: 'Guardar' }));
      const dialog = await screen.findByRole('alertdialog', {
        name: 'No se pudo calcular el recorrido',
      });
      await user.click(within(dialog).getByRole('button', { name: 'Cerrar' }));
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });

    it('turnos sin ventanas: se puede cerrar el aviso sin guardar', async () => {
      jest.mocked(apiPatch).mockRejectedValueOnce(
        new ApiError('422', 422, {
          code: 'SHIFTS_WITHOUT_WINDOWS',
          message: 'x',
          timezone: 'UTC',
          total: 1,
          shifts: [{ startsAt: '2026-12-01T10:00:00.000Z', endsAt: '2026-12-01T11:00:00.000Z' }],
        }),
      );
      renderEditor({ round: editRound() });
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Guardar' }));
      const dialog = await screen.findByRole('alertdialog', { name: 'Turnos sin ventanas' });
      expect(within(dialog).getByText(/1 turno programado queda sin ventanas/)).toBeInTheDocument();
      await user.click(within(dialog).getByRole('button', { name: 'Cerrar' }));
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      expect(apiPatch).toHaveBeenCalledTimes(1);
    });

    it('turnos que cortan una vuelta: el aviso lista los que no se ven y permite guardar igual', async () => {
      jest.mocked(apiPatch).mockRejectedValueOnce(
        new ApiError('422', 422, {
          code: 'SHIFTS_MISALIGNED',
          message: 'x',
          timezone: 'UTC',
          total: 3,
          shifts: [{ startsAt: '2026-12-01T10:00:00.000Z', endsAt: '2026-12-01T11:00:00.000Z' }],
        }),
      );
      renderEditor({ round: editRound() });
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Guardar' }));
      const dialog = await screen.findByRole('alertdialog', {
        name: 'Turnos que cortan una vuelta',
      });
      expect(
        within(dialog).getByText(/3 turnos programados quedan cortando una vuelta/),
      ).toBeInTheDocument();
      expect(within(dialog).getByText('y 2 más.')).toBeInTheDocument();
      await user.click(within(dialog).getByRole('button', { name: 'Guardar igual' }));
      expect(apiPatch).toHaveBeenLastCalledWith(
        '/rondas/round-1',
        expect.objectContaining({ allowMisalignedShifts: true }),
        expect.anything(),
        expect.anything(),
      );
    });

    it('turnos que cortan una vuelta en singular: el aviso con un solo turno no lista más', async () => {
      jest.mocked(apiPatch).mockRejectedValueOnce(
        new ApiError('422', 422, {
          code: 'SHIFTS_MISALIGNED',
          message: 'x',
          timezone: 'UTC',
          total: 1,
          shifts: [{ startsAt: '2026-12-01T10:00:00.000Z', endsAt: '2026-12-01T11:00:00.000Z' }],
        }),
      );
      renderEditor({ round: editRound() });
      await userEvent.setup().click(screen.getByRole('button', { name: 'Guardar' }));
      const dialog = await screen.findByRole('alertdialog', {
        name: 'Turnos que cortan una vuelta',
      });
      expect(
        within(dialog).getByText(/1 turno programado queda cortando una vuelta/),
      ).toBeInTheDocument();
      expect(within(dialog).queryByText(/y \d+ más/)).not.toBeInTheDocument();
    });

    it('con dos o más errores, el aviso de arriba los lista todos', async () => {
      renderEditor();
      await userEvent.setup().click(screen.getByRole('button', { name: 'Guardar' }));
      const alert = await screen.findByRole('alert', { name: 'Errores del formulario' });
      expect(within(alert).getByText('Sumá al menos un punto a la ronda.')).toBeInTheDocument();
      // Dos errores: los dos se listan (el del nombre lo pone zod, por eso se cuentan los párrafos).
      expect(within(alert).getAllByText(/./, { selector: 'p' })).toHaveLength(2);
    });

    it('un error de puntos se muestra junto al listado de Orden', async () => {
      renderEditor();
      const user = userEvent.setup();
      await user.type(screen.getByLabelText('Nombre'), 'Perimetral');
      await user.click(screen.getByRole('button', { name: 'Guardar' }));
      expect(await screen.findByText('Sumá al menos un punto a la ronda.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Orden' })).toHaveAttribute('aria-pressed', 'true');
    });
  });

  describe('listas', () => {
    it('la búsqueda filtra los puntos del predio por nombre', async () => {
      renderEditor();
      const user = userEvent.setup();
      await user.type(screen.getByRole('textbox', { name: 'Buscar punto' }), 'gar');
      expect(screen.getByRole('button', { name: 'Sumar Garita' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Sumar Portón' })).not.toBeInTheDocument();
    });

    it('elegir un punto de la lista Orden lo muestra en el mapa', async () => {
      renderEditor({ round: editRound() });
      const list = screen.getByRole('list', { name: 'Orden de puntos' });
      await userEvent.setup().click(within(list).getByRole('button', { name: /^Portón/ }));
      expect(mapProps().selection).toEqual({ kind: 'point', id: 'p1' });
    });

    it('subir y bajar puntos los reordena', async () => {
      renderEditor({ round: editRound() });
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Bajar Portón' }));
      expect(mapProps().selected).toEqual(['p2', 'p1']);
      await user.click(screen.getByRole('button', { name: 'Subir Portón' }));
      expect(mapProps().selected).toEqual(['p1', 'p2']);
    });

    it('un punto compartido con otra ronda lo indica en la lista', () => {
      renderEditor({ round: editRound(), sharedIds: new Set(['p1']) });
      expect(screen.getByRole('list', { name: 'Orden de puntos' })).toHaveTextContent('compartido');
    });

    it('la pestaña Tramos muestra la cantidad de tramos y su largo', async () => {
      renderEditor({ round: editRound() });
      await userEvent.setup().click(screen.getByRole('button', { name: 'Tramos' }));
      expect(screen.getByText(/^2 · /)).toBeInTheDocument();
    });
  });

  describe('avisos flotantes', () => {
    it('al duplicar, avisa los puntos dados de baja que no se copiaron', () => {
      renderEditor({
        round: editRound({
          checkpoints: [
            { checkpoint: { id: 'p1', name: 'Portón' } },
            { checkpoint: { id: 'baja', name: 'Antiguo' } },
          ],
        }),
        copy: true,
      });
      expect(screen.getByText('Duplicar ronda', { selector: 'h3' })).toBeInTheDocument();
      expect(screen.getByText(/No se copiaron puntos dados de baja: Antiguo/)).toBeInTheDocument();
    });
  });
});
