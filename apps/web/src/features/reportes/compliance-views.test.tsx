import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { emptyComplianceTotals } from '@garita/shared';
import { renderWithQueryClient } from '@/test/render';
import { worstFirst } from './compliance-rows';
import { ComplianceTable } from './compliance-views';

it('shows incomplete windows so the evaluated columns add up', () => {
  renderWithQueryClient(
    <ComplianceTable
      header="Predio"
      noun="predios"
      rows={[
        {
          id: 'site',
          name: 'Predio',
          totals: {
            ...emptyComplianceTotals(),
            complete: 4,
            complete_late: 1,
            incomplete: 2,
            not_done: 3,
            evaluated: 9,
          },
        },
      ]}
      onSelect={jest.fn()}
    />,
  );
  expect(screen.getByRole('columnheader', { name: 'Incompletas' })).toBeInTheDocument();
  const row = screen.getAllByRole('row')[1];
  if (!row) throw new Error('Missing row');
  const cells = within(row).getAllByRole('cell');
  expect(cells.slice(1, 6).map((cell) => Number(cell.textContent))).toEqual([9, 3, 1, 2, 3]);
});

it('ordena primero lo que peor anda y deja al final lo que no tiene datos', () => {
  const row = (id: string, percentage: number | null) => ({
    id,
    name: id,
    totals: { ...emptyComplianceTotals(), percentage },
  });
  expect(
    [row('sin', null), row('bien', 95), row('mal', 40)].sort(worstFirst).map(({ id }) => id),
  ).toEqual(['mal', 'bien', 'sin']);
});

it('sin datos queda después sin importar en qué orden se comparan', () => {
  const withPercentage = (name: string, percentage: number | null) => ({
    id: name,
    name,
    totals: { ...emptyComplianceTotals(), percentage },
  });
  const sinDatos = withPercentage('Sin', null);
  const bien = withPercentage('Bien', 95);
  expect(worstFirst(sinDatos, bien)).toBeGreaterThan(0);
  expect(worstFirst(bien, sinDatos)).toBeLessThan(0);
});

it('con el mismo porcentaje, desempata por nombre', () => {
  const row = (name: string, percentage: number) => ({
    id: name,
    name,
    totals: { ...emptyComplianceTotals(), percentage },
  });
  expect([row('Norte', 60), row('Centro', 60)].sort(worstFirst).map(({ name }) => name)).toEqual([
    'Centro',
    'Norte',
  ]);
});

it('ordena la columna del predio por nombre', async () => {
  const user = userEvent.setup();
  renderWithQueryClient(
    <ComplianceTable
      header="Predio"
      noun="predios"
      rows={[
        { id: 'n', name: 'Norte', totals: emptyComplianceTotals() },
        { id: 'c', name: 'Centro', totals: emptyComplianceTotals() },
      ]}
      onSelect={jest.fn()}
    />,
  );
  await user.click(screen.getByRole('button', { name: 'Predio' }));
  const names = screen
    .getAllByRole('row')
    .slice(1)
    .map((r) => within(r).getAllByRole('cell')[0]);
  expect(names.map((cell) => cell?.textContent)).toEqual(['Centro', 'Norte']);
});

it('ordena por día con la fecha, no con el texto que se muestra', async () => {
  const user = userEvent.setup();
  renderWithQueryClient(
    <ComplianceTable
      header="Día"
      noun="días"
      rows={[
        { id: 'a', name: 'Lunes', day: '2026-12-07', totals: emptyComplianceTotals() },
        { id: 'b', name: 'Martes', day: '2026-10-06', totals: emptyComplianceTotals() },
      ]}
      onSelect={jest.fn()}
    />,
  );
  await user.click(screen.getByRole('button', { name: 'Día' }));
  expect(screen.getByRole('columnheader', { name: 'Día' })).toHaveAttribute(
    'aria-sort',
    'ascending',
  );
  const names = screen
    .getAllByRole('row')
    .slice(1)
    .map((r) => within(r).getAllByRole('cell')[0]?.textContent);
  expect(names).toEqual(['Martes', 'Lunes']);
});

it('ordena por cumplimiento, y los predios sin datos van al final', async () => {
  const user = userEvent.setup();
  // Como en el informe real: sin porcentaje no hay ventanas evaluadas, y con porcentaje sí.
  const totals = (percentage: number | null) => ({
    ...emptyComplianceTotals(),
    evaluated: percentage === null ? 0 : 10,
    percentage,
  });
  renderWithQueryClient(
    <ComplianceTable
      header="Predio"
      noun="predios"
      rows={[
        { id: 'bien', name: 'Bien', totals: totals(95) },
        { id: 'sin', name: 'Sin', totals: totals(null) },
        { id: 'mal', name: 'Mal', totals: totals(40) },
      ]}
      onSelect={jest.fn()}
    />,
  );
  await user.click(screen.getByRole('button', { name: 'Cumplimiento' }));
  await user.click(screen.getByRole('button', { name: 'Cumplimiento' }));
  const names = screen
    .getAllByRole('row')
    .slice(1)
    .map((r) => within(r).getAllByRole('cell')[0]?.textContent);
  expect(names).toEqual(['Bien', 'Mal', 'Sin']);
});
