import { render, screen, within } from '@testing-library/react';
import { CategoryChart } from './category-chart';
import type { CategoryRow } from './summary-rows';

jest.mock('recharts', () => {
  const Empty = () => null;
  return new Proxy({}, { get: () => Empty });
});

const rows: CategoryRow[] = [
  { id: 'intrusion', name: 'Intrusión', value: 3, tone: 'failure' },
  { id: 'accident', name: 'Accidente', value: 5, tone: 'delay' },
];

it('muestra un aviso cuando no hay filas o todas suman cero', () => {
  const { rerender } = render(<CategoryChart rows={[]} presentation="bars" caption="Incidentes" />);
  expect(screen.getByText('Sin datos en el período.')).toBeInTheDocument();
  rerender(
    <CategoryChart
      rows={[{ id: 'x', name: 'Nada', value: 0 }]}
      presentation="table"
      caption="Incidentes"
    />,
  );
  expect(screen.getByText('Sin datos en el período.')).toBeInTheDocument();
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
});

it('en barras dibuja cada fila con su valor y el ancho relativo al máximo', () => {
  const { container } = render(
    <CategoryChart rows={rows} presentation="bars" caption="Incidentes por tipo" />,
  );
  const list = container.querySelector('ul[aria-hidden="true"]');
  if (!list) throw new Error('Missing bar list');
  const items = within(list as HTMLElement).getAllByRole('listitem', { hidden: true });
  expect(items).toHaveLength(2);
  const [first] = items;
  if (!first) throw new Error('Missing first bar');
  expect(within(first).getByText('Intrusión')).toBeInTheDocument();
  expect(within(first).getByText('3')).toBeInTheDocument();

  const bars = [...list.querySelectorAll<HTMLElement>('span.block.h-full')];
  expect(bars.map((bar) => bar.style.width)).toEqual(['60%', '100%']);
  expect(bars[0]).toHaveClass('border-danger');
  expect(bars[1]).toHaveClass('bg-warning');
  expect(bars[1]).not.toHaveClass('bg-foreground');
});

it('la tabla equivalente trae la proporción de cada categoría y queda oculta en barras', () => {
  render(
    <CategoryChart
      rows={rows}
      presentation="bars"
      caption="Incidentes por tipo"
      valueLabel="Incidentes"
    />,
  );
  const table = screen.getByRole('table', { name: 'Incidentes por tipo' });
  expect(table).toHaveClass('sr-only');
  expect(within(table).getByRole('columnheader', { name: 'Incidentes' })).toBeInTheDocument();
  const body = within(table).getAllByRole('row').slice(1);
  expect(
    body.map((row) =>
      within(row)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ),
  ).toEqual([
    ['Intrusión', '3', '38 %'],
    ['Accidente', '5', '63 %'],
  ]);
});

it('en tabla muestra la tabla visible, con el valor "Cantidad" por defecto', () => {
  render(<CategoryChart rows={rows} presentation="table" caption="Turnos de hoy por estado" />);
  const table = screen.getByRole('table', { name: 'Turnos de hoy por estado' });
  expect(table).not.toHaveClass('sr-only');
  expect(within(table).getByRole('columnheader', { name: 'Cantidad' })).toBeInTheDocument();
  expect(screen.queryByRole('list', { hidden: true })).not.toBeInTheDocument();
});

it('en torta lista las categorías con su valor y deja la tabla accesible', () => {
  const { container } = render(
    <CategoryChart rows={rows} presentation="pie" caption="Incidentes por tipo" />,
  );
  const legend = container.querySelectorAll<HTMLElement>('ul.min-w-0 li');
  expect(legend).toHaveLength(2);
  expect(legend[0]).toHaveTextContent('Intrusión');
  expect(legend[1]).toHaveTextContent('5');
  expect(screen.getByRole('table', { name: 'Incidentes por tipo' })).toHaveClass('sr-only');
});

it('en torta, las filas sin tono usan tinta con intensidad decreciente', () => {
  const plain: CategoryRow[] = Array.from({ length: 7 }, (_, index) => ({
    id: `c${index}`,
    name: `Categoría ${index}`,
    value: 7 - index,
  }));
  const { container } = render(
    <CategoryChart rows={plain} presentation="pie" caption="Sin tonos" />,
  );
  const swatches = container.querySelectorAll<HTMLElement>('ul.min-w-0 li > span:first-child');
  expect(swatches[0]?.style.opacity).toBe('1');
  expect(swatches[1]?.style.opacity).toBe('0.72');
  // El séptimo vuelve al principio de la escala.
  expect(swatches[6]?.style.opacity).toBe('1');
});

it('usa la trama de falla en el color de las fallas en torta', () => {
  const { container } = render(
    <CategoryChart rows={rows} presentation="pie" caption="Incidentes por tipo" />,
  );
  const failureSwatch = container.querySelector<HTMLElement>('ul.min-w-0 li > span:first-child');
  expect(failureSwatch?.style.background).toContain('repeating-linear-gradient');
  expect(failureSwatch).toHaveClass('border-danger');
});
