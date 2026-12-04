import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { computeResponseTimes, type ResponseTimesReport } from '@garita/shared';
import { incidentPeriod, incidentReportData } from '@/test/incident-report-fixtures';
import { SiteTable } from './site-table';

const now = new Date('2026-10-03T02:00:00Z');
const depositoSur = { id: 'p1', name: 'Depósito Sur' };
const plantaEste = { id: 'p2', name: 'Planta Este' };
const oficinas = { id: 'p3', name: 'Oficinas Centro' };
const sinRondas = { id: 'p5', name: 'Sin rondas' };
const ana = { id: 'ana', name: 'Ana Ríos' };
const bruno = { id: 'bruno', name: 'Bruno Paz' };

function incident(site: { id: string; name: string }, severity: 'high' | 'low') {
  return {
    type: 'intrusion' as const,
    classificationStatus: 'internal' as const,
    severity,
    site,
    occurredAtDevice: '2026-10-01T02:00:00Z',
    trustedAt: null,
    receivedAt: '2026-10-01T02:00:00Z',
  };
}

const incidents = incidentReportData(
  [incident(depositoSur, 'high'), incident(depositoSur, 'low'), incident(plantaEste, 'low')],
  now,
);

const times: ResponseTimesReport = {
  ...incidentPeriod,
  ...computeResponseTimes(
    [
      {
        site: depositoSur,
        triggeredAt: '2026-10-01T03:00:00Z',
        confirmedAt: '2026-10-01T03:17:00Z',
        confirmedBy: ana,
        escalatedAt: '2026-10-01T03:10:00Z',
      },
      {
        site: plantaEste,
        triggeredAt: '2026-10-01T04:00:00Z',
        confirmedAt: '2026-10-01T04:05:00Z',
        confirmedBy: bruno,
        escalatedAt: null,
      },
      {
        site: oficinas,
        triggeredAt: '2026-10-01T05:00:00Z',
        confirmedAt: '2026-10-01T05:02:00Z',
        confirmedBy: ana,
        escalatedAt: null,
      },
    ],
    [
      {
        site: sinRondas,
        startedAt: '2026-10-01T07:00:00Z',
        responses: [],
      },
    ],
    [
      {
        site: depositoSur,
        startedAt: '2026-10-01T02:30:00Z',
        responses: [{ by: bruno, at: '2026-10-01T04:02:00Z' }],
      },
    ],
  ),
  previousTotals: computeResponseTimes([], [], []).totals,
};

function renderTable(props: Partial<Parameters<typeof SiteTable>[0]> = {}) {
  const onSelectSite = jest.fn();
  render(
    <SiteTable report={incidents} times={times} isAdmin onSelectSite={onSelectSite} {...props} />,
  );
  return { onSelectSite };
}

function cellOf(table: HTMLElement, rowIndex: number, header: string) {
  const headers = within(table)
    .getAllByRole('columnheader')
    .map((th) => th.textContent.replace(/[▲▼]/g, '').trim());
  const row = within(table).getAllByRole('row')[rowIndex + 1];
  if (!row) throw new Error('Missing row');
  const cell = within(row).getAllByRole('cell')[headers.indexOf(header)];
  if (!cell) throw new Error('Missing cell: ' + header);
  return cell;
}

function rowsOf(table: HTMLElement) {
  return within(table)
    .getAllByRole('row')
    .slice(1)
    .map((row) =>
      within(row)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    );
}

it('ordena los predios por incidentes y suma los que solo tienen pánicos', () => {
  renderTable();
  const table = screen.getByRole('table', { name: 'Incidentes y respuesta por predio' });
  const names = rowsOf(table).map((cells) => cells[0]);
  expect(names).toEqual(['Depósito Sur', 'Planta Este', 'Oficinas Centro']);
});

it('deja fuera los predios sin pánicos ni clasificaciones', () => {
  renderTable();
  expect(screen.queryByText('Sin rondas')).not.toBeInTheDocument();
});

it('abre los incidentes del predio al tocar su nombre, pero no en los que no tienen', async () => {
  const user = userEvent.setup();
  const { onSelectSite } = renderTable();
  await user.click(screen.getByRole('button', { name: 'Ver incidentes: Depósito Sur' }));
  expect(onSelectSite).toHaveBeenCalledWith('p1', 'Depósito Sur');
  expect(
    screen.queryByRole('button', { name: 'Ver incidentes: Oficinas Centro' }),
  ).not.toBeInTheDocument();
  expect(screen.getByText('Oficinas Centro')).toBeInTheDocument();
});

it('dibuja la barra de incidentes en proporción al predio con más', () => {
  const { container } = render(
    <SiteTable report={incidents} times={times} isAdmin onSelectSite={jest.fn()} />,
  );
  const bars = [...container.querySelectorAll<HTMLElement>('span.h-full.bg-foreground')];
  expect(bars.map((bar) => bar.style.width)).toEqual(['100%', '50%', '0%']);
});

it('muestra el promedio de respuesta con el máximo abajo, y "—" donde no hubo respuestas', () => {
  renderTable();
  const table = screen.getByRole('table', { name: 'Incidentes y respuesta por predio' });
  const [depositoRow, plantaRow] = within(table).getAllByRole('row').slice(1);
  expect(cellOf(table, 0, 'Respuesta a pánico').textContent).toMatch(/^17 min/);
  expect(depositoRow).toHaveTextContent('máx. 17 min');
  if (!plantaRow) throw new Error('Missing Planta Este row');
  // Planta Este no tiene clasificaciones: esa columna queda con raya.
  expect(within(plantaRow).getAllByText('—').length).toBeGreaterThan(0);
});

it('destaca los pendientes distintos de cero con el color de peligro', () => {
  renderTable();
  const table = screen.getByRole('table', { name: 'Incidentes y respuesta por predio' });
  // Depósito Sur escaló un pánico: destacado. Planta Este no escaló: el cero queda apagado.
  expect(cellOf(table, 0, 'Escalados').querySelector('span')).toHaveClass('text-danger');
  expect(cellOf(table, 1, 'Escalados').querySelector('span')).toHaveClass('text-muted-foreground');
});

it('cambia a la vista por supervisor con sus pánicos y clasificaciones', async () => {
  const user = userEvent.setup();
  renderTable();
  await user.click(screen.getByRole('button', { name: 'Por supervisor' }));
  const table = screen.getByRole('table', { name: 'Tiempos por supervisor' });
  expect(rowsOf(table).map((cells) => [cells[0], cells[1]])).toEqual([
    ['Ana Ríos', '2'],
    ['Bruno Paz', '1'],
  ]);
  expect(
    screen.queryByRole('table', { name: 'Incidentes y respuesta por predio' }),
  ).not.toBeInTheDocument();
});

it('a un supervisor le muestra solo sus propios tiempos', async () => {
  const user = userEvent.setup();
  const own = { id: 'ana', name: 'Ana Ríos', times: times.totals };
  const supervised: ResponseTimesReport = {
    ...incidentPeriod,
    totals: times.totals,
    previousTotals: times.previousTotals,
    bySite: times.bySite,
    own,
  };
  renderTable({ times: supervised, isAdmin: false });
  await user.click(screen.getByRole('button', { name: 'Mis tiempos' }));
  const table = screen.getByRole('table', { name: 'Tiempos por supervisor' });
  expect(rowsOf(table)).toHaveLength(1);
  expect(within(table).getByText('Ana Ríos')).toBeInTheDocument();
});

it('sin predios con datos avisa que el período está vacío', () => {
  const empty = incidentReportData([], now);
  renderTable({
    report: empty,
    times: {
      ...incidentPeriod,
      ...computeResponseTimes([], [], []),
      previousTotals: times.previousTotals,
    },
  });
  expect(screen.getByText('Sin datos en el período')).toBeInTheDocument();
});

it('sin supervisores con respuestas avisa que el período está vacío', async () => {
  const user = userEvent.setup();
  renderTable({
    times: {
      ...incidentPeriod,
      ...computeResponseTimes([], [], []),
      previousTotals: times.previousTotals,
    },
  });
  await user.click(screen.getByRole('button', { name: 'Por supervisor' }));
  expect(screen.getByText('Sin datos en el período')).toBeInTheDocument();
});

it('ordena los predios por cualquier columna con valor, de menor a mayor y luego al revés', async () => {
  renderTable();
  const table = screen.getByRole('table', { name: 'Incidentes y respuesta por predio' });
  const user = userEvent.setup();
  for (const header of [
    'Predio',
    'Incidentes',
    'Graves',
    'Respuesta a pánico',
    'Clasificación',
    'Sin confirmar',
    'Sin clasificar',
    'Escalados',
  ]) {
    await user.click(screen.getByRole('button', { name: header }));
    expect(screen.getByRole('columnheader', { name: header })).toHaveAttribute(
      'aria-sort',
      'ascending',
    );
    await user.click(screen.getByRole('button', { name: header }));
    expect(screen.getByRole('columnheader', { name: header })).toHaveAttribute(
      'aria-sort',
      'descending',
    );
  }
  await user.click(screen.getByRole('button', { name: 'Incidentes' }));
  expect(rowsOf(table)[0]?.[0]).toBe('Oficinas Centro');
  await user.click(screen.getByRole('button', { name: 'Incidentes' }));
  expect(rowsOf(table)[0]?.[0]).toBe('Depósito Sur');
});

it('ordena la vista por supervisor por pánicos', async () => {
  const user = userEvent.setup();
  renderTable();
  await user.click(screen.getByRole('button', { name: 'Por supervisor' }));
  const table = screen.getByRole('table', { name: 'Tiempos por supervisor' });
  await user.click(screen.getByRole('button', { name: 'Pánicos' }));
  expect(rowsOf(table).map((cells) => cells[0])).toEqual(['Bruno Paz', 'Ana Ríos']);
  await user.click(screen.getByRole('button', { name: 'Clasificados' }));
  expect(screen.getByRole('columnheader', { name: 'Clasificados' })).toHaveAttribute(
    'aria-sort',
    'ascending',
  );
  expect(rowsOf(table).map((cells) => cells[0])).toEqual(['Ana Ríos', 'Bruno Paz']);
  await user.click(screen.getByRole('button', { name: 'Respuesta a pánico' }));
  expect(screen.getByRole('columnheader', { name: 'Respuesta a pánico' })).toHaveAttribute(
    'aria-sort',
    'ascending',
  );
  await user.click(screen.getByRole('button', { name: 'Escalados' }));
  expect(screen.getByRole('columnheader', { name: 'Escalados' })).toHaveAttribute(
    'aria-sort',
    'ascending',
  );
});

it('con igual cantidad de incidentes ordena por nombre, y un predio sin respuestas muestra raya', async () => {
  const galpon = { id: 'p6', name: 'Galpón Norte' };
  const report = incidentReportData([incident(plantaEste, 'low'), incident(galpon, 'low')], now);
  renderTable({ report });
  const table = screen.getByRole('table', { name: 'Incidentes y respuesta por predio' });
  expect(rowsOf(table).map((cells) => cells[0])).toEqual([
    'Galpón Norte',
    'Planta Este',
    'Depósito Sur',
    'Oficinas Centro',
  ]);
  expect(cellOf(table, 0, 'Respuesta a pánico')).toHaveTextContent('—');
  expect(cellOf(table, 0, 'Sin confirmar').querySelector('span')).toHaveClass(
    'text-muted-foreground',
  );
  // Ordenar por pendientes también cuenta como cero donde no hay respuestas.
  const user = userEvent.setup();
  for (const header of ['Escalados', 'Sin confirmar', 'Sin clasificar']) {
    await user.click(screen.getByRole('button', { name: header }));
    expect(screen.getByRole('columnheader', { name: header })).toHaveAttribute(
      'aria-sort',
      'ascending',
    );
  }
  await user.click(screen.getByRole('button', { name: 'Escalados' }));
  expect(rowsOf(table).at(-1)?.[0]).toBe('Depósito Sur');
});

it('sin confirmar y sin clasificar ordenan un predio sin datos como cero, por debajo de uno con pendientes', async () => {
  const galpon = { id: 'p6', name: 'Galpón Norte' };
  const report = incidentReportData(
    [incident(plantaEste, 'low'), incident(plantaEste, 'high'), incident(galpon, 'low')],
    now,
  );
  const withPending: ResponseTimesReport = {
    ...incidentPeriod,
    ...computeResponseTimes(
      [
        {
          site: plantaEste,
          triggeredAt: '2026-10-01T04:00:00Z',
          confirmedAt: null,
          confirmedBy: null,
          escalatedAt: null,
        },
      ],
      [],
      [{ site: plantaEste, startedAt: '2026-10-01T04:00:00Z', responses: [] }],
    ),
    previousTotals: computeResponseTimes([], [], []).totals,
  };
  renderTable({ report, times: withPending });
  const table = screen.getByRole('table', { name: 'Incidentes y respuesta por predio' });
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Sin confirmar' }));
  expect(rowsOf(table).map((cells) => cells[0])).toEqual(['Galpón Norte', 'Planta Este']);
  await user.click(screen.getByRole('button', { name: 'Sin clasificar' }));
  expect(rowsOf(table).map((cells) => cells[0])).toEqual(['Galpón Norte', 'Planta Este']);
});

it('con dos pánicos, el promedio y el máximo se muestran como valores distintos', () => {
  const twoPanics: ResponseTimesReport = {
    ...incidentPeriod,
    ...computeResponseTimes(
      [
        {
          site: depositoSur,
          triggeredAt: '2026-10-01T03:00:00Z',
          confirmedAt: '2026-10-01T03:17:00Z',
          confirmedBy: ana,
          escalatedAt: null,
        },
        {
          site: depositoSur,
          triggeredAt: '2026-10-01T06:00:00Z',
          confirmedAt: '2026-10-01T06:05:00Z',
          confirmedBy: ana,
          escalatedAt: null,
        },
      ],
      [],
      [],
    ),
    previousTotals: computeResponseTimes([], [], []).totals,
  };
  renderTable({ times: twoPanics });
  const table = screen.getByRole('table', { name: 'Incidentes y respuesta por predio' });
  const depositoRow = within(table).getAllByRole('row')[1];
  // Promedio (17 + 5) / 2 = 11 min; el máximo sigue siendo 17 min.
  expect(cellOf(table, 0, 'Respuesta a pánico').textContent).toMatch(/^11 min/);
  expect(depositoRow).toHaveTextContent('máx. 17 min');
});
