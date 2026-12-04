import type * as React from 'react';
import type { ReactNode } from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ComplianceChart, type ComplianceChartRow } from './compliance-chart';

/**
 * Recharts no dibuja en jsdom (no tiene tamaño): el LineChart simulado expone sus puntos como botones.
 * Los tres botones "fuera", "sin índice" y "inexistente" no existen en la UI: imitan lo que Recharts
 * informa al tocar fuera de un punto, para cubrir las guardas de onClick.
 */
jest.mock('recharts', () => {
  const { createElement } = jest.requireActual<typeof React>('react');
  const Stub = () => null;
  return {
    ResponsiveContainer: ({ children }: { children: ReactNode }) => children,
    LineChart: ({
      data,
      onClick,
      children,
    }: {
      data: { label: string }[];
      onClick: (state: { activeTooltipIndex?: number | null }) => void;
      children: ReactNode;
    }) =>
      createElement(
        'div',
        null,
        data.map((point, index) =>
          createElement(
            'button',
            {
              key: point.label,
              type: 'button',
              onClick: () => {
                onClick({ activeTooltipIndex: index });
              },
            },
            point.label,
          ),
        ),
        createElement(
          'button',
          {
            type: 'button',
            onClick: () => {
              onClick({ activeTooltipIndex: null });
            },
          },
          'fuera del gráfico',
        ),
        createElement(
          'button',
          {
            type: 'button',
            onClick: () => {
              onClick({});
            },
          },
          'sin índice',
        ),
        createElement(
          'button',
          {
            type: 'button',
            onClick: () => {
              onClick({ activeTooltipIndex: 99 });
            },
          },
          'punto inexistente',
        ),
        children,
      ),
    CartesianGrid: Stub,
    Line: Stub,
    ReferenceLine: Stub,
    Tooltip: Stub,
    XAxis: Stub,
    YAxis: Stub,
  } satisfies Record<string, unknown>;
});

const rows: ComplianceChartRow[] = [
  { id: 'a', name: 'Predio Norte', value: 95 },
  { id: 'b', name: 'Predio Sur', value: 40.456 },
  { id: 'c', name: 'Predio Este', value: null },
];

it('muestra el título y un aviso cuando no hay datos, sin gráfico', () => {
  render(<ComplianceChart title="Cumplimiento por predio" rows={[]} percentage />);
  expect(screen.getByRole('heading', { name: 'Cumplimiento por predio' })).toBeInTheDocument();
  expect(screen.getByText('Sin datos para este período.')).toBeInTheDocument();
});

it('muestra las barras y, en "Ver datos", la tabla con los valores formateados', () => {
  render(<ComplianceChart title="Cumplimiento" rows={rows} percentage />);
  const table = screen.getByRole('table', { name: 'Cumplimiento' });
  const cells = within(table)
    .getAllByRole('row')
    .slice(1)
    .map((row) =>
      within(row)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    );
  expect(cells).toEqual([
    ['Predio Norte', '95 %'],
    ['Predio Sur', '40,46 %'],
    ['Predio Este', 'Sin datos'],
  ]);
  expect(screen.getByText('Ver datos')).toBeInTheDocument();
  expect(screen.getByText('Predio Este: Sin datos')).toBeInTheDocument();
});

it('en ventanas (no porcentaje) usa el encabezado y los números sin unidad', () => {
  render(
    <ComplianceChart
      title="Ventanas"
      rows={[{ id: 'a', name: 'Ronda 1', value: 3 }]}
      percentage={false}
    />,
  );
  expect(screen.getByRole('columnheader', { name: 'Ventanas' })).toBeInTheDocument();
  expect(screen.getByRole('cell', { name: '3' })).toBeInTheDocument();
});

it('ejecuta la acción de cada fila de la tabla con el id de esa fila', async () => {
  const user = userEvent.setup();
  const onSelect = jest.fn();
  render(
    <ComplianceChart
      title="Cumplimiento"
      rows={rows}
      percentage
      onSelect={onSelect}
      actionLabel="Ver ventanas"
    />,
  );
  await user.click(screen.getByRole('button', { name: 'Ver ventanas: Predio Sur' }));
  expect(onSelect).toHaveBeenCalledWith('b');
  expect(screen.getByRole('columnheader', { name: 'Detalle' })).toBeInTheDocument();
});

it('sin onSelect no ofrece acciones en la tabla', () => {
  render(<ComplianceChart title="Cumplimiento" rows={rows} percentage />);
  expect(screen.queryByRole('button', { name: /Ver ventanas/ })).not.toBeInTheDocument();
  expect(screen.queryByRole('columnheader', { name: 'Detalle' })).not.toBeInTheDocument();
});

it('en modo bare deja solo el gráfico y la tabla accesible, sin acciones ni "Ver datos"', () => {
  render(<ComplianceChart title="Predios" rows={rows} percentage onSelect={jest.fn()} bare />);
  expect(screen.getByRole('heading', { name: 'Predios' })).toHaveClass('sr-only');
  expect(screen.queryByText('Ver datos')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Ver ventanas/ })).not.toBeInTheDocument();
  expect(screen.getByRole('table', { name: 'Predios' })).toBeInTheDocument();
});

it('en modo bare sin filas no renderiza tabla ni texto alternativo', () => {
  render(<ComplianceChart title="Predios" rows={[]} percentage bare />);
  expect(screen.getByText('Sin datos para este período.')).toBeInTheDocument();
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
});

it('en evolución muestra los días como dd/mm y pasa el punto tocado a onSelect', async () => {
  const user = userEvent.setup();
  const onSelect = jest.fn();
  render(
    <ComplianceChart
      title="Evolución"
      rows={[
        { id: 'd1', name: '2026-11-03', value: 92 },
        { id: 'd2', name: 'sin fecha', value: 88 },
      ]}
      percentage
      evolution
      onSelect={onSelect}
    />,
  );
  expect(screen.getByText('03/11', { selector: 'button' })).toBeInTheDocument();
  expect(screen.getByText('sin fecha', { selector: 'button' })).toBeInTheDocument();

  await user.click(screen.getByText('03/11', { selector: 'button' }));
  expect(onSelect).toHaveBeenLastCalledWith('d1');
  await user.click(screen.getByText('sin fecha', { selector: 'button' }));
  expect(onSelect).toHaveBeenLastCalledWith('d2');
});

it('en evolución ignora lo que Recharts informa sin un punto tocado', async () => {
  const user = userEvent.setup();
  const onSelect = jest.fn();
  render(
    <ComplianceChart
      title="Evolución"
      rows={[{ id: 'd1', name: '2026-11-03', value: 92 }]}
      evolution
      onSelect={onSelect}
    />,
  );
  await user.click(screen.getByText('fuera del gráfico'));
  await user.click(screen.getByText('sin índice'));
  await user.click(screen.getByText('punto inexistente'));
  expect(onSelect).not.toHaveBeenCalled();
});

it('en evolución dentro de una caja fija (bare) no repite la tabla visible ni "Ver datos"', () => {
  render(
    <ComplianceChart
      title="Evolución"
      rows={[{ id: 'd1', name: '2026-11-03', value: 92 }]}
      evolution
      bare
    />,
  );
  expect(screen.queryByText('Ver datos')).not.toBeInTheDocument();
  expect(screen.getByRole('table')).toBeInTheDocument();
});

it('en evolución sin onSelect el toque no rompe la vista ni quita la tabla', async () => {
  const user = userEvent.setup();
  render(
    <ComplianceChart
      title="Evolución"
      rows={[{ id: 'd1', name: '2026-11-03', value: 92 }]}
      evolution
    />,
  );
  await user.click(screen.getByText('03/11', { selector: 'button' }));
  expect(screen.getByRole('table')).toBeInTheDocument();
});
