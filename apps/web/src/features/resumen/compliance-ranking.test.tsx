import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { adminSummaryCatalog, emptyComplianceTotals } from '@garita/shared';
import { useFavorites, type FavoritesState } from '@/features/favoritos/use-favorites';
import { renderWithQueryClient } from '@/test/render';
import { ComplianceRanking, type RankingRow } from './compliance-ranking';

jest.mock('@/features/favoritos/use-favorites', () => ({ useFavorites: jest.fn() }));

const row = (id: string, name: string, percentage: number | null, pinnable = true): RankingRow => ({
  id,
  name,
  pinnable,
  totals: { ...emptyComplianceTotals(), evaluated: 10, not_done: 1, percentage },
});
const query = { isPending: false, isError: false, refetch: jest.fn() };

function favorites(overrides: Partial<FavoritesState> = {}): FavoritesState {
  return {
    ids: [],
    loading: false,
    ready: true,
    full: false,
    update: jest.fn(),
    notice: null,
    undo: jest.fn(),
    dismiss: jest.fn(),
    ...overrides,
  };
}

function renderRanking(rows: RankingRow[], props: { limit?: '5' | '10' | 'all' } = {}) {
  return renderWithQueryClient(
    <MemoryRouter>
      <ComplianceRanking
        title="Predios · peor cumplimiento primero"
        view={adminSummaryCatalog.key}
        entityType="site"
        rows={rows}
        query={query}
        sort="worst"
        limit={props.limit ?? 'all'}
        nouns={{ column: 'Predio', plural: 'predios' }}
        link={{ to: '/cumplimiento', label: 'Ver todos' }}
      />
    </MemoryRouter>,
  );
}

/** Nombres de las filas del cuerpo, en el orden en que se ven (sin el aviso "(fijado)"). */
const bodyNames = () =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map((r) => within(r).getAllByRole('cell')[0]?.textContent.replace('(fijado)', ''));

const sites = [
  row('n', 'Norte', 40),
  row('c', 'Centro', 90),
  row('s', 'Sur', 60),
  row('e', 'Este', 70),
  row('o', 'Oeste', 80),
  row('x', 'Xeneize', 95),
  row('y', 'Yacaré', 99),
];

beforeEach(() => {
  jest.mocked(useFavorites).mockReturnValue(favorites());
  query.refetch.mockClear();
});

it('de peor a mejor, y un predio sin datos va al final con "Sin datos"', () => {
  renderRanking([row('c', 'Centro', 90), row('n', 'Norte', 40), row('z', 'Zona', null)]);
  expect(bodyNames()).toEqual(['Norte', 'Centro', 'Zona']);
  expect(screen.getByRole('row', { name: /Zona/ })).toHaveTextContent('Sin datos');
});

it('con límite de 5 muestra solo los primeros; con "todos" muestra la lista completa', () => {
  const { unmount } = renderRanking(sites, { limit: '5' });
  expect(bodyNames()).toHaveLength(5);
  unmount();
  renderRanking(sites, { limit: 'all' });
  expect(bodyNames()).toHaveLength(7);
});

it('sin predios con rondas en el período lo dice', () => {
  renderRanking([]);
  expect(screen.getByText('Sin predios con rondas en el período.')).toBeInTheDocument();
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
});

it('los fijados van arriba, en su propia lista, marcados como fijados', () => {
  jest.mocked(useFavorites).mockReturnValue(favorites({ ids: ['c'] }));
  renderRanking([row('n', 'Norte', 40), row('c', 'Centro', 90)]);
  const pinned = screen.getByRole('rowgroup', { name: 'Predio: fijados' });
  expect(within(pinned).getByText('Centro')).toBeInTheDocument();
  expect(within(pinned).getByText('(fijado)')).toBeInTheDocument();
  expect(bodyNames()).toEqual(['Centro', 'Norte']);
});

it('desde el menú de un predio se lo puede mover al principio, solo en esta visita', async () => {
  const user = userEvent.setup();
  renderRanking([row('n', 'Norte', 40), row('c', 'Centro', 90)]);
  await user.click(screen.getByRole('button', { name: 'Acciones de Centro' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Mover al principio' }));
  expect(bodyNames()).toEqual(['Centro', 'Norte']);
  // El anuncio se escribe un instante después, para que el lector lo registre.
  expect(
    await screen.findByText('Centro pasó al principio (solo en esta visita).'),
  ).toBeInTheDocument();
});

it('fijar arriba de todo guarda la lista y avisa qué pasó', async () => {
  const user = userEvent.setup();
  const update = jest.fn();
  jest.mocked(useFavorites).mockReturnValue(favorites({ update }));
  renderRanking([row('n', 'Norte', 40), row('c', 'Centro', 90)]);
  await user.click(screen.getByRole('button', { name: 'Acciones de Centro' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Fijar arriba de todo' }));
  expect(update).toHaveBeenCalledWith(['c'], 'Centro quedó fijado arriba de todo.');
});

it('fijar al final de los fijados agrega el predio después de los que ya estaban', async () => {
  const user = userEvent.setup();
  const update = jest.fn();
  jest.mocked(useFavorites).mockReturnValue(favorites({ ids: ['n'], update }));
  renderRanking([row('n', 'Norte', 40), row('c', 'Centro', 90)]);
  await user.click(screen.getByRole('button', { name: 'Acciones de Centro' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Fijar al final de los fijados' }));
  expect(update).toHaveBeenCalledWith(['n', 'c'], 'Centro quedó fijado al final de los fijados.');
});

it('con la lista de fijados llena, fijar queda deshabilitado y lo dice', async () => {
  const user = userEvent.setup();
  const update = jest.fn();
  jest.mocked(useFavorites).mockReturnValue(favorites({ full: true, update }));
  renderRanking([row('n', 'Norte', 40), row('c', 'Centro', 90)]);
  await user.click(screen.getByRole('button', { name: 'Acciones de Centro' }));
  const pin = await screen.findByRole('menuitem', { name: 'Fijar arriba (máximo 50)' });
  expect(pin).toHaveAttribute('aria-disabled', 'true');
  await user.click(pin);
  expect(update).not.toHaveBeenCalled();
});

it('un fijado se puede quitar desde su menú', async () => {
  const user = userEvent.setup();
  const update = jest.fn();
  jest.mocked(useFavorites).mockReturnValue(favorites({ ids: ['c'], update }));
  renderRanking([row('n', 'Norte', 40), row('c', 'Centro', 90)]);
  await user.click(screen.getByRole('button', { name: 'Acciones de Centro' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Quitar de fijados' }));
  expect(update).toHaveBeenCalledWith([], 'Centro ya no está fijado.');
});

it('un predio que la API no deja fijar no ofrece fijarlo', async () => {
  const user = userEvent.setup();
  renderRanking([row('n', 'Norte', 40), row('c', 'Centro', 90, false)]);
  await user.click(screen.getByRole('button', { name: 'Acciones de Centro' }));
  await screen.findByRole('menuitem', { name: 'Mover al principio' });
  expect(screen.queryByRole('menuitem', { name: 'Fijar arriba de todo' })).not.toBeInTheDocument();
});

it('muestra el aviso de los fijados y deja deshacer solo si no falló', async () => {
  const user = userEvent.setup();
  const undo = jest.fn();
  jest
    .mocked(useFavorites)
    .mockReturnValue(
      favorites({ notice: { message: 'Centro quedó fijado.', failed: false }, undo }),
    );
  const { unmount } = renderRanking([row('c', 'Centro', 90)]);
  expect(screen.getByText('Centro quedó fijado.')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Deshacer' }));
  expect(undo).toHaveBeenCalledTimes(1);
  unmount();
  jest
    .mocked(useFavorites)
    .mockReturnValue(favorites({ notice: { message: 'No pudimos guardar.', failed: true } }));
  renderRanking([row('c', 'Centro', 90)]);
  expect(screen.getByText('No pudimos guardar.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Deshacer' })).not.toBeInTheDocument();
});
