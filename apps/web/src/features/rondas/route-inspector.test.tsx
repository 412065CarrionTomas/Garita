import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { RouteInput } from '@garita/shared';
import { RouteInspector, type RouteInspectorProps } from './route-inspector';
import type { PartInfo } from './route-draft';
import type { RouteSelection } from './route-editor';

// Ruta de un tramo con dos partes: por calles y trazo libre, con un cambio de modo y un punto de guía.
const route: RouteInput = {
  closed: false,
  legs: [
    {
      waypoints: [[-64.205, -31.405]],
      sections: [
        { mode: 'streets', via: [] },
        { mode: 'manual', via: [[-64.207, -31.407]] },
      ],
    },
  ],
};

const parts: PartInfo[] = [
  { l: 0, s: 0, mode: 'streets', state: 'calculated', control: [] },
  { l: 0, s: 1, mode: 'manual', state: 'manual', control: [] },
];

function setup(selection: RouteSelection | null, overrides: Partial<RouteInspectorProps> = {}) {
  const props: RouteInspectorProps = {
    route,
    parts,
    selection,
    meters: [[120, 340]],
    stale: new Set(),
    pointName: (id) => `Punto ${id}`,
    pointOrder: (id) => (id === 'fuera' ? -1 : 0),
    onSetMode: jest.fn(),
    onSplit: jest.fn(),
    onMerge: jest.fn(),
    onRemoveVia: jest.fn(),
    onRemoveWaypoint: jest.fn(),
    onRemovePoint: jest.fn(),
    ...overrides,
  };
  return { ...render(<RouteInspector {...props} />), props };
}

describe('RouteInspector', () => {
  it('sin recorrido pide elegir puntos', () => {
    setup(null, { route: { closed: false, legs: [] } });
    expect(screen.getByText('Elegí dos o más puntos para armar el recorrido.')).toBeInTheDocument();
  });

  it('sin nada elegido no muestra barra', () => {
    const { container } = setup(null);
    expect(container).toBeEmptyDOMElement();
  });

  it('un punto de control de la ronda se puede quitar de la ronda', async () => {
    const { props } = setup({ kind: 'point', id: 'a' });
    expect(screen.getByText('Punto de control 1 · Punto a')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Quitar de la ronda' }));
    expect(props.onRemovePoint).toHaveBeenCalledWith('a');
  });

  it('un punto fuera de la ronda explica cómo sumarlo y no ofrece quitarlo', () => {
    setup({ kind: 'point', id: 'fuera' });
    expect(screen.getByText('Punto fuera')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Quitar de la ronda' })).not.toBeInTheDocument();
  });

  it('un cambio de modo muestra su tramo y se puede quitar o cambiar de modo', async () => {
    const { props } = setup({ kind: 'waypoint', l: 0, k: 0 });
    expect(screen.getByText(/Cambio de modo · Tramo 1 → 2/)).toBeInTheDocument();
    expect(screen.getByText(/De Por calles a Trazo libre/)).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole('switch', { name: /Cambiar de modo en este punto/ }));
    expect(props.onMerge).toHaveBeenCalledWith(0, 0);
    await user.click(screen.getByRole('button', { name: 'Eliminar punto' }));
    expect(props.onRemoveWaypoint).toHaveBeenCalledWith(0, 0);
  });

  it('un cambio de modo que no puede unirse ni quitarse lo avisa y deshabilita las acciones', () => {
    const full: RouteInput = {
      closed: true,
      legs: [
        {
          waypoints: [[-64.205, -31.405]],
          sections: [
            {
              mode: 'streets',
              via: Array.from({ length: 30 }, () => [-64.2, -31.4] as [number, number]),
            },
            {
              mode: 'manual',
              via: Array.from({ length: 30 }, () => [-64.21, -31.41] as [number, number]),
            },
          ],
        },
      ],
    };
    setup({ kind: 'waypoint', l: 0, k: 0 }, { route: full });
    expect(screen.getByRole('switch', { name: /Cambiar de modo en este punto/ })).toBeDisabled();
    expect(
      screen.getByText(/Las dos partes juntas pasarían los 48 puntos de guía/, {
        selector: 'span',
      }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Eliminar punto' })).toBeDisabled();
  });

  it('desactivar un cambio de modo dice con qué modo quedan unidas las partes', () => {
    setup({ kind: 'waypoint', l: 0, k: 0 });
    expect(
      screen.getByText(/Si lo desactivás, las dos partes se unen como Por calles/),
    ).toBeInTheDocument();
  });

  it('un punto de guía se puede partir en cambio de modo o eliminar', async () => {
    const { props } = setup({ kind: 'via', l: 0, s: 1, i: 0 });
    expect(screen.getByText(/Punto de guía 1 · Tramo 1 → 2, parte 2/)).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole('switch', { name: /Cambiar de modo en este punto/ }));
    expect(props.onSplit).toHaveBeenCalledWith(0, 1, 0);
    await user.click(screen.getByRole('button', { name: 'Eliminar punto' }));
    expect(props.onRemoveVia).toHaveBeenCalledWith(0, 1, 0);
  });

  it('un punto de guía no admite más cambios de modo si el tramo ya tiene todos', () => {
    const crowded: RouteInput = {
      closed: false,
      legs: [
        {
          waypoints: Array.from({ length: 10 }, () => [-64.2, -31.4] as [number, number]),
          sections: Array.from({ length: 11 }, () => ({
            mode: 'streets' as const,
            via: [[-64.3, -31.5] as [number, number]],
          })),
        },
      ],
    };
    setup({ kind: 'via', l: 0, s: 0, i: 0 }, { route: crowded });
    expect(screen.getByRole('switch', { name: /Cambiar de modo en este punto/ })).toBeDisabled();
    expect(screen.getByText('El tramo ya tiene 10 cambios de modo.')).toBeInTheDocument();
  });

  it('una parte por calles calculada muestra su estado y su largo', () => {
    setup({ kind: 'part', l: 0, s: 0 });
    expect(screen.getByText(/Tramo 1 → 2, parte 1 · 120 m de 460 m del tramo/)).toBeInTheDocument();
    expect(screen.getByText('Calculada.')).toBeInTheDocument();
  });

  it('una parte que falló muestra el motivo y se marca con alerta', () => {
    setup(
      { kind: 'part', l: 0, s: 0 },
      {
        parts: [
          {
            l: 0,
            s: 0,
            mode: 'streets',
            state: 'failed',
            failure: 'no_route',
            control: [],
          },
          { l: 0, s: 1, mode: 'manual', state: 'manual', control: [] },
        ],
      },
    );
    const status = screen.getByText(/Falló: No hay camino por calles entre esos puntos/);
    expect(status).toBeInTheDocument();
    // La alerta visual es el color de advertencia del estado (el icono es decorativo).
    expect(status).toHaveClass('text-warning');
  });

  it('una parte guardada recta avisa que se movió un punto desde que se trazó', () => {
    setup(
      { kind: 'part', l: 0, s: 0 },
      {
        parts: [
          { l: 0, s: 0, mode: 'streets', state: 'straight', control: [] },
          { l: 0, s: 1, mode: 'manual', state: 'manual', control: [] },
        ],
        stale: new Set([0]),
      },
    );
    expect(screen.getByText(/Guardada recta\. Se movió un punto de control/)).toBeInTheDocument();
  });

  it('una parte sin calcular, sin tramos de más, no muestra el total del tramo', () => {
    const single: RouteInput = {
      closed: false,
      legs: [{ waypoints: [], sections: [{ mode: 'streets', via: [] }] }],
    };
    setup(
      { kind: 'part', l: 0, s: 0 },
      {
        route: single,
        parts: [{ l: 0, s: 0, mode: 'streets', state: 'pending', control: [] }],
        meters: [[80]],
      },
    );
    expect(screen.getByText(/^Tramo 1 → 2 · 80 m$/)).toBeInTheDocument();
    expect(screen.getByText('Sin calcular.')).toBeInTheDocument();
  });

  it('cambiar el modo de la parte lo informa con su nuevo valor', async () => {
    const { props } = setup({ kind: 'part', l: 0, s: 1 });
    expect(screen.getByRole('group', { name: 'Modo de Tramo 1 → 2, parte 2' })).toBeInTheDocument();
    await userEvent
      .setup()
      .click(
        within(screen.getByRole('group', { name: 'Modo de Tramo 1 → 2, parte 2' })).getByRole(
          'button',
          { name: 'Por calles' },
        ),
      );
    expect(props.onSetMode).toHaveBeenCalledWith(0, 1, 'streets');
  });

  it('una parte sin datos del tramo no muestra la barra', () => {
    const { container } = setup({ kind: 'part', l: 3, s: 0 });
    expect(container).toBeEmptyDOMElement();
  });

  it('la cantidad de puntos de guía de la parte se cuenta sobre el tope', () => {
    setup({ kind: 'part', l: 0, s: 1 });
    expect(screen.getByText(/Puntos de guía 1 de 48/)).toBeInTheDocument();
  });
});
