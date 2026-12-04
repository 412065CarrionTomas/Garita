import { screen, waitFor, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { computePanicReport, computeResponseTimes, type IncidentReportData } from '@garita/shared';
import { apiGet } from '@/lib/api-client';
import { useAuth } from '@/features/auth/auth-context';
import { incidentReportData } from '@/test/incident-report-fixtures';
import { renderWithQueryClient } from '@/test/render';
import { IncidentReportsPage } from './incident-reports-page';

jest.mock('@/lib/api-client', () => ({ apiGet: jest.fn() }));
jest.mock('@/features/auth/auth-context', () => ({ useAuth: jest.fn() }));

const period = { desde: '2026-10-01', hasta: '2026-11-01', timezone: 'UTC' };
const incidentReport = incidentReportData(
  [
    {
      type: 'intrusion',
      classificationStatus: 'internal',
      severity: 'high',
      site: { id: 'p', name: 'Depósito' },
      // Jueves 1/10/2026, 02:00 UTC.
      occurredAtDevice: '2026-10-01T02:00:00Z',
      trustedAt: null,
      receivedAt: '2026-10-01T02:00:00Z',
    },
  ],
  new Date('2026-10-03T02:00:00Z'),
  {
    previous: { desde: '2026-08-31', hasta: '2026-10-01', total: 4, highSeverity: 0 },
    openFollowUpsTotal: 1,
    openFollowUpsByAge: { week: 1, month: 0, older: 0 },
    openFollowUps: [
      {
        id: 'i1',
        type: 'intrusion',
        site: { id: 'p', name: 'Depósito' },
        severity: 'high',
        openedAt: '2026-10-01T03:00:00.000Z',
        ageMs: 30 * 3_600_000,
        lastAction: 'Se pidió presupuesto del cerco',
      },
    ],
    filters: { sites: [{ id: 'p', name: 'Depósito' }], clients: [{ id: 'c', name: 'Cliente' }] },
  },
);
const response = computeResponseTimes(
  [
    {
      site: { id: 'p', name: 'Depósito' },
      triggeredAt: '2026-10-01T03:10:00Z',
      confirmedAt: '2026-10-01T03:27:00Z',
      confirmedBy: { id: 's', name: 'Ana' },
      escalatedAt: '2026-10-01T03:26:00Z',
    },
  ],
  [],
  [],
);
const emptyTimes = computeResponseTimes([], [], []).totals;
let role: 'admin' | 'supervisor';
beforeEach(() => {
  jest.mocked(apiGet).mockReset();
  role = 'admin';
  window.history.pushState({}, '', '/incidentes-y-respuesta');
  jest
    .mocked(useAuth)
    .mockImplementation(() => ({ user: { role }, loading: false }) as ReturnType<typeof useAuth>);
  jest.mocked(apiGet).mockImplementation((path, schema) => {
    const respond = (data: unknown) => Promise.resolve(schema.parse(data));
    if (path.includes('/incidentes/detalle'))
      return respond({
        total: 1,
        page: 1,
        pageSize: 25,
        items: [
          {
            id: 'i1',
            site: { id: 'p', name: 'Depósito' },
            type: 'intrusion',
            classificationStatus: 'internal',
            severity: 'high',
            followUpStatus: 'open',
            occurredAt: '2026-10-01T02:00:00.000Z',
          },
        ],
      });
    if (path.includes('/tiempos-de-respuesta'))
      return respond(
        role === 'admin'
          ? { ...period, ...response, previousTotals: emptyTimes }
          : {
              ...period,
              totals: response.totals,
              previousTotals: emptyTimes,
              bySite: response.bySite,
              own: response.bySupervisor[0],
            },
      );
    if (path.includes('/panico'))
      return respond({
        ...period,
        ...computePanicReport([{ outcome: 'false_alarm', channel: 'sms' }]),
        previous: { total: 2, falseAlarmProportion: 0.5 },
      });
    return respond(incidentReport);
  });
});
function renderPage() {
  return renderWithQueryClient(
    <MemoryRouter>
      <IncidentReportsPage />
    </MemoryRouter>,
  );
}

it('muestra cifras contra el período anterior, sin el aviso de pendientes repetido', async () => {
  renderPage();
  const kpis = await screen.findByText('Gravedad alta');
  expect(kpis).toBeInTheDocument();
  expect(screen.getByText('−3 respecto del período anterior')).toBeInTheDocument();
  expect(screen.getByText('+1 respecto del período anterior')).toBeInTheDocument();
  expect(screen.getByText('+50 pp respecto del período anterior')).toBeInTheDocument();
  expect(screen.queryByText(/pendientes de clasificar/)).not.toBeInTheDocument();
  expect(screen.queryByText(/Rondas incumplidas/)).not.toBeInTheDocument();
});

it('el mapa de calor abre el detalle del día y franja en un panel lateral', async () => {
  const user = userEvent.setup();
  renderPage();
  await user.click(await screen.findByRole('button', { name: 'Jue 02–04 h: 1 incidentes' }));
  expect(await screen.findByRole('dialog', { name: 'Jue 02–04 h' })).toBeInTheDocument();
  expect(apiGet).toHaveBeenCalledWith(
    expect.stringMatching(/\/reportes\/incidentes\/detalle\?.*dia=3&franja=2/),
    expect.anything(),
  );
  expect(await screen.findByRole('link', { name: /Intrusión/ })).toHaveAttribute(
    'href',
    '/incidentes/i1',
  );
});

it('junta incidentes y respuesta por predio, con los tiempos legibles', async () => {
  const user = userEvent.setup();
  renderPage();
  const table = await screen.findByRole('table', { name: 'Incidentes y respuesta por predio' });
  const row = within(table).getAllByRole('row')[1];
  expect(row).toHaveTextContent('Depósito');
  expect(row).toHaveTextContent('17 min 0 s');
  await user.click(within(table).getByRole('button', { name: 'Ver incidentes: Depósito' }));
  expect(apiGet).toHaveBeenCalledWith(
    expect.stringMatching(/\/reportes\/incidentes\/detalle\?.*predio=p/),
    expect.anything(),
  );
  await user.keyboard('{Escape}');
  await user.click(screen.getByRole('button', { name: 'Por supervisor' }));
  expect(screen.getByRole('table', { name: 'Tiempos por supervisor' })).toBeInTheDocument();
  expect(screen.getByText('Ana')).toBeInTheDocument();
});

it('resume lo abierto por antigüedad y enlaza a la lista completa', async () => {
  renderPage();
  expect(
    await screen.findByRole('table', { name: 'Incidentes con seguimiento abierto' }),
  ).toBeInTheDocument();
  expect(screen.getByText('menos de 7 días').nextSibling).toHaveTextContent('1');
  expect(screen.getByText('Se pidió presupuesto del cerco')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Ver el seguimiento →' })).toHaveAttribute(
    'href',
    '/incidentes?vista=todos&seguimiento=open&orden=fecha%3Aasc',
  );
});

it('las gravedades suman el total y la franja de pánico abre su detalle', async () => {
  const user = userEvent.setup();
  renderPage();
  expect(await screen.findByRole('button', { name: /^Sin asignar: 0/ })).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Por SMS: 1. Ver detalle' }));
  expect(apiGet).toHaveBeenCalledWith(
    expect.stringMatching(/\/reportes\/panico\/detalle\?.*canal=sms/),
    expect.anything(),
  );
});

it('el supervisor ve sus propios tiempos', async () => {
  role = 'supervisor';
  const user = userEvent.setup();
  renderPage();
  await user.click(await screen.findByRole('button', { name: 'Mis tiempos' }));
  expect(screen.getByText('Ana')).toBeInTheDocument();
});

it('los filtros van en una sola barra y se aplican al cambiar', async () => {
  const user = userEvent.setup();
  renderPage();
  await screen.findByText('Gravedad alta');
  await user.selectOptions(screen.getByRole('combobox', { name: 'Predio' }), 'p');
  await waitFor(() => {
    expect(apiGet).toHaveBeenCalledWith(expect.stringContaining('predio=p'), expect.anything());
  });
  await user.click(screen.getByRole('button', { name: 'Fechas' }));
  fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2027-01-01' } });
  // El aviso va junto a las fechas y el reporte sigue siendo el del último período válido.
  expect(await screen.findByRole('alert')).toHaveTextContent('va antes');
  expect(screen.getByRole('button', { name: 'Exportar a PDF' })).toBeEnabled();
  await user.click(screen.getByRole('button', { name: '7 días' }));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('una fecha mal escrita en la URL no rompe la pantalla', async () => {
  window.history.pushState({}, '', '/incidentes-y-respuesta?desde=2026-10-01&hasta=nada');
  renderPage();
  expect(await screen.findByRole('alert')).toHaveTextContent('El período no es válido');
});

it('no muestra predios ni supervisores que solo tuvieron rondas incumplidas', async () => {
  const user = userEvent.setup();
  const base = jest.mocked(apiGet).getMockImplementation();
  if (!base) throw new Error('Falta el mock de la API');
  // Una ronda incumplida no tiene pánicos ni clasificaciones: esas filas serían solo ceros.
  const missedOnly = computeResponseTimes(
    [],
    [
      {
        site: { id: 'q', name: 'Galpón' },
        startedAt: '2026-10-01T03:00:00Z',
        responses: [{ at: '2026-10-01T03:20:00Z', by: { id: 'l', name: 'Luis' } }],
      },
    ],
    [],
  );
  jest.mocked(apiGet).mockImplementation((path, schema) =>
    path.includes('/tiempos-de-respuesta')
      ? Promise.resolve(
          schema.parse({
            ...period,
            ...response,
            bySite: [...response.bySite, ...missedOnly.bySite],
            bySupervisor: [...response.bySupervisor, ...missedOnly.bySupervisor],
            previousTotals: emptyTimes,
          }),
        )
      : base(path, schema),
  );
  renderPage();
  const table = await screen.findByRole('table', { name: 'Incidentes y respuesta por predio' });
  expect(within(table).getByText('Depósito')).toBeInTheDocument();
  expect(within(table).queryByText('Galpón')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Por supervisor' }));
  expect(screen.getByText('Ana')).toBeInTheDocument();
  expect(screen.queryByText('Luis')).not.toBeInTheDocument();
});

it('un error de carga no deja el esqueleto de espera', async () => {
  const base = jest.mocked(apiGet).getMockImplementation();
  if (!base) throw new Error('Falta el mock de la API');
  jest
    .mocked(apiGet)
    .mockImplementation((path, schema) =>
      path.includes('/panico') ? Promise.reject(new Error('sin red')) : base(path, schema),
    );
  renderPage();
  expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos cargar todo el reporte');
  expect(screen.queryByText('Cargando reporte…')).not.toBeInTheDocument();
});

it('avisa cuántos seguimientos abiertos quedan fuera de los más antiguos', async () => {
  const base = jest.mocked(apiGet).getMockImplementation();
  if (!base) throw new Error('Falta el mock de la API');
  const many = Array.from({ length: 11 }, (_, index) => ({
    ...incidentReport.openFollowUps[0],
    id: `i${String(index)}`,
  }));
  jest
    .mocked(apiGet)
    .mockImplementation((path, schema) =>
      path.startsWith('/reportes/incidentes?')
        ? Promise.resolve(
            schema.parse({ ...incidentReport, openFollowUpsTotal: 11, openFollowUps: many }),
          )
        : base(path, schema),
    );
  renderPage();
  expect(await screen.findByText('Los 10 más antiguos de 11.')).toBeInTheDocument();
});

/** Cambia la respuesta de /reportes/incidentes; el resto de la API queda como en `beforeEach`. */
function overrideIncidents(changes: Partial<IncidentReportData>) {
  const base = jest.mocked(apiGet).getMockImplementation();
  if (!base) throw new Error('Falta el mock de la API');
  jest
    .mocked(apiGet)
    .mockImplementation((path, schema) =>
      path.startsWith('/reportes/incidentes?')
        ? Promise.resolve(schema.parse({ ...incidentReport, ...changes }))
        : base(path, schema),
    );
}

it('un indicador igual al período anterior lo dice, y uno que mejoró lo marca', async () => {
  overrideIncidents({ previous: { ...incidentReport.previous, highSeverity: 1 } });
  const first = renderPage();
  expect(await screen.findByText('Igual que el período anterior')).toBeInTheDocument();
  first.unmount();
  overrideIncidents({
    highSeverity: 0,
    previous: { ...incidentReport.previous, highSeverity: 2 },
  });
  renderPage();
  expect(await screen.findByText('−2 respecto del período anterior')).toBeInTheDocument();
  expect(screen.getByText('(mejoró)')).toBeInTheDocument();
});

it('sin falsas alarmas medidas muestra guion y dice que no hay datos', async () => {
  const base = jest.mocked(apiGet).getMockImplementation();
  if (!base) throw new Error('Falta el mock de la API');
  jest.mocked(apiGet).mockImplementation((path, schema) =>
    path.includes('/panico')
      ? Promise.resolve(
          schema.parse({
            ...period,
            ...computePanicReport([]),
            previous: { total: 0, falseAlarmProportion: null },
          }),
        )
      : base(path, schema),
  );
  renderPage();
  const kpi = (await screen.findByText('Falsas alarmas', { selector: 'dt' })).parentElement;
  if (!kpi) throw new Error('Falta el indicador de falsas alarmas');
  expect(within(kpi).getByText('—')).toBeInTheDocument();
  expect(within(kpi).getByText('Sin datos de este período')).toBeInTheDocument();
});

it('las barras por tipo y por gravedad abren su detalle', async () => {
  const user = userEvent.setup();
  renderPage();
  await user.click(await screen.findByRole('button', { name: /^Intrusión: 1\. Ver detalle$/ }));
  expect(await screen.findByRole('dialog', { name: 'Intrusión' })).toBeInTheDocument();
  expect(apiGet).toHaveBeenCalledWith(
    expect.stringMatching(/\/reportes\/incidentes\/detalle\?.*tipo=intrusion/),
    expect.anything(),
  );
  await user.keyboard('{Escape}');
  await user.click(screen.getByRole('button', { name: /^Alta: 1\. Ver detalle$/ }));
  expect(await screen.findByRole('dialog', { name: 'Gravedad: alta' })).toBeInTheDocument();
  expect(apiGet).toHaveBeenCalledWith(
    expect.stringMatching(/\/reportes\/incidentes\/detalle\?.*gravedad=high/),
    expect.anything(),
  );
});

it('mientras llega el reporte de otro predio no abre detalle con datos viejos', async () => {
  const user = userEvent.setup();
  const base = jest.mocked(apiGet).getMockImplementation();
  if (!base) throw new Error('Falta el mock de la API');
  jest
    .mocked(apiGet)
    .mockImplementation((path, schema) =>
      path.startsWith('/reportes/incidentes?predio=p')
        ? new Promise(() => undefined)
        : base(path, schema),
    );
  renderPage();
  await screen.findByText('Gravedad alta');
  await user.selectOptions(screen.getByRole('combobox', { name: 'Predio' }), 'p');
  await user.click(await screen.findByRole('button', { name: 'Jue 02–04 h: 1 incidentes' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

it('quitar el filtro de predio vuelve a consultar sin ese parámetro', async () => {
  const user = userEvent.setup();
  renderPage();
  await screen.findByText('Gravedad alta');
  await user.selectOptions(screen.getByRole('combobox', { name: 'Predio' }), 'p');
  await waitFor(() => {
    expect(apiGet).toHaveBeenCalledWith(expect.stringContaining('predio=p'), expect.anything());
  });
  jest.mocked(apiGet).mockClear();
  await user.selectOptions(screen.getByRole('combobox', { name: 'Predio' }), '');
  await waitFor(() => {
    expect(apiGet).toHaveBeenCalledWith(
      expect.stringContaining('/reportes/incidentes?'),
      expect.anything(),
    );
  });
  const paths = jest.mocked(apiGet).mock.calls.map(([path]) => path);
  expect(paths.filter((path) => path.includes('predio='))).toEqual([]);
});

it('un rango de más de 12 meses no se aplica y lo dice; uno válido sí consulta', async () => {
  const user = userEvent.setup();
  renderPage();
  await screen.findByText('Gravedad alta');
  await user.click(screen.getByRole('button', { name: 'Fechas' }));
  jest.mocked(apiGet).mockClear();
  fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2025-01-01' } });
  expect(await screen.findByRole('alert')).toHaveTextContent('Hasta 12 meses.');
  expect(apiGet).not.toHaveBeenCalledWith(
    expect.stringContaining('desde=2025-01-01'),
    expect.anything(),
  );
  fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-09-01' } });
  await waitFor(() => {
    expect(apiGet).toHaveBeenCalledWith(
      expect.stringContaining('desde=2026-09-01&hasta=2026-11-01'),
      expect.anything(),
    );
  });
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('si falla un indicador, el aviso permite reintentar y vuelve a cargar', async () => {
  const user = userEvent.setup();
  const base = jest.mocked(apiGet).getMockImplementation();
  if (!base) throw new Error('Falta el mock de la API');
  let fail = true;
  jest
    .mocked(apiGet)
    .mockImplementation((path, schema) =>
      path.includes('/panico') && fail ? Promise.reject(new Error('sin red')) : base(path, schema),
    );
  renderPage();
  const alert = await screen.findByRole('alert');
  fail = false;
  await user.click(within(alert).getByRole('button', { name: 'Reintentar' }));
  expect(await screen.findByText('Alertas de pánico (1)')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('sin fechas en la URL y sin datos, los campos de fecha quedan vacíos y el error se ve', async () => {
  jest.mocked(apiGet).mockRejectedValue(new Error('sin red'));
  renderPage();
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  expect(screen.getByLabelText('Desde')).toHaveValue('');
  expect(screen.getByLabelText('Hasta')).toHaveValue('');
});
