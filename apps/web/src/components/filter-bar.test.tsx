import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DateRangeFilter } from './date-range-filter';
import { FilterBar } from './filter-bar';

it('Limpiar filtros descarta la fecha a medio aplicar, que no se queda en pantalla', async () => {
  const onClear = jest.fn();
  render(
    <FilterBar label="Filtrar prueba" onClear={onClear}>
      <DateRangeFilter desde="" hasta="" max="2026-12-01" onChange={jest.fn()} />
    </FilterBar>,
  );
  fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-12-20' } });
  expect(screen.getByRole('alert')).toHaveTextContent('futura');
  await userEvent.click(screen.getByRole('button', { name: 'Limpiar filtros' }));
  expect(onClear).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.getByLabelText('Desde')).toHaveValue('');
});
