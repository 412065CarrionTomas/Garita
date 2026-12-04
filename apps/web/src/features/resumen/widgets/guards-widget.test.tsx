import { screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { renderWithQueryClient } from '@/test/render';
import { setupWidgetApi, widgetItem } from '@/test/widget-api';
import { GuardsWidget } from './guards-widget';

jest.mock('@/lib/api-client', () => {
  const actual: Record<string, unknown> = jest.requireActual('@/lib/api-client');
  return { ApiError: actual.ApiError, apiGet: jest.fn() };
});

setupWidgetApi();

function renderGuards(settings: Record<string, unknown> = {}) {
  return renderWithQueryClient(
    <MemoryRouter>
      <GuardsWidget item={widgetItem({ id: 'guards', settings })} />
    </MemoryRouter>,
  );
}

it('por defecto ordena al vigilador de peor cumplimiento primero y marca al desactivado', async () => {
  renderGuards();
  expect(
    await screen.findByRole('heading', { name: 'Vigiladores · peor cumplimiento primero' }),
  ).toBeInTheDocument();
  const rows = await screen.findAllByRole('row');
  // Cumplimiento 50 %, 70 % y 85 %; la fila 0 es el encabezado.
  expect(rows[1]).toHaveTextContent('Sin vigilador');
  expect(rows[2]).toHaveTextContent('Hugo Paz (desactivado)');
  expect(rows[3]).toHaveTextContent('Marta Ríos');
});

it('ordenado por nombre, el título ya no dice que va por peor cumplimiento', async () => {
  renderGuards({ sort: 'name' });
  expect(await screen.findByRole('heading', { name: 'Vigiladores' })).toBeInTheDocument();
  // Espera las filas con datos: el encabezado aparece antes que la tabla.
  await screen.findByRole('cell', { name: /Marta Ríos/ });
  const rows = screen.getAllByRole('row');
  expect(rows[1]).toHaveTextContent('Hugo Paz (desactivado)');
  expect(rows[2]).toHaveTextContent('Marta Ríos');
  expect(rows[3]).toHaveTextContent('Sin vigilador');
  expect(
    screen.queryByRole('heading', { name: 'Vigiladores · peor cumplimiento primero' }),
  ).not.toBeInTheDocument();
});
