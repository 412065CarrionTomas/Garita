import { screen, within } from '@testing-library/react';
import type { LayoutItem } from '@garita/shared';
import { apiGet } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import { createSummaryApi } from '@/test/summary-api';
import { MemoryRouter } from 'react-router';
import { AttentionWidget } from './attention-widget';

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

/** Responde estas rutas con lo indicado y el resto como el resumen de siempre. */
function respondWith(overrides: Record<string, unknown>) {
  jest.mocked(apiGet).mockImplementation((path: string) => {
    const prefix = Object.keys(overrides).find((key) => path.startsWith(key));
    return prefix ? Promise.resolve(overrides[prefix]) : api.respond(path);
  });
}

const pendientes = {
  inReview: { count: 0, oldestAt: null },
  incidents: { count: 0, oldestAt: null },
  unsynced: { count: 0, oldestAt: null },
  unassigned: { count: 0, nextAt: null },
  message: '',
};

function renderAttention(presentation: LayoutItem['presentation'] = 'table') {
  return renderWithQueryClient(
    <MemoryRouter>
      <AttentionWidget
        item={{
          id: 'attention',
          x: 0,
          y: 0,
          w: 32,
          h: 40,
          hidden: false,
          presentation,
          settings: {},
        }}
      />
    </MemoryRouter>,
  );
}

it('con lo pendiente caído, cada fila dice que no hay dato y no lo cuenta como cero', async () => {
  api.state.failing.add('/reportes/pendientes');
  renderAttention();
  expect(await screen.findAllByText('No disponible')).toHaveLength(4);
  expect(screen.getAllByText('—')).toHaveLength(4);
  // Solo "Avisos abiertos" tiene un cero real; las filas caídas no se leen como "Sin pendientes".
  expect(screen.getAllByText('Sin pendientes')).toHaveLength(1);
});

it('sin alertas ni pendientes, cada fila lo dice con su texto', async () => {
  respondWith({
    '/alertas-panico': { items: [], total: 0, activeCount: 0, page: 1, pageSize: 25 },
    '/avisos': { items: [], openCount: 0, unseenOpenCount: 0 },
    '/reportes/pendientes': pendientes,
  });
  renderAttention();
  expect(await screen.findByText('Ninguna activa')).toBeInTheDocument();
  expect(screen.getByText('Todos cubiertos')).toBeInTheDocument();
  expect(screen.getByText('Ninguna pendiente')).toBeInTheDocument();
  expect(screen.getByText('Ninguno pendiente')).toBeInTheDocument();
  expect(screen.getByText('Todo sincronizado')).toBeInTheDocument();
  expect(screen.getByText('Ninguno abierto')).toBeInTheDocument();
  expect(screen.getAllByText('Sin pendientes')).toHaveLength(6);
});

it('con pendientes, dice desde cuándo espera cada uno y cuántos avisos quedan sin ver', async () => {
  respondWith({
    '/avisos': { items: [], openCount: 2, unseenOpenCount: 1 },
    '/reportes/pendientes': {
      ...pendientes,
      inReview: { count: 3, oldestAt: '2026-11-23T08:40:00.000Z' },
      incidents: { count: 2, oldestAt: '2026-11-23T11:15:00.000Z' },
      unsynced: { count: 4, oldestAt: '2026-11-23T06:00:00.000Z' },
      unassigned: { count: 1, nextAt: '2026-11-23T17:00:00.000Z' },
    },
  });
  renderAttention();
  expect(await screen.findByText(/La más antigua desde \d\d:\d\d/)).toBeInTheDocument();
  expect(screen.getByText(/El más antiguo desde \d\d:\d\d/)).toBeInTheDocument();
  expect(screen.getByText(/Esperando desde \d\d:\d\d/)).toBeInTheDocument();
  expect(screen.getByText(/El próximo empieza \d\d:\d\d/)).toBeInTheDocument();
  expect(screen.getByText('1 sin ver')).toBeInTheDocument();
});

it('la alerta activa dice en qué predio y desde cuándo', async () => {
  renderAttention();
  expect(await screen.findByText(/Depósito Sur · desde \d\d:\d\d/)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Atender: Alertas de pánico' })).toHaveAttribute(
    'href',
    '/alertas-panico',
  );
});

it('en columna, cada fila es un enlace con su cifra, y sin dato se dice así', async () => {
  renderAttention('column');
  const panic = await screen.findByRole('link', { name: 'Alertas de pánico: 1' });
  expect(panic).toHaveAttribute('href', '/alertas-panico');
  expect(screen.getByRole('link', { name: 'Ventanas sin sincronizar: 0' })).toHaveAttribute(
    'href',
    '/supervision',
  );
  const list = screen.getByRole('list');
  expect(within(list).getAllByRole('listitem')).toHaveLength(6);
});

it('en columna, una cifra con pendientes se muestra en su lugar', async () => {
  respondWith({
    '/reportes/pendientes': {
      ...pendientes,
      unsynced: { count: 5, oldestAt: '2026-11-23T06:00:00.000Z' },
    },
  });
  renderAttention('column');
  expect(
    await screen.findByRole('link', { name: 'Ventanas sin sincronizar: 5' }),
  ).toBeInTheDocument();
});

it('en columna, si lo pendiente falló, las cifras quedan como sin dato', async () => {
  api.state.failing.add('/reportes/pendientes');
  renderAttention('column');
  expect(
    await screen.findByRole('link', { name: 'Rondas en revisión: sin dato' }),
  ).toBeInTheDocument();
});
