import { screen, within, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type PortalRounds, PORTAL_VERIFICATION_MESSAGE } from '@garita/shared';
import { apiGet } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import { PortalPage } from './portal-page';

jest.mock('@/lib/api-client', () => ({ apiGet: jest.fn() }));
jest.mock('recharts', () => ({
  ResponsiveContainer: () => null,
  Bar: () => null,
  Rectangle: () => null,
  BarChart: () => null,
  Line: () => null,
  LineChart: () => null,
  XAxis: () => null,
  YAxis: () => null,
  Tooltip: () => null,
  CartesianGrid: () => null,
}));
const totals = {
  completa: 18,
  incompleta: 1,
  no_realizada: 1,
  en_verificacion: 2,
  evaluated: 20,
  percentage: 90,
};
const report: PortalRounds = {
  desde: '2026-10-01',
  hasta: '2026-11-01',
  timezone: 'UTC',
  totals,
  daily: [{ date: '2026-10-01', totals }],
  bySite: [{ site: { id: 'p1', name: 'Depósito Ruta 9' }, totals }],
  previous: { desde: '2026-08-31', hasta: '2026-10-01', totals: { ...totals, percentage: 85 } },
  verificationMessage: PORTAL_VERIFICATION_MESSAGE,
};
beforeEach(() => {
  jest.mocked(apiGet).mockReset();
  jest.mocked(apiGet).mockImplementation((path) => {
    if (path === '/portal/predios') return Promise.resolve([{ id: 'p1', name: 'Depósito Ruta 9' }]);
    if (path.includes('/fotos'))
      return Promise.resolve([
        { thumbnailUrl: 'https://photos.invalid/thumb', fullUrl: 'https://photos.invalid/full' },
      ]);
    if (path.includes('/rondas/dia'))
      return Promise.resolve({
        total: 1,
        page: 1,
        pageSize: 10,
        items: [
          {
            site: { id: 'p1', name: 'Depósito Ruta 9' },
            startsAt: '2026-10-01T10:00:00Z',
            endsAt: '2026-10-01T11:00:00Z',
            status: 'completa',
          },
        ],
      });
    if (path.includes('/incidentes'))
      return Promise.resolve({
        total: 1,
        page: 1,
        pageSize: 10,
        items: [
          {
            id: 'i1',
            type: 'intrusion',
            site: { id: 'p1', name: 'Depósito Ruta 9' },
            occurredAt: '2026-10-01T10:00:00Z',
            clientNote: 'Portón reparado',
            photoCount: 1,
          },
        ],
        summary: { withPhotos: 1, topType: { type: 'intrusion', count: 1 } },
      });
    if (path.includes('/emergencias'))
      return Promise.resolve({
        total: 1,
        page: 1,
        pageSize: 10,
        items: [
          {
            site: { id: 'p1', name: 'Depósito Ruta 9' },
            triggeredAt: '2026-10-01T10:00:00Z',
            responseTimeMs: 45000,
          },
        ],
        summary: { medianMs: 45000, maxMs: 45000 },
      });
    return Promise.resolve(report);
  });
});
it('muestra indicadores, tablas equivalentes, novedades en pestañas y fotos solo al abrir', async () => {
  const user = userEvent.setup();
  renderWithQueryClient(<PortalPage />);
  const kpis = await screen.findByLabelText('Indicadores del período');
  expect(kpis).toHaveTextContent('90 %');
  expect(kpis).toHaveTextContent('▲ sube 5 pp vs. período anterior');
  expect(kpis).toHaveTextContent('2 en verificación');
  expect(await within(kpis).findByText(/Más frecuente: Intrusión/)).toBeInTheDocument();
  expect(within(kpis).getByText(/Respuesta típica: 45 s/)).toBeInTheDocument();
  expect(
    screen.getByRole('table', { name: 'Evolución diaria (tocá un día para ver sus rondas)' }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole('table', { name: 'Por predio, del más bajo al más alto' }),
  ).toBeInTheDocument();
  expect(await screen.findByText('Portón reparado')).toBeInTheDocument();
  await user.click(screen.getByRole('tab', { name: 'Emergencias (1)' }));
  expect(await screen.findByText('45 s')).toBeInTheDocument();
  await user.click(screen.getByRole('tab', { name: 'Incidentes (1)' }));
  expect(jest.mocked(apiGet).mock.calls.some(([path]) => path.includes('/fotos'))).toBe(false);
  await user.click(await screen.findByRole('button', { name: 'Intrusión' }));
  const sheet = await screen.findByRole('dialog', { name: 'Intrusión' });
  await user.click(within(sheet).getByRole('button', { name: 'Ver fotos (1)' }));
  await user.click(await within(sheet).findByRole('button', { name: 'Ampliar foto 1' }));
  await user.keyboard('{Escape}');
  expect(screen.getByRole('button', { name: 'Ampliar foto 1' })).toHaveFocus();
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
});
it('permite seleccionar predio y fechas y abrir un día por teclado; completa no muestra demora', async () => {
  const user = userEvent.setup();
  renderWithQueryClient(<PortalPage />);
  await screen.findByRole('option', { name: 'Depósito Ruta 9' });
  await user.tab();
  const site = screen.getByRole('combobox', { name: 'Predio' });
  expect(site).toHaveFocus();
  await user.selectOptions(site, 'p1');
  // Se consulta al elegir, sin botón; el último día está incluido en pantalla.
  expect(screen.getByLabelText('Hasta')).toHaveValue('2026-10-31');
  await waitFor(() => {
    expect(apiGet).toHaveBeenCalledWith(expect.stringContaining('predio=p1'), expect.anything());
  });
  const day = screen.getByRole('button', { name: 'Ver ventanas: 2026-10-01' });
  day.focus();
  await user.keyboard('{Enter}');
  const region = await screen.findByRole('dialog', { name: 'Rondas del 01/10/2026' });
  expect(await within(region).findByText('Completa')).toBeInTheDocument();
  expect(region).not.toHaveTextContent(/demora|grave|vigilador/i);
});
it('muestra vacíos y valida el período antes de consultar', async () => {
  jest.mocked(apiGet).mockImplementation((path) => {
    if (path.includes('/predios')) return Promise.resolve([]);
    if (path.includes('/incidentes') || path.includes('/emergencias'))
      return Promise.resolve({
        total: 0,
        page: 1,
        pageSize: 10,
        items: [],
        summary: path.includes('/incidentes')
          ? { withPhotos: 0, topType: null }
          : { medianMs: null, maxMs: null },
      });
    return Promise.resolve({
      ...report,
      bySite: [],
      totals: { ...totals, evaluated: 0, completa: 0, percentage: null },
    });
  });
  const user = userEvent.setup();
  renderWithQueryClient(<PortalPage />);
  expect(await screen.findByText('Sin rondas evaluadas')).toBeInTheDocument();
  expect(await screen.findByText('Sin incidentes compartidos')).toBeInTheDocument();
  await user.click(screen.getByRole('tab', { name: /Emergencias/ }));
  expect(await screen.findByText('Sin emergencias')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2025-10-01' } });
  expect(screen.getByRole('alert')).toHaveTextContent('Hasta 12 meses');
});
it('informa fallas de consulta y permite reintentar', async () => {
  jest.mocked(apiGet).mockRejectedValue(new Error('offline'));
  renderWithQueryClient(<PortalPage />);
  expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo consultar el portal');
  expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument();
});
it('si la página pedida de incidentes ya no tiene datos, vuelve a la última que tenga', async () => {
  const base = jest.mocked(apiGet).getMockImplementation();
  const incident = {
    id: 'i1',
    type: 'intrusion',
    site: { id: 'p1', name: 'Depósito Ruta 9' },
    occurredAt: '2026-10-01T10:00:00Z',
    clientNote: 'Portón reparado',
    photoCount: 0,
  };
  // Se cancelan los incidentes de la página 2: al pedirla ya no hay nada allí.
  jest.mocked(apiGet).mockImplementation((path, schema) => {
    if (path.includes('/incidentes'))
      return Promise.resolve({
        ...(path.includes('page=2')
          ? { total: 1, page: 2, pageSize: 10, items: [] }
          : { total: 11, page: 1, pageSize: 10, items: [incident] }),
        summary: { withPhotos: 0, topType: { type: 'intrusion', count: 11 } },
      });
    return base ? base(path, schema) : Promise.resolve(report);
  });
  const user = userEvent.setup();
  renderWithQueryClient(<PortalPage />);
  const incidentsSection = await screen.findByRole('tabpanel');
  await user.click(await within(incidentsSection).findByRole('button', { name: 'Página 2' }));
  await waitFor(() => {
    expect(within(incidentsSection).getByRole('button', { name: 'Página 1' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });
  expect(await screen.findByText('Portón reparado')).toBeInTheDocument();
  expect(screen.queryByText('Sin incidentes compartidos')).not.toBeInTheDocument();
  expect(jest.mocked(apiGet).mock.calls.some(([path]) => path.includes('?&'))).toBe(false);
});
