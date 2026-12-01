import { screen, within } from '@testing-library/react';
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
