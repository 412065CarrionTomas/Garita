import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { computeResponseTimes } from '@garita/shared';
import { apiGet } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import { FrequentPoints, SupervisorPending } from './report-pending';

jest.mock('@/lib/api-client', () => ({ apiGet: jest.fn() }));

const period = { desde: '2026-10-01', hasta: '2026-11-01' };
const pending = {
  inReview: { count: 0, oldestAt: null },
  incidents: { count: 0, oldestAt: null },
  unsynced: { count: 1, oldestAt: '2026-10-01T00:00:00Z' },
  unassigned: { count: 2, nextAt: '2026-12-01T00:00:00Z' },
  message: 'El cliente ve las rondas en revisión como en verificación',
};
// Una ronda incumplida vista a los 20 min y otra que nadie vio: 1 sin ver, 20 min de promedio.
const timesWithMissed = {
  ...period,
  ...computeResponseTimes(
    [],
    [
      {
        site: { id: 'p1', name: 'Depósito' },
        startedAt: '2026-10-01T03:00:00Z',
        responses: [{ at: '2026-10-01T03:20:00Z', by: { id: 's1', name: 'Ana' } }],
      },
      { site: { id: 'p1', name: 'Depósito' }, startedAt: '2026-10-02T03:00:00Z', responses: [] },
    ],
    [],
  ),
  previousTotals: computeResponseTimes([], [], []).totals,
};
const points = {
  items: [
    {
      id: 'cp1',
      name: 'Galpón 3',
      site: { id: 'p1', name: 'Depósito' },
      validRecords: 4,
      markedRecords: 2,
      proportion: 0.5,
      guardCount: 1,
      distribution: 'concentrated',
    },
    {
      id: 'cp2',
      name: 'Portón',
      site: { id: 'p1', name: 'Depósito' },
      validRecords: 4,
      markedRecords: 3,
      proportion: 0.75,
      guardCount: 4,
      distribution: 'distributed',
    },
  ],
};

afterEach(() => {
  jest.restoreAllMocks();
});

beforeEach(() => {
  jest.mocked(apiGet).mockReset();
});

function renderPending(enabled = true) {
  return renderWithQueryClient(
    <MemoryRouter>
      <SupervisorPending period={period} timezone="UTC" enabled={enabled} />
    </MemoryRouter>,
  );
}

describe('SupervisorPending', () => {
  it('lista lo pendiente con su antigüedad, y enlaza a cada bandeja', async () => {
    // La antigüedad se mide contra el momento de la consulta (dataUpdatedAt): se fija Date.now.
    jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-05T12:00:00Z'));
    jest
      .mocked(apiGet)
      .mockImplementation((path) =>
        path.startsWith('/reportes/pendientes')
          ? Promise.resolve(pending)
          : Promise.resolve(timesWithMissed),
      );
    renderPending();
    expect(await screen.findByRole('link', { name: '0 rondas en revisión' })).toHaveAttribute(
      'href',
      '/revision',
    );
    expect(screen.getByText('Sin pendientes', { exact: false })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '1 turnos sin sincronizar' })).toHaveAttribute(
      'href',
      '/avisos?tipo=shift_unsynced',
    );
    expect(
      screen.getByText(/^Más antiguo: \d{2}\/10\/2026, \d{2}:\d{2} \(hace 4 d 12 h\)$/),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '2 turnos futuros sin vigilador' })).toHaveAttribute(
      'href',
      '/turnos?vista=lista&estado=problema',
    );
    expect(screen.getByText(/Próximo: .*2026/)).toBeInTheDocument();
    expect(
      screen.getByText(/El cliente ve las rondas en revisión como en verificación/),
    ).toBeInTheDocument();
  });

  it('con rondas incumplidas sin ver, dice cuánto se tarda en verlas', async () => {
    jest
      .mocked(apiGet)
      .mockImplementation((path) =>
        path.startsWith('/reportes/pendientes')
          ? Promise.resolve(pending)
          : Promise.resolve(timesWithMissed),
      );
    renderPending();
    expect(
      await screen.findByRole('link', {
        name: '1 avisos de ronda incumplida sin ver en el período',
      }),
    ).toHaveAttribute('href', '/avisos?tipo=round_missed');
    expect(
      screen.getByText(/Tiempo hasta verlos: promedio 20 min 0 s, máximo 20 min 0 s/),
    ).toBeInTheDocument();
  });

  it('sin el aviso de tiempos (no habilitado) no pide las rondas incumplidas', async () => {
    jest.mocked(apiGet).mockResolvedValue(pending);
    renderPending(false);
    await screen.findByRole('link', { name: '1 turnos sin sincronizar' });
    expect(apiGet).not.toHaveBeenCalledWith(
      expect.stringContaining('/reportes/tiempos-de-respuesta'),
      expect.anything(),
    );
    expect(screen.queryByText(/ronda incumplida sin ver/)).not.toBeInTheDocument();
  });

  it('mientras carga lo dice', () => {
    jest.mocked(apiGet).mockReturnValue(new Promise(() => undefined));
    renderPending();
    expect(screen.getByText('Cargando pendientes…')).toBeInTheDocument();
  });

  it('si falla la carga de pendientes, reintenta', async () => {
    const user = userEvent.setup();
    let fail = true;
    jest.mocked(apiGet).mockImplementation((path) => {
      if (!path.startsWith('/reportes/pendientes')) return Promise.resolve(timesWithMissed);
      if (fail) return Promise.reject(new Error('sin red'));
      return Promise.resolve(pending);
    });
    renderPending();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('No pudimos cargar los pendientes.');
    fail = false;
    await user.click(within(alert).getByRole('button', { name: 'Reintentar' }));
    expect(
      await screen.findByRole('link', { name: '1 turnos sin sincronizar' }),
    ).toBeInTheDocument();
  });

  it('si falla el tiempo de respuesta a rondas incumplidas, lo avisa y reintenta', async () => {
    const user = userEvent.setup();
    let failTimes = true;
    jest.mocked(apiGet).mockImplementation((path) => {
      if (path.startsWith('/reportes/pendientes')) return Promise.resolve(pending);
      if (failTimes) return Promise.reject(new Error('sin red'));
      return Promise.resolve(timesWithMissed);
    });
    renderPending();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('No pudimos cargar el tiempo de respuesta');
    failTimes = false;
    await user.click(within(alert).getByRole('button', { name: 'Reintentar' }));
    expect(
      await screen.findByRole('link', {
        name: '1 avisos de ronda incumplida sin ver en el período',
      }),
    ).toBeInTheDocument();
  });
});

describe('FrequentPoints', () => {
  it('distingue el punto concentrado en un vigilador del que repiten varios', async () => {
    jest.mocked(apiGet).mockResolvedValue(points);
    renderWithQueryClient(<FrequentPoints period={period} enabled />);
    expect(await screen.findByText('Galpón 3')).toBeInTheDocument();
    expect(screen.getByText('50 %')).toBeInTheDocument();
    expect(screen.getByText('Concentradas en un vigilador')).toBeInTheDocument();
    expect(screen.getByText('75 %')).toBeInTheDocument();
    expect(
      screen.getByText('Repartidas entre 4 vigiladores: revisar el punto'),
    ).toBeInTheDocument();
  });

  it('sin puntos con marcas lo dice', async () => {
    jest.mocked(apiGet).mockResolvedValue({ items: [] });
    renderWithQueryClient(<FrequentPoints period={period} enabled />);
    expect(await screen.findByText('No hay puntos con marcas frecuentes.')).toBeInTheDocument();
  });

  it('si falla la carga, reintenta', async () => {
    const user = userEvent.setup();
    jest.mocked(apiGet).mockRejectedValueOnce(new Error('sin red')).mockResolvedValueOnce(points);
    renderWithQueryClient(<FrequentPoints period={period} enabled />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('No pudimos cargar los puntos.');
    await user.click(within(alert).getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Galpón 3')).toBeInTheDocument();
  });

  it('no pide los puntos mientras no está habilitado', () => {
    renderWithQueryClient(<FrequentPoints period={period} enabled={false} />);
    expect(apiGet).not.toHaveBeenCalled();
  });
});
