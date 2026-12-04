import { act, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { io } from 'socket.io-client';
import { auth } from '@/lib/firebase';
import { useRealtime } from './realtime';

const listeners = new Map<string, (value?: unknown) => void>();
const socket = {
  on: jest.fn((name: string, listener: (value?: unknown) => void) => {
    listeners.set(name, listener);
  }),
  connect: jest.fn(),
  disconnect: jest.fn(),
  // Como en socket.io real: al cortar, ya no quedan escuchadores registrados.
  removeAllListeners: jest.fn(() => {
    listeners.clear();
  }),
};
jest.mock('socket.io-client', () => ({ io: jest.fn(() => socket) }));
jest.mock('@/lib/firebase', () => ({
  auth: { currentUser: { getIdToken: jest.fn().mockResolvedValue('token-real') } },
}));

const mockIo = jest.mocked(io);
const mockAuth = auth as unknown as { currentUser: { getIdToken: jest.Mock } | null };
const signedInUser = mockAuth.currentUser;

/** Opciones con las que se llamó a io(); falla la prueba si la pantalla no se conectó. */
function socketOptions() {
  const options = mockIo.mock.calls[0]?.[1] as
    { auth: (cb: (value: unknown) => void) => void } | undefined;
  if (!options) throw new Error('io() no se llamó');
  return options;
}

function Probe({ enabled = true }: { enabled?: boolean }) {
  const realtime = useRealtime(enabled);
  return (
    <>
      <p aria-live="polite">{realtime.announcement}</p>
      <p>{realtime.connected ? 'Conectado' : 'Sin conexión'}</p>
      {realtime.incident && <span role="status">{realtime.incident.text}</span>}
    </>
  );
}

function renderProbe(client: QueryClient, enabled = true) {
  return render(
    <QueryClientProvider client={client}>
      <Probe enabled={enabled} />
    </QueryClientProvider>,
  );
}

function emit(name: string, payload?: unknown) {
  act(() => {
    listeners.get(name)?.(payload);
  });
}

beforeEach(() => {
  listeners.clear();
  jest.clearAllMocks();
  mockAuth.currentUser = signedInUser;
});

describe('useRealtime, conexión', () => {
  it('no se conecta si la pantalla no lo pide', () => {
    renderProbe(new QueryClient(), false);
    expect(mockIo).not.toHaveBeenCalled();
  });

  it('envía el token de Firebase al conectar, o un token vacío sin sesión', async () => {
    renderProbe(new QueryClient());
    const options = socketOptions();
    const token = await new Promise<unknown>((resolve) => {
      options.auth(resolve);
    });
    expect(token).toEqual({ token: 'token-real' });

    mockAuth.currentUser = null;
    const anonymous = await new Promise<unknown>((resolve) => {
      options.auth(resolve);
    });
    expect(anonymous).toEqual({ token: '' });
  });

  it('al desmontarse corta la conexión y saca los escuchadores', () => {
    const { unmount } = renderProbe(new QueryClient());
    unmount();
    expect(socket.disconnect).toHaveBeenCalledTimes(1);
    expect(socket.removeAllListeners).toHaveBeenCalledTimes(1);
  });

  it('al reconectar después de un corte recarga las pantallas en vivo', () => {
    const client = new QueryClient();
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    renderProbe(client);
    emit('connect');
    expect(invalidate).not.toHaveBeenCalled();
    emit('disconnect');
    emit('connect');
    for (const key of ['supervision', 'revision', 'panico', 'avisos', 'incidents', 'turnos']) {
      expect(invalidate).toHaveBeenCalledWith({ queryKey: [key] });
    }
  });
});

describe('useRealtime, eventos de turnos y alertas', () => {
  it('un turno actualizado invalida sus pantallas y lo anuncia; un payload inválido se ignora', () => {
    const client = new QueryClient();
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    renderProbe(client);
    emit('turno.actualizado', { shiftId: 's1' });
    expect(invalidate).not.toHaveBeenCalled();
    emit('turno.actualizado', { shiftId: 's1', siteId: 'p1' });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['turnos'] });
    expect(screen.getByText('Turno actualizado')).toBeInTheDocument();
  });

  it('un registro nuevo y una alerta de pánico avisan y recargan lo suyo', () => {
    const client = new QueryClient();
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    renderProbe(client);
    emit('registro.nuevo', { shiftId: 's1' });
    expect(invalidate).not.toHaveBeenCalled();
    emit('registro.nuevo', { shiftId: 's1', siteId: 'p1', checkpointId: 'c1', recordId: 'r1' });
    expect(screen.getByText('Registro nuevo en un turno')).toBeInTheDocument();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['revision'] });

    emit('panico.actualizado', { alertId: 'a1' });
    expect(screen.queryByText('Alerta de pánico actualizada')).not.toBeInTheDocument();
    emit('panico.actualizado', { alertId: 'a1', siteId: 'p1' });
    expect(screen.getByText('Alerta de pánico actualizada')).toBeInTheDocument();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['panico'] });
  });
});

describe('useRealtime, avisos', () => {
  const notice = { kind: 'round_missed', siteId: 'p1' };

  it('nombra el predio con la caché de predios', () => {
    const client = new QueryClient();
    client.setQueryData(['sites'], [{ id: 'p1', name: 'Depósito Sur' }]);
    renderProbe(client);
    emit('aviso.nuevo', notice);
    expect(screen.getByText('Aviso nuevo: ronda incumplida en Depósito Sur')).toBeInTheDocument();
  });

  it('si no hay lista de predios, busca el nombre en los turnos, en el detalle y en los avisos', () => {
    const fromRows = new QueryClient();
    fromRows.setQueryData(
      ['supervision', 'turnos'],
      [{ site: { id: 'p1', name: 'Planta Norte' } }],
    );
    const first = renderProbe(fromRows);
    emit('aviso.nuevo', { kind: 'shift_unsynced', siteId: 'p1' });
    expect(first.container).toHaveTextContent('Aviso nuevo: turno sin sincronizar en Planta Norte');
    first.unmount();

    const fromDetail = new QueryClient();
    fromDetail.setQueryData(['supervision', 'detalle', 's9'], {
      site: { id: 'p2', name: 'Taller' },
    });
    const second = renderProbe(fromDetail);
    emit('aviso.nuevo', { kind: 'shift_closed_early', siteId: 'p2' });
    expect(second.container).toHaveTextContent(
      'Aviso nuevo: turno cerrado antes de hora en Taller',
    );
    second.unmount();

    const fromNotices = new QueryClient();
    fromNotices.setQueryData(['avisos', 'lista'], {
      items: [{ siteId: 'p3', site: { name: 'Oficinas' } }],
    });
    renderProbe(fromNotices);
    emit('aviso.nuevo', { kind: 'shift_without_guard', siteId: 'p3' });
    expect(screen.getByText('Aviso nuevo: turno sin vigilador en Oficinas')).toBeInTheDocument();
  });

  it('sin ningún dato del predio dice "un predio", y un tipo que no es de avisos se anuncia como aviso', () => {
    renderProbe(new QueryClient());
    // Un tipo de notificación que no es de avisos: se anuncia genérico.
    emit('aviso.nuevo', { kind: 'shift_assigned', siteId: 'p9' });
    expect(screen.getByText('Aviso nuevo: aviso en un predio')).toBeInTheDocument();
  });

  it('dos avisos iguales seguidos se anuncian igual pero con un cambio mínimo para el lector', () => {
    renderProbe(new QueryClient());
    emit('aviso.nuevo', notice);
    const first = screen.getByText(/Aviso nuevo/).textContent;
    emit('aviso.nuevo', notice);
    expect(screen.getByText(/Aviso nuevo/).textContent).toBe(`${first}\u200B`);
  });

  it('un aviso mal formado se ignora y un aviso actualizado solo recarga', () => {
    const client = new QueryClient();
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    renderProbe(client);
    emit('aviso.nuevo', { siteId: 'p1' });
    expect(screen.queryByText(/Aviso nuevo/)).not.toBeInTheDocument();
    emit('aviso.actualizado', { noticeId: 'n1' });
    expect(invalidate).not.toHaveBeenCalled();
    emit('aviso.actualizado', { noticeId: 'n1', siteId: 'p1' });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['avisos'] });
  });
});

describe('useRealtime, incidentes', () => {
  it('un incidente nuevo muestra el predio por turnos o por detalle, o un texto genérico', () => {
    const client = new QueryClient();
    client.setQueryData(
      ['supervision', 'turnos'],
      [{ site: { id: 'p1', name: 'Depósito Central' } }],
    );
    renderProbe(client);
    emit('incidente.nuevo', { incidentId: 'i1', siteId: 'p1' });
    expect(screen.getByRole('status')).toHaveTextContent('Incidente nuevo en Depósito Central');
  });

  it('busca el predio en el detalle del turno y, si no está, avisa sin nombre', () => {
    const client = new QueryClient();
    client.setQueryData(['supervision', 'detalle', 's1'], {
      site: { id: 'p2', name: 'Taller Oeste' },
    });
    const view = renderProbe(client);
    emit('incidente.nuevo', { incidentId: 'i2', siteId: 'p2' });
    expect(view.container).toHaveTextContent('Incidente nuevo en Taller Oeste');
    emit('incidente.nuevo', { incidentId: 'i3', siteId: 'otro' });
    expect(screen.getByRole('status')).toHaveTextContent('Incidente nuevo en un predio');
  });

  it('un incidente mal formado no muestra nada', () => {
    renderProbe(new QueryClient());
    emit('incidente.nuevo', { siteId: 'p1' });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
