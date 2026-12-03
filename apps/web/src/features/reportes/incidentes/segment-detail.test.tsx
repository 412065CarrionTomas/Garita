import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { apiGet } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import { SegmentDetail, type Segment } from './segment-detail';

jest.mock('@/lib/api-client', () => ({ apiGet: jest.fn() }));

const baseQuery = { desde: '2026-10-01', hasta: '2026-11-01' };
const incidentItem = {
  id: 'i1',
  site: { id: 'p1', name: 'Depósito' },
  type: 'intrusion',
  classificationStatus: 'internal',
  severity: 'high',
  followUpStatus: 'open',
  occurredAt: '2026-10-01T02:00:00.000Z',
};
const panicItem = (id: string, outcome: 'false_alarm' | null, channel: 'sms' | 'internet') => ({
  id,
  site: { id: 'p1', name: 'Depósito' },
  triggeredAt: '2026-10-01T02:00:00.000Z',
  channel,
  outcome,
});

const incidentSegment: Segment = {
  kind: 'incidentes',
  title: 'Jue 02–04 h',
  filters: { dia: '3', franja: '2' },
};
const panicSegment: Segment = {
  kind: 'panico',
  title: 'Por SMS',
  filters: { canal: 'sms' },
};

beforeEach(() => {
  jest.mocked(apiGet).mockReset();
});

function renderSegment(segment: Segment, onClose = jest.fn()) {
  return renderWithQueryClient(
    <MemoryRouter>
      <SegmentDetail segment={segment} baseQuery={baseQuery} timezone="UTC" onClose={onClose} />
    </MemoryRouter>,
  );
}

it('incidentes: pide el detalle con el período y el segmento, y enlaza cada uno', async () => {
  jest.mocked(apiGet).mockResolvedValue({ total: 1, page: 1, pageSize: 10, items: [incidentItem] });
  renderSegment(incidentSegment);
  expect(await screen.findByRole('link', { name: /Intrusión/ })).toHaveAttribute(
    'href',
    '/incidentes/i1',
  );
  expect(screen.getByText('Depósito')).toBeInTheDocument();
  expect(screen.getByText(/Incidentes del período elegido/)).toBeInTheDocument();
  expect(apiGet).toHaveBeenCalledWith(
    '/reportes/incidentes/detalle?desde=2026-10-01&hasta=2026-11-01&dia=3&franja=2&page=1&pageSize=10',
    expect.anything(),
  );
});

it('panico: muestra canal y resultado, y deja sin resolver lo que no tiene resultado', async () => {
  jest.mocked(apiGet).mockResolvedValue({
    total: 2,
    page: 1,
    pageSize: 10,
    items: [panicItem('a1', 'false_alarm', 'sms'), panicItem('a2', null, 'internet')],
  });
  renderSegment(panicSegment);
  const table = await screen.findByRole('table', { name: 'Alertas del segmento' });
  const [first, second] = within(table).getAllByRole('row').slice(1);
  if (!first || !second) throw new Error('Faltan filas de alertas');
  expect(within(first).getByText('SMS')).toBeInTheDocument();
  expect(within(first).getByText('Falsa alarma')).toBeInTheDocument();
  expect(within(second).getByText('App')).toBeInTheDocument();
  expect(within(second).getByText('Sin resolver')).toBeInTheDocument();
  expect(within(first).getByRole('link', { name: 'Depósito' })).toHaveAttribute(
    'href',
    '/alertas-panico/a1',
  );
  expect(screen.getByText(/Alertas de pánico del período/)).toBeInTheDocument();
  expect(apiGet).toHaveBeenCalledWith(
    expect.stringContaining('/reportes/panico/detalle?desde=2026-10-01&hasta=2026-11-01&canal=sms'),
    expect.anything(),
  );
});

it('sin registros en el segmento lo dice con una tabla vacía de incidentes', async () => {
  jest.mocked(apiGet).mockResolvedValue({ total: 0, page: 1, pageSize: 10, items: [] });
  renderSegment(incidentSegment);
  expect(await screen.findByRole('table', { name: 'Incidentes del segmento' })).toBeInTheDocument();
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
});

it('mientras carga el detalle lo dice', () => {
  jest.mocked(apiGet).mockReturnValue(new Promise(() => undefined));
  renderSegment(panicSegment);
  expect(screen.getByText('Cargando detalle…')).toBeInTheDocument();
});

it('si falla el detalle de incidentes, reintenta', async () => {
  const user = userEvent.setup();
  jest
    .mocked(apiGet)
    .mockRejectedValueOnce(new Error('sin red'))
    .mockResolvedValueOnce({ total: 1, page: 1, pageSize: 10, items: [incidentItem] });
  renderSegment(incidentSegment);
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('No pudimos cargar el detalle.');
  await user.click(within(alert).getByRole('button', { name: 'Reintentar' }));
  expect(await screen.findByRole('link', { name: /Intrusión/ })).toBeInTheDocument();
});

it('si falla el detalle de pánico, reintenta', async () => {
  const user = userEvent.setup();
  jest
    .mocked(apiGet)
    .mockRejectedValueOnce(new Error('sin red'))
    .mockResolvedValueOnce({
      total: 1,
      page: 1,
      pageSize: 10,
      items: [panicItem('a1', 'false_alarm', 'sms')],
    });
  renderSegment(panicSegment);
  const alert = await screen.findByRole('alert');
  await user.click(within(alert).getByRole('button', { name: 'Reintentar' }));
  expect(await screen.findByRole('table', { name: 'Alertas del segmento' })).toBeInTheDocument();
  expect(screen.getByText('Falsa alarma')).toBeInTheDocument();
});

it('cambiar la cantidad por página vuelve a la primera hoja del segmento', async () => {
  const user = userEvent.setup();
  jest
    .mocked(apiGet)
    .mockResolvedValue({ total: 30, page: 1, pageSize: 10, items: [incidentItem] });
  renderSegment(incidentSegment);
  await screen.findByRole('link', { name: /Intrusión/ });
  await user.selectOptions(screen.getByLabelText('Por página'), '50');
  expect(apiGet).toHaveBeenLastCalledWith(
    expect.stringMatching(/dia=3&franja=2&page=1&pageSize=50$/),
    expect.anything(),
  );
});

it('panico: cambiar la cantidad por página vuelve a la primera hoja', async () => {
  const user = userEvent.setup();
  jest.mocked(apiGet).mockResolvedValue({
    total: 30,
    page: 1,
    pageSize: 10,
    items: [panicItem('a1', null, 'internet')],
  });
  renderSegment(panicSegment);
  await screen.findByRole('table', { name: 'Alertas del segmento' });
  await user.selectOptions(screen.getByLabelText('Por página'), '20');
  expect(apiGet).toHaveBeenLastCalledWith(
    expect.stringMatching(/canal=sms&page=1&pageSize=20$/),
    expect.anything(),
  );
});

it('se cierra con Escape y avisa al padre', async () => {
  const user = userEvent.setup();
  const onClose = jest.fn();
  jest.mocked(apiGet).mockResolvedValue({ total: 1, page: 1, pageSize: 10, items: [incidentItem] });
  renderSegment(incidentSegment, onClose);
  await screen.findByRole('link', { name: /Intrusión/ });
  await user.keyboard('{Escape}');
  expect(onClose).toHaveBeenCalledTimes(1);
});
