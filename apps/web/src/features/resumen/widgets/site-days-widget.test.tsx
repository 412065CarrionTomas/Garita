import { screen, within } from '@testing-library/react';
import type { SiteDayGrid } from '@garita/shared';
import { apiGet } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import { createSummaryApi } from '@/test/summary-api';
import { SiteDaysWidget } from './site-days-widget';

jest.mock('@/lib/api-client', () => {
  const actual: Record<string, unknown> = jest.requireActual('@/lib/api-client');
  return { ApiError: actual.ApiError, apiGet: jest.fn() };
});

const api = createSummaryApi();

beforeEach(() => {
  api.reset();
  jest.mocked(apiGet).mockReset();
  jest.mocked(apiGet).mockImplementation((path: string) => api.respond(path));
});

const days = ['2026-11-21', '2026-11-22', '2026-11-23'];

function renderSiteDays(grid?: SiteDayGrid) {
  if (grid)
    jest
      .mocked(apiGet)
      .mockImplementation((path: string) =>
        path.startsWith('/reportes/rondas/casilleros') ? Promise.resolve(grid) : api.respond(path),
      );
  return renderWithQueryClient(
    <SiteDaysWidget
      item={{
        id: 'siteDays',
        x: 0,
        y: 0,
        w: 32,
        h: 40,
        hidden: false,
        presentation: 'grid',
        settings: {},
      }}
    />,
  );
}

it('cada predio tiene un casillero por día con su estado escrito y cuenta los días con fallas', async () => {
  renderSiteDays();
  const grid = await screen.findByRole('region', { name: 'Casilleros' });
  expect(
    within(grid).getByRole('cell', { name: '22/11: alguna no realizada o incompleta (67 % de 3)' }),
  ).toBeInTheDocument();
  expect(within(grid).getByText('1 día con fallas')).toBeInTheDocument();
});

it('con dos días con fallas lo dice en plural', async () => {
  renderSiteDays({
    desde: '2026-11-21',
    hasta: '2026-11-24',
    timezone: 'UTC',
    days,
    sites: [
      {
        id: 'p1',
        name: 'Depósito Sur',
        cells: [
          { day: '2026-11-21', status: 'failed', evaluated: 3, percentage: 33 },
          { day: '2026-11-22', status: 'failed', evaluated: 3, percentage: 66.7 },
          { day: '2026-11-23', status: 'ok', evaluated: 3, percentage: 100 },
        ],
      },
    ],
  });
  expect(await screen.findByText('2 días con fallas')).toBeInTheDocument();
});

it('sin predios con rondas en el período lo dice', async () => {
  renderSiteDays({ desde: '2026-11-21', hasta: '2026-11-24', timezone: 'UTC', days, sites: [] });
  expect(await screen.findByText('Sin predios con rondas en el período.')).toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Casilleros' })).not.toBeInTheDocument();
});
