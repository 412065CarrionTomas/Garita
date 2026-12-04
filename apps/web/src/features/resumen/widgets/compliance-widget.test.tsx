import type * as React from 'react';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComplianceReport, LayoutItem } from '@garita/shared';
import { apiGet, ApiError } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import { compliance } from '@/test/summary-api';
import { ComplianceWidget } from './compliance-widget';

jest.mock('@/lib/api-client', () => {
  const actual: Record<string, unknown> = jest.requireActual('@/lib/api-client');
  return { ApiError: actual.ApiError, apiGet: jest.fn() };
});
/**
 * Recharts no dibuja en jsdom. Cada `Bar` llama a su `shape` una vez por día que recibe el
 * `BarChart`; el número de días viaja por contexto, así el mock no guarda estado entre renders.
 */
jest.mock('recharts', () => {
  const { createContext, createElement: h, useContext } = jest.requireActual<typeof React>('react');
  const DaysContext = createContext(0);
  const Empty = () => null;
  const exported = {
    ResponsiveContainer: ({ children }: { children: React.ReactNode }) => children,
    BarChart: ({ children, data }: { children: React.ReactNode; data: unknown[] }) =>
      h(
        DaysContext.Provider,
        { value: data.length },
        h('svg', { 'data-testid': 'bar-chart' }, children),
      ),
    Bar: ({ shape }: { shape: (props: { index: number }) => React.ReactNode }) => {
      const days = useContext(DaysContext);
      return h(
        'g',
        null,
        Array.from({ length: days }, (_, index) => h('g', { key: index }, shape({ index }))),
      );
    },
    LineChart: ({ children }: { children: React.ReactNode }) =>
      h('svg', { 'data-testid': 'line-chart' }, children),
    Rectangle: ({ fill }: { fill: string }) => h('rect', { 'data-testid': 'bar', fill }),
  };
  return new Proxy(exported, {
    get: (target, key: string) => (key in target ? target[key as keyof typeof target] : Empty),
  });
});

function item(overrides: Partial<LayoutItem> = {}): LayoutItem {
  return {
    id: 'compliance',
    x: 0,
    y: 0,
    w: 64,
    h: 72,
    hidden: false,
    presentation: 'bars',
    settings: {},
    ...overrides,
  };
}

/** Fixture de la API con los días y totales que haga falta; el resto sale de `compliance`. */
function report(overrides: Partial<ComplianceReport>): ComplianceReport {
  return { ...compliance, ...overrides };
}

function mockReport(data: ComplianceReport) {
  jest.mocked(apiGet).mockImplementation((path: string) => {
    if (!path.startsWith('/reportes/rondas')) return Promise.reject(new Error(`sin mock: ${path}`));
    return Promise.resolve(data);
  });
}

beforeEach(() => {
  jest.mocked(apiGet).mockReset();
  mockReport(compliance);
});

it('muestra el estado de carga y, si falla, reintenta', async () => {
  const user = userEvent.setup();
  jest.mocked(apiGet).mockReturnValueOnce(new Promise(() => undefined));
  const { unmount } = renderWithQueryClient(<ComplianceWidget item={item()} />);
  expect(screen.getByRole('status', { name: 'Cargando el cumplimiento' })).toBeInTheDocument();
  unmount();

  jest.mocked(apiGet).mockRejectedValueOnce(new ApiError('falla', 500));
  renderWithQueryClient(<ComplianceWidget item={item()} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos cargar el cumplimiento.');
  await user.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect(await screen.findByText('94,2 %', { selector: '.text-3xl' })).toBeInTheDocument();
});

it('resume el cumplimiento del período con sus demoras y los días bajo el umbral', async () => {
  renderWithQueryClient(<ComplianceWidget item={item({ settings: { period: '7d' } })} />);
  expect(await screen.findByText('94,2 %', { selector: '.text-3xl' })).toBeInTheDocument();
  expect(screen.getByText('Cumplimiento · 7 días')).toBeInTheDocument();
  expect(screen.getByText(/de ventanas cumplidas/)).toHaveTextContent('412 de 437 evaluadas');
  expect(screen.getByText('41 con demora')).toBeInTheDocument();
  expect(screen.getByText('1 día bajo 90 %')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Ver cumplimiento →' })).toHaveAttribute(
    'href',
    '/cumplimiento',
  );
});

it('desglosa las rondas por estado y lo que queda fuera del porcentaje', async () => {
  renderWithQueryClient(<ComplianceWidget item={item()} />);
  await screen.findByText('94,2 %', { selector: '.text-3xl' });
  expect(screen.getByText('Rondas por estado')).toBeInTheDocument();
  expect(screen.getByText(/A tiempo/)).toHaveTextContent('A tiempo 371');
  expect(screen.getByText(/Con demora/)).toHaveTextContent('Con demora 41');
  expect(screen.getByText(/Incompletas/)).toHaveTextContent('Incompletas 14');
  expect(screen.getByText(/No realizadas/)).toHaveTextContent('No realizadas 11');
  expect(screen.getByText(/Fuera del porcentaje/)).toHaveTextContent(
    'Fuera del porcentaje: 0 en revisión · 0 sin sincronizar',
  );
});

it('no dibuja un segmento para los estados en cero', async () => {
  mockReport(report({ totals: { ...compliance.totals, complete_late: 0 } }));
  const { container } = renderWithQueryClient(<ComplianceWidget item={item()} />);
  await screen.findByText(/A tiempo/);
  const bar = container.querySelector('div[aria-hidden="true"].h-6');
  expect(bar?.children).toHaveLength(3);
  expect(container.querySelector('.bg-warning')).not.toBeInTheDocument();
});

it('en plural cuenta los días bajo el umbral', async () => {
  mockReport(
    report({
      daily: [
        { id: '2026-11-21', name: '2026-11-21', totals: { ...compliance.totals, percentage: 70 } },
        { id: '2026-11-22', name: '2026-11-22', totals: { ...compliance.totals, percentage: 86 } },
        { id: '2026-11-23', name: '2026-11-23', totals: { ...compliance.totals, percentage: 95 } },
      ],
    }),
  );
  renderWithQueryClient(<ComplianceWidget item={item()} />);
  expect(await screen.findByText('2 días bajo 90 %')).toBeInTheDocument();
  // El eje arranca en múltiplos de 10, cinco puntos por debajo del peor día.
  expect(
    screen.getByText('Eje desde 60 %. Línea roja punteada: umbral de 90 %.'),
  ).toBeInTheDocument();
});

it('en la tabla muestra cada día con su cumplimiento y "Sin datos" cuando no hay ventanas', async () => {
  mockReport(
    report({
      daily: [
        { id: '2026-11-22', name: '2026-11-22', totals: { ...compliance.totals, percentage: 86 } },
        {
          id: '2026-11-23',
          name: '2026-11-23',
          totals: { ...compliance.totals, evaluated: 0, percentage: null },
        },
      ],
    }),
  );
  renderWithQueryClient(<ComplianceWidget item={item({ presentation: 'table' })} />);
  const table = await screen.findByRole('table', { name: 'Cumplimiento por día' });
  expect(table).not.toHaveClass('sr-only');
  const rows = within(table)
    .getAllByRole('row')
    .slice(1)
    .map((row) =>
      within(row)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    );
  expect(rows).toEqual([
    ['22/11', '437', '86 %Bajo umbral'],
    ['23/11', '0', 'Sin datos'],
  ]);
  expect(screen.queryByRole('figure')).not.toBeInTheDocument();
});

it('sin días con datos el eje arranca en 0', async () => {
  mockReport(
    report({
      daily: [
        {
          id: '2026-11-22',
          name: '2026-11-22',
          totals: { ...compliance.totals, evaluated: 0, percentage: null },
        },
      ],
    }),
  );
  renderWithQueryClient(<ComplianceWidget item={item()} />);
  expect(
    await screen.findByText('Eje desde 0 %. Línea roja punteada: umbral de 90 %.'),
  ).toBeInTheDocument();
});

it('dibuja las barras con trama de falla solo en los días bajo el umbral', async () => {
  const { container } = renderWithQueryClient(<ComplianceWidget item={item()} />);
  await screen.findByTestId('bar-chart');
  const [failingDay, okDay] = [...container.querySelectorAll<HTMLElement>('[data-testid="bar"]')];
  expect(failingDay?.getAttribute('fill')).toMatch(/^url\(#compliance-failure-/);
  expect(okDay?.getAttribute('fill')).toBe('var(--foreground)');
  expect(
    screen.getByText('Eje desde 80 %. Línea roja punteada: umbral de 90 %.'),
  ).toBeInTheDocument();
});

it('con la presentación de línea dibuja la línea y no las barras', async () => {
  const { container } = renderWithQueryClient(
    <ComplianceWidget item={item({ presentation: 'line' })} />,
  );
  await screen.findByText('94,2 %', { selector: '.text-3xl' });
  expect(screen.getByTestId('line-chart')).toBeInTheDocument();
  expect(container.querySelector('[data-testid="bar-chart"]')).not.toBeInTheDocument();
  expect(
    screen.getByText('Eje desde 80 %. Línea roja punteada: umbral de 90 %.'),
  ).toBeInTheDocument();
});

it('sin rondas evaluadas explica que todavía no hay datos', async () => {
  mockReport(
    report({
      totals: {
        ...compliance.totals,
        evaluated: 0,
        complete: 0,
        complete_late: 0,
        incomplete: 0,
        not_done: 0,
        percentage: null,
      },
    }),
  );
  renderWithQueryClient(<ComplianceWidget item={item()} />);
  expect(
    await screen.findByText('Todavía no hay rondas evaluadas en el período.'),
  ).toBeInTheDocument();
  expect(screen.queryByText('Rondas por estado')).not.toBeInTheDocument();
});
