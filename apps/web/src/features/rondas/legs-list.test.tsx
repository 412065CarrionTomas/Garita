import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { RouteInput } from '@garita/shared';
import { LegsList } from './legs-list';
import type { PartInfo } from './route-draft';
import type { RouteSelection } from './route-editor';

// Tramo 1 con dos partes (la primera con un punto de guía) y tramo 2 de una sola parte.
const route: RouteInput = {
  closed: false,
  legs: [
    {
      waypoints: [[-64.205, -31.405]],
      sections: [
        { mode: 'streets', via: [[-64.203, -31.403]] },
        { mode: 'manual', via: [] },
      ],
    },
    { waypoints: [], sections: [{ mode: 'streets', via: [] }] },
  ],
};

const parts: PartInfo[] = [
  { l: 0, s: 0, mode: 'streets', state: 'failed', control: [] },
  { l: 0, s: 1, mode: 'manual', state: 'manual', control: [] },
  { l: 1, s: 0, mode: 'streets', state: 'pending', control: [] },
];

function setup(overrides: Partial<Parameters<typeof LegsList>[0]> = {}) {
  const props = {
    route,
    parts,
    meters: [900, 400],
    selection: null as RouteSelection | null,
    expanded: new Set<string>(),
    collapsed: new Set<number>(),
    onToggleLeg: jest.fn(),
    onToggle: jest.fn(),
    onSelect: jest.fn(),
    onAddGuide: jest.fn(),
    onAddModeChange: jest.fn(),
    onRemoveGuide: jest.fn(),
    ...overrides,
  };
  render(<LegsList {...props} />);
  return props;
}

describe('LegsList', () => {
  it('sin tramos pide sumar puntos en Orden', () => {
    setup({ route: { closed: false, legs: [] }, parts: [], meters: [] });
    expect(
      screen.getByText('Sumá dos o más puntos en la pestaña Orden para armar los tramos.'),
    ).toBeInTheDocument();
  });

  it('un tramo plegado resume cuántas partes tiene', () => {
    setup({ collapsed: new Set([0]) });
    const toggle = screen.getByRole('button', { name: /Tramo 1 → 2/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveTextContent('Tramo 1 → 2 · 2 partes');
    expect(toggle).toHaveTextContent('900 m');
  });

  it('elegir una parte del tramo la informa con su estado y sus puntos de guía', async () => {
    const props = setup();
    const user = userEvent.setup();
    const first = screen.getByRole('button', { name: /Por calles · Parte 1 de 2/ });
    expect(first).toHaveTextContent('Falló');
    expect(first).toHaveTextContent('1 punto de guía');
    await user.click(first);
    expect(props.onSelect).toHaveBeenCalledWith({ kind: 'part', l: 0, s: 0 });
  });

  it('la parte elegida queda marcada y el tramo de una sola parte no lleva numeración', () => {
    setup({ selection: { kind: 'part', l: 1, s: 0 } });
    const single = screen.getAllByRole('button', { name: /^Por calles/ }).at(-1);
    if (!single) throw new Error('Sin parte de un solo tramo');
    expect(single).toHaveAttribute('aria-pressed', 'true');
    expect(single).not.toHaveTextContent('Parte 1 de 1');
    expect(screen.getByRole('button', { name: /Por calles · Parte 1 de 2/ })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });

  it('desplegar los puntos de guía muestra su lista numerada y permite elegir o quitar uno', async () => {
    const props = setup({ expanded: new Set(['0-0']) });
    const user = userEvent.setup();
    const list = screen.getByRole('list', { name: 'Puntos de guía de Tramo 1 → 2, parte 1' });
    await user.click(within(list).getByRole('button', { name: /Punto de guía/ }));
    expect(props.onSelect).toHaveBeenCalledWith({ kind: 'via', l: 0, s: 0, i: 0 });
    await user.click(
      screen.getByRole('button', { name: 'Eliminar punto de guía 1 de Tramo 1 → 2, parte 1' }),
    );
    expect(props.onRemoveGuide).toHaveBeenCalledWith(0, 0, 0);
  });

  it('el botón de puntos de guía alterna su despliegue', async () => {
    const props = setup();
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Ver puntos de guía de Tramo 1 → 2, parte 1' }));
    expect(props.onToggle).toHaveBeenCalledWith(0, 0);
  });

  it('suma un punto de guía a la parte y, en la última, el otro modo al final', async () => {
    const props = setup();
    const user = userEvent.setup();
    await user.click(
      screen.getByRole('button', { name: 'Sumar punto de guía a Tramo 1 → 2, parte 2' }),
    );
    expect(props.onAddGuide).toHaveBeenCalledWith(0, 1);
    await user.click(
      screen.getByRole('button', { name: 'Sumar Trazo libre al final de Tramo 2 → 3' }),
    );
    expect(props.onAddModeChange).toHaveBeenCalledWith(1, 0);
  });

  it('el «+» de puntos de guía se apaga al llegar al tope', () => {
    setup({
      route: {
        closed: false,
        legs: [
          {
            waypoints: [],
            sections: [
              {
                mode: 'streets',
                via: Array.from({ length: 48 }, () => [-64.2, -31.4] as [number, number]),
              },
            ],
          },
        ],
      },
      parts: [{ l: 0, s: 0, mode: 'streets', state: 'calculated', control: [] }],
      meters: [100],
    });
    expect(
      screen.getByRole('button', { name: 'Sumar punto de guía a Tramo 1 → 2' }),
    ).toBeDisabled();
  });

  it('un tramo con muchos cambios de modo no suma otro al final', () => {
    setup({
      route: {
        closed: false,
        legs: [
          {
            waypoints: Array.from({ length: 10 }, () => [-64.2, -31.4] as [number, number]),
            sections: Array.from({ length: 11 }, () => ({ mode: 'streets' as const, via: [] })),
          },
        ],
      },
      parts: [],
      meters: [100],
    });
    expect(screen.getByRole('button', { name: /^Sumar Trazo libre al final de/ })).toBeDisabled();
  });
});
