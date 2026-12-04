import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { apiGet } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import { ReportDetail } from './report-detail';

jest.mock('@/lib/api-client', () => ({ apiGet: jest.fn() }));

const baseWindow: {
  id: string;
  shiftId: string;
  roundName: string;
  site: { id: string; name: string };
  guard: { id: string; name: string; deactivated: boolean } | null;
  startsAt: string;
  endsAt: string;
  status: string;
} = {
  id: 'w1',
  shiftId: 's1',
  roundName: 'Perimetral',
  site: { id: 'p1', name: 'Depósito Ruta 9' },
  guard: null,
  startsAt: '2026-10-01T10:00:00Z',
  endsAt: '2026-10-01T12:00:00Z',
  status: 'complete',
};
const roundWindow = (overrides: Partial<typeof baseWindow>) => ({ ...baseWindow, ...overrides });

function detail(items: ReturnType<typeof roundWindow>[], total = items.length) {
  return { total, page: 1, pageSize: 10, items };
}

function renderDetail(
  fixed: 'predio' | 'vigilador' | 'dia' | 'estado' = 'dia',
  onClose = jest.fn(),
) {
  return renderWithQueryClient(
    <MemoryRouter>
      <ReportDetail
        title="Ventanas · Completas"
        query="desde=2026-10-01&hasta=2026-11-01"
        fixed={fixed}
        timezone="UTC"
        onClose={onClose}
      />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  jest.mocked(apiGet).mockReset();
});

it('muestra cada ventana con su vigilador, o avisa si no tiene y si está desactivado', async () => {
  jest
    .mocked(apiGet)
    .mockResolvedValue(
      detail([
        roundWindow({ id: 'w1', guard: { id: 'g1', name: 'Pedro', deactivated: true } }),
        roundWindow({ id: 'w2', guard: null }),
        roundWindow({ id: 'w3', guard: { id: 'g2', name: 'Ana', deactivated: false } }),
      ]),
    );
  renderDetail();
  expect(await screen.findByText('Pedro (desactivado)')).toBeInTheDocument();
  expect(screen.getByText('Sin vigilador')).toBeInTheDocument();
  expect(screen.getByText('Ana')).toBeInTheDocument();
});

it('muestra el estado de cada ventana con su etiqueta', async () => {
  jest
    .mocked(apiGet)
    .mockResolvedValue(
      detail([
        roundWindow({ id: 'w1', status: 'complete_late' }),
        roundWindow({ id: 'w2', status: 'not_done' }),
        roundWindow({ id: 'w3', status: 'pending_sync' }),
      ]),
    );
  renderDetail();
  expect(await screen.findByText('Con demora')).toBeInTheDocument();
  expect(screen.getByText('No realizada')).toBeInTheDocument();
  expect(screen.getByText('Sin sincronizar')).toBeInTheDocument();
});

it('pendiente, en curso y atrasada se muestran en castellano, no con el texto técnico', async () => {
  jest
    .mocked(apiGet)
    .mockResolvedValue(
      detail([
        roundWindow({ id: 'w1', status: 'pending' }),
        roundWindow({ id: 'w2', status: 'in_progress' }),
        roundWindow({ id: 'w3', status: 'late' }),
      ]),
    );
  renderDetail();
  expect(await screen.findByText('Atrasada')).toBeInTheDocument();
  expect(screen.getByText('Pendiente')).toBeInTheDocument();
  expect(screen.getByText('En curso')).toBeInTheDocument();
  expect(screen.queryByText(/^(pending|in_progress|late)$/)).not.toBeInTheDocument();
});

it('dice cuántas ventanas hay, en singular o en plural', async () => {
  jest.mocked(apiGet).mockResolvedValue(detail([roundWindow({ id: 'w1' })], 1));
  const { unmount } = renderDetail();
  expect(
    await screen.findByText('1 ventana del período elegido, la más reciente primero.'),
  ).toBeInTheDocument();
  unmount();
  jest
    .mocked(apiGet)
    .mockResolvedValue(detail([roundWindow({ id: 'w1' }), roundWindow({ id: 'w2' })], 1234));
  renderDetail();
  expect(
    await screen.findByText('1.234 ventanas del período elegido, la más reciente primero.'),
  ).toBeInTheDocument();
});

it('no repite la columna que el título ya dice, pero sí el resto', async () => {
  jest.mocked(apiGet).mockResolvedValue(detail([roundWindow({})]));
  renderDetail('predio');
  expect(await screen.findByRole('columnheader', { name: 'Vigilador' })).toBeInTheDocument();
  expect(screen.queryByRole('columnheader', { name: 'Predio' })).not.toBeInTheDocument();
});

it('con el vigilador fijo, oculta esa columna', async () => {
  jest.mocked(apiGet).mockResolvedValue(detail([roundWindow({})]));
  renderDetail('vigilador');
  expect(await screen.findByRole('columnheader', { name: 'Predio' })).toBeInTheDocument();
  expect(screen.queryByRole('columnheader', { name: 'Vigilador' })).not.toBeInTheDocument();
});

it('sin ventanas en el período lo dice en vez de una tabla vacía', async () => {
  jest.mocked(apiGet).mockResolvedValue(detail([], 0));
  renderDetail();
  expect(await screen.findByText('Sin ventanas')).toBeInTheDocument();
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
});

it('si falla la carga, reintenta y muestra las ventanas', async () => {
  const user = userEvent.setup();
  jest
    .mocked(apiGet)
    .mockRejectedValueOnce(new Error('sin red'))
    .mockResolvedValueOnce(detail([roundWindow({ roundName: 'Perimetral' })]));
  renderDetail();
  expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos cargar el detalle.');
  await user.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect(await screen.findByRole('link', { name: 'Ver foja →' })).toHaveAttribute(
    'href',
    '/supervision/turnos/s1',
  );
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('cambiar la cantidad por página vuelve a la primera hoja', async () => {
  const user = userEvent.setup();
  jest.mocked(apiGet).mockResolvedValue(detail([roundWindow({})], 30));
  renderDetail();
  await screen.findByRole('link', { name: 'Ver foja →' });
  await user.click(screen.getByRole('button', { name: 'Página 2' }));
  expect(apiGet).toHaveBeenLastCalledWith(
    expect.stringMatching(/orden=desc&page=2&pageSize=10$/),
    expect.anything(),
  );
  await user.selectOptions(screen.getByLabelText('Por página'), '20');
  expect(apiGet).toHaveBeenLastCalledWith(
    expect.stringMatching(/desde=2026-10-01&hasta=2026-11-01&orden=desc&page=1&pageSize=20$/),
    expect.anything(),
  );
});

it('se cierra con Escape y avisa al padre', async () => {
  const user = userEvent.setup();
  const onClose = jest.fn();
  jest.mocked(apiGet).mockResolvedValue(detail([roundWindow({})]));
  renderDetail('dia', onClose);
  await screen.findByRole('link', { name: 'Ver foja →' });
  await user.keyboard('{Escape}');
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('mientras carga muestra el aviso de espera', () => {
  jest.mocked(apiGet).mockReturnValue(new Promise(() => undefined));
  renderDetail();
  expect(screen.getByRole('status', { name: 'Cargando ventanas' })).toBeInTheDocument();
  expect(screen.getByText('Ventanas del período elegido.')).toBeInTheDocument();
});
