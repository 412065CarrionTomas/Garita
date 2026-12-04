import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CountBars } from './count-bars';

it('cada fila abre su segmento con el nombre y la cantidad', async () => {
  const user = userEvent.setup();
  const onSelect = jest.fn();
  render(
    <CountBars
      title="Por tipo"
      rows={[
        { id: 'intrusion', name: 'Intrusión', value: 2 },
        { id: 'accident', name: 'Accidente', value: 1 },
      ]}
      onSelect={onSelect}
    />,
  );
  await user.click(screen.getByRole('button', { name: 'Intrusión: 2. Ver detalle' }));
  expect(onSelect).toHaveBeenCalledWith('intrusion', 'Intrusión');
});

it('una fila sin casos se muestra pero no se puede abrir', () => {
  render(
    <CountBars
      title="Por gravedad"
      rows={[
        { id: 'high', name: 'Alta', value: 3 },
        { id: 'low', name: 'Baja', value: 0 },
      ]}
      onSelect={jest.fn()}
    />,
  );
  expect(screen.getByRole('button', { name: 'Baja: 0. Ver detalle' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Alta: 3. Ver detalle' })).toBeEnabled();
});

it('sin casos en el período muestra el aviso que se le pase', () => {
  render(
    <CountBars
      title="Por tipo"
      rows={[{ id: 'accident', name: 'Accidente', value: 0 }]}
      onSelect={jest.fn()}
      empty="No hubo incidentes para contar."
    />,
  );
  expect(screen.getByText('No hubo incidentes para contar.')).toBeInTheDocument();
  expect(screen.queryByRole('list')).not.toBeInTheDocument();
});

it('sin aviso propio, sin casos dice que no hay datos', () => {
  render(<CountBars title="Por tipo" rows={[]} onSelect={jest.fn()} />);
  expect(screen.getByText('Sin datos en el período.')).toBeInTheDocument();
});
