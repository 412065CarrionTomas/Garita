import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BarList, type BarListRow } from './bar-list';
import { FAILURE_HATCH } from './chart-theme';

const format = (value: number | null) => (value === null ? 'Sin datos' : `${value} %`);

it('dibuja los tramos del eje en porcentaje de 0 a 100', () => {
  render(<BarList rows={[{ id: 'a', name: 'Lunes', value: 95 }]} percentage format={format} />);
  for (const label of ['0', '25', '50', '75', '100']) {
    expect(screen.getByText(label)).toBeInTheDocument();
  }
  expect(screen.getByText('Lunes: 95 %')).toBeInTheDocument();
});

it('escala cantidades a un tope redondo con separador de miles', () => {
  const { container } = render(
    <BarList
      rows={[
        { id: 'a', name: 'Rondas', value: 1214 },
        { id: 'b', name: 'Visitas', value: 0 },
        { id: 'c', name: 'Sin relevar', value: null },
      ]}
      percentage={false}
      format={(value) => String(value ?? 'Sin datos')}
    />,
  );
  for (const label of ['400', '800', '1.200', '1.600']) {
    expect(screen.getByText(label)).toBeInTheDocument();
  }
  expect(screen.getByText('Visitas: 0')).toBeInTheDocument();
  expect(screen.getByText('Sin relevar: Sin datos')).toBeInTheDocument();
  // Solo "Rondas" dibuja barra: el cero y el sin datos no.
  expect(container.querySelectorAll('span.absolute.inset-y-0.left-0')).toHaveLength(1);
});

it('muestra "Sin datos" en la fila sin valor y no dibuja barra para ella', () => {
  const rows: BarListRow[] = [{ id: 'a', name: 'Predio sin datos', value: null }];
  const { container } = render(<BarList rows={rows} percentage format={format} />);
  expect(screen.getByText('Predio sin datos: Sin datos')).toBeInTheDocument();
  const bars = container.querySelectorAll('span.absolute.inset-y-0.left-0');
  expect(bars).toHaveLength(0);
});

it('dibuja una barra por fila con el tono de falla y ancho proporcional', () => {
  const rows: BarListRow[] = [
    { id: 'a', name: 'Falla', value: 40, tone: 'failure' },
    { id: 'b', name: 'Demora', value: 80, tone: 'delay' },
    { id: 'c', name: 'Fuera', value: 10, tone: 'muted' },
  ];
  const { container } = render(<BarList rows={rows} percentage format={format} />);
  const bars = [...container.querySelectorAll<HTMLElement>('span.absolute.inset-y-0.left-0')];
  expect(bars.map((bar) => bar.style.width)).toEqual(['40%', '80%', '10%']);
  expect(bars[0]).toHaveClass('border-danger');
  expect(bars[0]?.style.background).toBe(FAILURE_HATCH);
  expect(bars[1]).toHaveClass('bg-warning');
  expect(bars[2]).toHaveClass('bg-muted-foreground');
});

it('llama onSelect con el id de la fila al tocarla, y no es un botón si no hay selección', async () => {
  const user = userEvent.setup();
  const onSelect = jest.fn();
  const { container, rerender } = render(
    <BarList
      rows={[{ id: 'a', name: 'Lunes', value: 50 }]}
      percentage
      format={format}
      onSelect={onSelect}
    />,
  );
  const row = container.querySelector('button');
  if (!row) throw new Error('Missing row button');
  await user.click(row);
  expect(onSelect).toHaveBeenCalledWith('a');

  rerender(<BarList rows={[{ id: 'a', name: 'Lunes', value: 50 }]} percentage format={format} />);
  expect(container.querySelector('button')).not.toBeInTheDocument();
});
