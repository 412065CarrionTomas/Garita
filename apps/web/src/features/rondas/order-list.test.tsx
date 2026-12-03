import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { RouteInput } from '@garita/shared';
import { OrderList } from './order-list';
import type { PartInfo } from './route-draft';

const names: Record<string, string> = { a: 'Portón', b: 'Depósito', c: 'Garita' };
const route: RouteInput = {
  closed: false,
  legs: [
    { waypoints: [], sections: [{ mode: 'streets', via: [] }] },
    { waypoints: [], sections: [{ mode: 'streets', via: [] }] },
  ],
};
const parts: PartInfo[] = [
  { l: 0, s: 0, mode: 'streets', state: 'failed', control: [] },
  { l: 1, s: 0, mode: 'streets', state: 'pending', control: [] },
];

/** Botón del punto en la lista (su texto empieza con el nombre; los de subir, bajar y quitar no). */
function focusButton(name: string) {
  return within(screen.getByRole('list', { name: 'Orden de puntos' })).getByRole('button', {
    name: new RegExp(`^${name}`),
  });
}

function setup(overrides: Partial<Parameters<typeof OrderList>[0]> = {}) {
  const props = {
    selected: ['a', 'b'],
    outside: [{ id: 'c', name: 'Garita' }],
    visible: () => true,
    nameOf: (id: string) => names[id] ?? '',
    route,
    meters: [1500, 0],
    parts,
    stale: new Set<number>(),
    sharedIds: new Set<string>(),
    focusId: null,
    onFocus: jest.fn(),
    onMove: jest.fn(),
    onRemove: jest.fn(),
    onAdd: jest.fn(),
    ...overrides,
  };
  render(<OrderList {...props} />);
  return props;
}

describe('OrderList', () => {
  it('sin puntos en la ronda invita a sumarlos', () => {
    setup({ selected: [], outside: [] });
    expect(screen.getByText(/Sumá puntos desde la lista de abajo/)).toBeInTheDocument();
  });

  it('muestra cada punto con su orden, el largo de su tramo y sus avisos', () => {
    setup({
      selected: ['a', 'b', 'c'],
      outside: [],
      stale: new Set([0]),
      sharedIds: new Set(['b']),
    });
    const first = focusButton('Portón');
    expect(first).toHaveTextContent('→ 1,5 km · ✕ falló · se movió un punto');
    const second = focusButton('Depósito');
    expect(second).toHaveTextContent('→ 0 m · sin calcular · compartido');
    // El último punto no tiene tramo que lo siga: es el fin del recorrido.
    expect(focusButton('Garita')).toHaveTextContent('Fin del recorrido');
  });

  it('un punto con más de una parte dice cuántas', () => {
    setup({
      route: {
        closed: false,
        legs: [
          {
            waypoints: [[-64.205, -31.405]],
            sections: [
              { mode: 'streets', via: [] },
              { mode: 'manual', via: [] },
            ],
          },
        ],
      },
      selected: ['a', 'b'],
      meters: [900],
    });
    expect(focusButton('Portón')).toHaveTextContent('2 partes');
  });

  it('un punto fuera del filtro de búsqueda no aparece', () => {
    setup({ visible: (id) => id !== 'a' });
    expect(screen.queryByRole('button', { name: /Portón/ })).not.toBeInTheDocument();
  });

  it('el punto elegido se resalta y se anuncia como presionado', () => {
    setup({ focusId: 'b' });
    const items = screen.getByRole('list', { name: 'Orden de puntos' }).children;
    expect(items[1]).toHaveClass('bg-muted');
    expect(items[0]).not.toHaveClass('bg-muted');
    // El color solo no alcanza (WCAG 1.4.1): el lector de pantalla lo anuncia por aria-pressed.
    expect(focusButton('Depósito')).toHaveAttribute('aria-pressed', 'true');
    expect(focusButton('Portón')).toHaveAttribute('aria-pressed', 'false');
  });

  it('elegir un punto de la lista lo informa', async () => {
    const props = setup();
    await userEvent.setup().click(focusButton('Depósito'));
    expect(props.onFocus).toHaveBeenCalledWith('b');
  });

  it('subir y bajar un punto los mueve, y el primero no sube ni el último baja', async () => {
    const props = setup();
    const user = userEvent.setup();
    expect(screen.getByRole('button', { name: 'Subir Portón' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Bajar Depósito' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Bajar Portón' }));
    expect(props.onMove).toHaveBeenCalledWith('a', 1);
    await user.click(screen.getByRole('button', { name: 'Subir Depósito' }));
    expect(props.onMove).toHaveBeenCalledWith('b', 0);
  });

  it('quitar un punto lo saca de la ronda', async () => {
    const props = setup();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Quitar Depósito' }));
    expect(props.onRemove).toHaveBeenCalledWith('b');
  });

  it('arrastrar un punto sobre otro lo mueve a su lugar', () => {
    const props = setup();
    const items = screen.getByRole('list', { name: 'Orden de puntos' }).children;
    const data = new Map<string, string>();
    const dataTransfer = {
      setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type) ?? '',
    };
    fireEvent.dragStart(items[0] as HTMLElement, { dataTransfer });
    expect(data.get('text/plain')).toBe('a');
    const over = fireEvent.dragOver(items[1] as HTMLElement, { dataTransfer });
    expect(over).toBe(false);
    fireEvent.drop(items[1] as HTMLElement, { dataTransfer });
    expect(props.onMove).toHaveBeenCalledWith('a', 1);
  });

  it('los puntos fuera de la ronda se suman desde su botón', async () => {
    const props = setup();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Sumar Garita' }));
    expect(props.onAdd).toHaveBeenCalledWith('c');
    expect(screen.getByRole('list', { name: 'Puntos fuera de la ronda' })).toBeInTheDocument();
  });

  it('sin puntos fuera de la ronda no muestra esa lista', () => {
    setup({ outside: [] });
    expect(
      screen.queryByRole('list', { name: 'Puntos fuera de la ronda' }),
    ).not.toBeInTheDocument();
  });
});
