import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DateRangeFilter } from './date-range-filter';

const type = (label: string, value: string) => {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
};

it('no aplica un año a medio escribir', () => {
  const onChange = jest.fn();
  render(<DateRangeFilter desde="" hasta="" onChange={onChange} />);
  type('Desde', '0002-12-20');
  expect(onChange).not.toHaveBeenCalled();
  expect(screen.getByLabelText('Desde')).toHaveValue('0002-12-20');
  type('Desde', '2026-12-20');
  expect(onChange).toHaveBeenCalledWith({ desde: '2026-12-20', hasta: '' });
});

it('avisa un rango invertido o futuro sin aplicarlo', () => {
  const onChange = jest.fn();
  render(
    <DateRangeFilter desde="2026-11-10" hasta="2026-11-20" max="2026-12-01" onChange={onChange} />,
  );
  type('Desde', '2026-11-25');
  expect(screen.getByRole('alert')).toHaveTextContent('va antes');
  type('Desde', '2026-11-10');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  onChange.mockClear();
  type('Hasta', '2026-12-20');
  expect(screen.getByRole('alert')).toHaveTextContent('futura');
  expect(onChange).not.toHaveBeenCalled();
});

it('toma las fechas que cambian por fuera y se pueden quitar', async () => {
  const onChange = jest.fn();
  const { rerender } = render(<DateRangeFilter desde="2026-11-10" hasta="" onChange={onChange} />);
  rerender(<DateRangeFilter desde="2026-11-01" hasta="2026-11-05" onChange={onChange} />);
  expect(screen.getByLabelText('Desde')).toHaveValue('2026-11-01');
  await userEvent.click(screen.getByRole('button', { name: 'Quitar fechas' }));
  expect(onChange).toHaveBeenCalledWith({ desde: '', hasta: '' });
});

it('con las dos obligatorias no aplica un rango incompleto', () => {
  const onChange = jest.fn();
  render(<DateRangeFilter required desde="2026-11-01" hasta="2026-11-05" onChange={onChange} />);
  type('Desde', '');
  expect(onChange).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Quitar fechas' })).not.toBeInTheDocument();
});

it('avisa un año completo fuera de 2000–2100 sin aplicarlo', () => {
  const onChange = jest.fn();
  render(<DateRangeFilter desde="" hasta="" onChange={onChange} />);
  type('Hasta', '2150-01-01');
  expect(screen.getByRole('alert')).toHaveTextContent('Revisá el año.');
  expect(onChange).not.toHaveBeenCalled();
});

it('un año a medio escribir en "hasta" no avisa aunque "desde" ya esté cargada', () => {
  const onChange = jest.fn();
  render(<DateRangeFilter desde="2026-11-01" hasta="" onChange={onChange} />);
  type('Hasta', '0002-11-05');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.getByLabelText('Desde')).not.toHaveAttribute('max');
  expect(onChange).not.toHaveBeenCalled();
  type('Desde', '0002-11-05');
  expect(screen.getByLabelText('Hasta')).not.toHaveAttribute('min');
});

it('un año de cinco dígitos avisa', () => {
  const onChange = jest.fn();
  render(<DateRangeFilter desde="2026-11-01" hasta="" onChange={onChange} />);
  type('Hasta', '20260-11-05');
  expect(screen.getByRole('alert')).toHaveTextContent('Revisá el año.');
  expect(onChange).not.toHaveBeenCalled();
});

it('con las dos obligatorias avisa si se borra una', () => {
  const onChange = jest.fn();
  render(<DateRangeFilter required desde="2026-11-01" hasta="2026-11-05" onChange={onChange} />);
  type('Hasta', '');
  expect(screen.getByRole('alert')).toHaveTextContent('Completá las dos fechas.');
  expect(onChange).not.toHaveBeenCalled();
});

it('"desde" no deja elegir después de "hasta" ni del máximo', () => {
  render(
    <DateRangeFilter desde="2026-11-01" hasta="2026-12-15" max="2026-12-01" onChange={jest.fn()} />,
  );
  expect(screen.getByLabelText('Desde')).toHaveAttribute('max', '2026-12-01');
});
