import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { colors } from '@garita/tokens';
import { ThemeProvider, ThemeSwitch } from '@/ui';
import type * as ColaModule from '@/lib/cola';
import type { PendingFieldEvent, ShiftOfflineData } from '@garita/shared';
import { createDefaultFieldRepository } from '@/lib/db/database';
import { apiGet } from '@/lib/api-client';
import { AppState } from 'react-native';
import { NfcReader } from '@/features/escaneo/nfc-reader';
import { getSyncSnapshot, notifySyncState } from '@/lib/cola';
import { ShiftScreen } from './shift-screen';
import { beginShift, finishShift } from './actions';

jest.mock('@/lib/db/database', () => ({ createDefaultFieldRepository: jest.fn() }));
jest.mock('@/lib/api-client', () => ({ apiGet: jest.fn() }));
jest.mock('./actions', () => ({ beginShift: jest.fn(), finishShift: jest.fn() }));
jest.mock('@/features/escaneo/nfc-reader', () => ({ NfcReader: jest.fn(() => null) }));
jest.mock('@/lib/cola', () => {
  const actual = jest.requireActual<typeof ColaModule>('@/lib/cola');
  return { ...actual, getSyncSnapshot: jest.fn(actual.getSyncSnapshot) };
});
const mockPush = jest.fn();
const mockReplace = jest.fn();
const actualSyncSnapshot = jest.requireActual<typeof ColaModule>('@/lib/cola').getSyncSnapshot;
jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: mockReplace, push: mockPush }),
  useFocusEffect: (callback: () => void) => {
    const React = jest.requireActual('react') as {
      useEffect: (effect: () => void, dependencies: readonly unknown[]) => void;
    };
    React.useEffect(callback, [callback]);
  },
}));

const nowUtc = new Date().toISOString();
const windowStartUtc = new Date(Date.now() - 60 * 60_000).toISOString();
const windowEndUtc = new Date(Date.now() + 2 * 60 * 60_000).toISOString();
const data: ShiftOfflineData = {
  shift: {
    id: 'shift-1',
    siteId: 'site-1',
    siteName: 'Predio A',
    startsAt: nowUtc,
    endsAt: windowEndUtc,
    timezone: 'UTC',
    assignmentId: 'assignment-1',
  },
  rounds: [
    {
      roundId: 'round-1',
      roundVersionId: 'version-1',
      name: 'Perimetral',
      frequencyMinutes: 60,
      windowStartLocal: '00:00',
      windowEndLocal: '01:00',
      graceMinutes: 5,
      checkpointIds: ['point-2', 'point-1'],
    },
  ],
  windows: [
    {
      roundId: 'round-1',
      index: 0,
      startUtc: windowStartUtc,
      endUtc: windowEndUtc,
      label: 'Ventana nocturna',
    },
  ],
  checkpoints: [
    { id: 'point-1', name: 'Portón', qrVersion: 1, nfcUid: null, isIndoor: false },
    { id: 'point-2', name: 'Acceso', qrVersion: 1, nfcUid: null, isIndoor: false },
  ],
  serverTime: { serverNowUtc: nowUtc },
};
const repository = {
  getShiftData: jest.fn(async () => data),
  listPendingEvents: jest.fn(async (): Promise<PendingFieldEvent[]> => []),
};

describe('<ShiftScreen />', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(getSyncSnapshot).mockImplementation(actualSyncSnapshot);
    repository.getShiftData.mockResolvedValue(data);
    repository.listPendingEvents.mockResolvedValue([]);
    jest.mocked(createDefaultFieldRepository).mockResolvedValue(repository as never);
  });

  it('HU-34: enables an early start and displays the permitted server time', async () => {
    repository.getShiftData.mockResolvedValue(null as never);
    jest.mocked(apiGet).mockResolvedValue([
      {
        id: 'shift-1',
        startsAt: new Date(Date.now() + 4 * 60 * 60_000).toISOString(),
        endsAt: new Date(Date.now() + 6 * 60 * 60_000).toISOString(),
        site: { name: 'Campo' },
        assignments: [{ startsAt: new Date(Date.now() + 4 * 60 * 60_000).toISOString() }],
      },
    ]);
    jest
      .mocked(beginShift)
      .mockResolvedValue({ status: 'error', message: 'Podés iniciarlo desde las 09:40' });
    await act(async () => {
      await render(<ShiftScreen shiftId="shift-1" />);
    });
    const button = await screen.findByRole('button', { name: 'Iniciar turno' });
    expect(button).toBeEnabled();
    await act(async () => {
      await fireEvent.press(button);
    });
    expect(await screen.findByText('Podés iniciarlo desde las 09:40')).toBeOnTheScreen();
    expect(beginShift).toHaveBeenCalledTimes(1);
  });

  it('reopens from local data without API and shows pending checkpoints in round order', async () => {
    await act(async () => {
      await render(<ShiftScreen shiftId="shift-1" />);
      await Promise.resolve();
    });
    expect(await screen.findByText('Predio A')).toBeOnTheScreen();
    expect(screen.getByText('0 de 2 puntos')).toBeOnTheScreen();
    expect(screen.getByText('Ventana activa')).toBeOnTheScreen();
    expect(screen.getByText('Termina en 2 h')).toBeOnTheScreen();
    expect(
      screen.getAllByLabelText(/^Punto [0-9]/).map((item) => item.props.accessibilityLabel),
    ).toEqual(['Punto 1, Acceso, Ahora', 'Punto 2, Portón, Pendiente']);
    expect(apiGet).not.toHaveBeenCalled();
    expect(screen.getAllByText('En curso').length).toBeGreaterThan(0);
    expect(screen.queryByText('0 de 1 ventanas completas')).toBeNull();
    expect(screen.queryByText(/pendientes? de envío/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Escanear Acceso' })).toHaveStyle({
      backgroundColor: colors.light.primary,
    });
    expect(screen.queryByRole('button', { name: 'Iniciar turno' })).toBeNull();
  });

  it('shows closed-pending state reconstructed from local pending events', async () => {
    repository.listPendingEvents.mockResolvedValue([
      {
        id: '0199c2c6-958d-7a4a-9f4f-f2ca1b852040',
        type: 'shift_close',
        payload: { shiftId: 'shift-1' },
        occurredAtDevice: '2030-01-02T00:30:00.000Z',
        createdAt: '2030-01-02T00:30:00.000Z',
      },
    ]);
    await act(async () => {
      await render(<ShiftScreen shiftId="shift-1" />);
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(screen.getByText('Turno cerrado, pendiente de envío.')).toBeOnTheScreen(),
    );
    expect(screen.queryByRole('button', { name: 'Cerrar turno' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Escanear Acceso' })).toBeNull();
    expect(screen.queryByText('En curso')).toBeNull();
  });

  it('navigates to escaneo when clicking Escanear código QR', async () => {
    await act(async () => {
      await render(<ShiftScreen shiftId="shift-1" />);
      await Promise.resolve();
    });
    const scanButton = screen.getByRole('button', { name: 'Escanear Acceso' });
    expect(scanButton).toBeOnTheScreen();
    await act(async () => {
      scanButton.props.onClick?.() ?? scanButton.props.onPress?.();
    });
    expect(mockPush).toHaveBeenCalledWith('/escaneo');
  });

  it('filters out locally recorded checkpoints from pending list', async () => {
    const customRepo = {
      ...repository,
      listCheckpointRecords: jest.fn(async () => [
        {
          recordId: 'rec-1',
          shiftId: 'shift-1',
          checkpointId: 'point-2', // Acceso
          checkpointName: 'Acceso',
          occurredAtUtc: nowUtc,
          countedFor: [{ roundId: 'round-1', windowIndex: 0, late: false }],
          outOfWindow: false,
          serverResult: 'recorded',
          serverReason: null,
          createdAt: nowUtc,
        },
      ]),
    };
    jest.mocked(createDefaultFieldRepository).mockResolvedValue(customRepo as never);
    await act(async () => {
      await render(<ShiftScreen shiftId="shift-1" />);
      await Promise.resolve();
    });
    // Acceso is recorded, only Portón remains pending!
    expect(screen.getByLabelText(/^Punto 1, Acceso, [0-9]{2}:[0-9]{2}$/)).toBeOnTheScreen();
    expect(screen.getByLabelText('Punto 2, Portón, Ahora')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Escanear Portón' })).toBeOnTheScreen();
  });

  it('displays alert for server-rejected records', async () => {
    const customRepo = {
      ...repository,
      listCheckpointRecords: jest.fn(async () => [
        {
          recordId: 'rec-rejected',
          shiftId: 'shift-1',
          checkpointId: 'point-1',
          checkpointName: 'Portón',
          occurredAtUtc: nowUtc,
          countedFor: [{ roundId: 'round-1', windowIndex: 0, late: false }],
          outOfWindow: false,
          serverResult: 'rejected' as const,
          serverReason: 'outdated_version',
          createdAt: nowUtc,
        },
      ]),
    };
    jest.mocked(createDefaultFieldRepository).mockResolvedValue(customRepo as never);
    await act(async () => {
      await render(<ShiftScreen shiftId="shift-1" />);
      await Promise.resolve();
    });
    expect(screen.getByText('Registros observados por el servidor')).toBeOnTheScreen();
    expect(screen.getByText('• Portón: Código QR desactualizado')).toBeOnTheScreen();
  });

  it('displays pending count in singular and plural, and last sync timestamp (ID-162, BDD 1, 2)', async () => {
    // 1 pending: singular
    const singleRepo = {
      ...repository,
      countPendingEvents: jest.fn(async () => 1),
      getSyncMeta: jest.fn(async (key: string) => {
        if (key === 'last_sync_at') return '2026-10-14T14:30:00.000Z';
        return null;
      }),
    };
    jest.mocked(createDefaultFieldRepository).mockResolvedValue(singleRepo as never);
    await act(async () => {
      await render(<ShiftScreen shiftId="shift-1" />);
      await Promise.resolve();
    });

    expect(screen.getByText('1 registro pendiente de envío')).toBeOnTheScreen();
    expect(screen.getByText(/Último envío:/)).toBeOnTheScreen();

    // 5 pending: plural (BDD 1)
    const multiRepo = {
      ...repository,
      countPendingEvents: jest.fn(async () => 5),
      getSyncMeta: jest.fn(async () => null),
    };
    jest.mocked(createDefaultFieldRepository).mockResolvedValue(multiRepo as never);
    await act(async () => {
      await render(<ShiftScreen shiftId="shift-1" />);
      await Promise.resolve();
    });

    expect(screen.getByText('5 registros pendientes de envío')).toBeOnTheScreen();
    expect(screen.getByText('Todavía no se envió nada')).toBeOnTheScreen();
  });

  it('offers only the start action for a scheduled shift', async () => {
    repository.getShiftData.mockResolvedValue(null as never);
    jest.mocked(apiGet).mockResolvedValue([
      {
        id: 'shift-1',
        startsAt: nowUtc,
        endsAt: windowEndUtc,
        site: { name: 'Predio A' },
        assignments: [{ startsAt: nowUtc }],
      },
    ]);
    await render(<ShiftScreen shiftId="shift-1" />);
    expect(await screen.findByRole('button', { name: 'Iniciar turno' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Escanear Acceso' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Iniciar turno' })).toHaveStyle({
      backgroundColor: colors.light.primary,
    });
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  it('announces an unavailable shift', async () => {
    repository.getShiftData.mockResolvedValue(null as never);
    jest.mocked(apiGet).mockResolvedValue([]);
    await render(<ShiftScreen shiftId="shift-1" />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'El turno no está disponible o ya no está asignado.',
    );
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('uses the selected theme for the site, pending names and muted copy', async () => {
    await render(
      <ThemeProvider>
        <ThemeSwitch />
        <ShiftScreen shiftId="shift-1" />
      </ThemeProvider>,
    );
    expect(await screen.findByText('Predio A')).toBeOnTheScreen();
    for (const [label, palette] of [
      ['Claro', colors.light],
      ['Oscuro', colors.dark],
    ] as const) {
      await fireEvent.press(screen.getByLabelText(label));
      expect(screen.getByText('Predio A')).toHaveStyle({ color: palette.foreground });
      expect(screen.getByText('Acceso')).toHaveStyle({ color: palette.foreground });
      expect(screen.getByText('Todavía no se envió nada')).toHaveStyle({
        color: palette.mutedForeground,
      });
      expect(screen.getAllByText('En curso')[0]).toHaveStyle({ color: palette.primaryForeground });
    }
  });
  it('recovers an in-progress shift whose local data is missing', async () => {
    repository.getShiftData.mockResolvedValue(null as never);
    jest.mocked(apiGet).mockResolvedValue([
      {
        id: 'shift-1',
        status: 'in_progress',
        startsAt: nowUtc,
        endsAt: windowEndUtc,
        site: { name: 'Predio A' },
        assignments: [{ startsAt: nowUtc }],
      },
    ]);
    await render(<ShiftScreen shiftId="shift-1" />);
    expect(await screen.findByText(/faltan sus datos en este celular/)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Iniciar turno' })).toBeNull();
    jest.mocked(beginShift).mockResolvedValue({ status: 'started', data, late: false });
    await act(async () => {
      await fireEvent.press(screen.getByRole('button', { name: 'Recuperar turno' }));
    });
    expect(await screen.findByRole('button', { name: 'Cerrar turno' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Recuperar turno' })).toBeNull();
  });
  it('sends the guard to the supervisor when the shift to recover already ended', async () => {
    repository.getShiftData.mockResolvedValue(null as never);
    jest.mocked(apiGet).mockResolvedValue([
      {
        id: 'shift-1',
        status: 'in_progress',
        startsAt: windowStartUtc,
        endsAt: new Date(Date.now() - 60_000).toISOString(),
        site: { name: 'Predio A' },
        assignments: [{ startsAt: windowStartUtc }],
      },
    ]);
    await render(<ShiftScreen shiftId="shift-1" />);
    expect(await screen.findByText(/Contactá a tu supervisor/)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Recuperar turno' })).toBeNull();
  });
  it('keeps an incomplete grace window overdue, without counting it complete', async () => {
    const graceData = {
      ...data,
      windows: [{ ...data.windows[0]!, endUtc: new Date(Date.now() - 60_000).toISOString() }],
    };
    repository.getShiftData.mockResolvedValue(graceData);
    await render(<ShiftScreen shiftId="shift-1" />);
    expect(await screen.findByText('Atrasada')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Escanear Acceso' })).toBeOnTheScreen();
    await act(async () => {
      await fireEvent.press(screen.getByRole('button', { name: 'Cerrar turno' }));
    });
    expect(screen.getByText('0 de 1 ventanas completas')).toBeOnTheScreen();
    expect(screen.queryByText('No realizada')).toBeNull();
  });
  it('tells when the next window starts if none is active', async () => {
    repository.getShiftData.mockResolvedValue({
      ...data,
      windows: [{ ...data.windows[0]!, startUtc: new Date(Date.now() + 5 * 60_000).toISOString() }],
    });
    await render(<ShiftScreen shiftId="shift-1" />);
    expect(await screen.findByText('Próxima ventana')).toBeOnTheScreen();
    expect(screen.getByText(/^Empieza en [56] min\./)).toBeOnTheScreen();
    expect(screen.getByLabelText('Punto 1, Acceso, Pendiente')).toBeOnTheScreen();
  });
  it('closes the shift from a sheet that asks for the reason and shows the error', async () => {
    jest.mocked(finishShift).mockResolvedValueOnce({ status: 'error', message: 'Sin espacio' });
    await render(<ShiftScreen shiftId="shift-1" />);
    await act(async () => {
      await fireEvent.press(await screen.findByRole('button', { name: 'Cerrar turno' }));
    });
    expect(screen.getByRole('button', { name: 'Confirmar cierre' })).toBeDisabled();
    await act(async () => {
      await fireEvent.changeText(
        screen.getByLabelText('Motivo del cierre anticipado'),
        'Relevo solicitado',
      );
    });
    await act(async () => {
      await fireEvent.press(screen.getByRole('button', { name: 'Confirmar cierre' }));
    });
    expect(finishShift).toHaveBeenCalledWith(data, 'Relevo solicitado');
    expect(await screen.findByText('Sin espacio')).toBeOnTheScreen();
    jest.mocked(finishShift).mockResolvedValueOnce({ status: 'closed_pending' });
    await act(async () => {
      await fireEvent.press(screen.getByRole('button', { name: 'Confirmar cierre' }));
    });
    expect(screen.queryByRole('button', { name: 'Confirmar cierre' })).toBeNull();
    expect(screen.getByText('Turno cerrado, pendiente de envío.')).toBeOnTheScreen();
  });
  it('si el servidor rechaza el cierre vuelve al inicio sin decir "pendiente de envío"', async () => {
    jest.mocked(finishShift).mockResolvedValueOnce({ status: 'closed_rejected' });
    await render(<ShiftScreen shiftId="shift-1" />);
    await act(async () => {
      await fireEvent.press(await screen.findByRole('button', { name: 'Cerrar turno' }));
    });
    await act(async () => {
      await fireEvent.changeText(
        screen.getByLabelText('Motivo del cierre anticipado'),
        'Relevo solicitado',
      );
    });
    await act(async () => {
      await fireEvent.press(screen.getByRole('button', { name: 'Confirmar cierre' }));
    });
    expect(mockReplace).toHaveBeenCalledWith('/(guard)');
    expect(screen.queryByText(/pendiente de envío/)).toBeNull();
  });
  it('shows round complete when all rounds with a current window are complete', async () => {
    repository.getShiftData.mockResolvedValue({
      ...data,
      rounds: [...data.rounds, { ...data.rounds[0]!, roundId: 'inactive-round' }],
    });
    jest.mocked(createDefaultFieldRepository).mockResolvedValue({
      ...repository,
      listCheckpointRecords: () =>
        Promise.resolve(
          data.checkpoints.map((point, index) => ({
            recordId: `id-${index}`,
            shiftId: 'shift-1',
            checkpointId: point.id,
            checkpointName: point.name,
            countedFor: [{ roundId: 'round-1', windowIndex: 0, late: false }],
            occurredAtUtc: nowUtc,
            outOfWindow: false,
            createdAt: nowUtc,
          })),
        ),
    } as never);
    await render(<ShiftScreen shiftId="shift-1" />);
    expect(
      await screen.findByText('Ronda completa. Se enviará a supervisión apenas recuperes señal.'),
    ).toBeOnTheScreen();
  });

  it('muestra el error si no se pueden leer los datos guardados del turno', async () => {
    jest.mocked(createDefaultFieldRepository).mockRejectedValueOnce(new Error('base bloqueada'));
    await render(<ShiftScreen shiftId="shift-1" />);
    expect(
      await screen.findByText('No pudimos leer los datos guardados del turno.'),
    ).toBeOnTheScreen();
  });

  it('avisa si no se puede cargar el turno desde el servidor', async () => {
    repository.getShiftData.mockResolvedValue(null as never);
    jest.mocked(apiGet).mockRejectedValueOnce(new Error('sin red'));
    await render(<ShiftScreen shiftId="shift-1" />);
    expect(
      await screen.findByText('No pudimos cargar este turno. Revisá tu conexión.'),
    ).toBeOnTheScreen();
  });

  it('usa el inicio programado del turno cuando no tiene asignación', async () => {
    repository.getShiftData.mockResolvedValue(null as never);
    const scheduledStart = new Date(Date.now() + 4 * 60 * 60_000).toISOString();
    jest.mocked(apiGet).mockResolvedValueOnce([
      {
        id: 'shift-1',
        startsAt: scheduledStart,
        endsAt: new Date(Date.now() + 6 * 60 * 60_000).toISOString(),
        site: { name: 'Campo' },
        assignments: [],
      },
    ]);
    jest.mocked(beginShift).mockResolvedValue({ status: 'error', message: 'Todavía no es hora' });
    await render(<ShiftScreen shiftId="shift-1" />);
    await act(async () => {
      fireEvent.press(await screen.findByRole('button', { name: 'Iniciar turno' }));
    });
    expect(beginShift).toHaveBeenCalledWith('shift-1', scheduledStart, expect.any(String));
  });

  it('vuelve a leer el turno al volver la app a primer plano', async () => {
    const addListener = jest.mocked(AppState.addEventListener);
    const original = addListener.getMockImplementation();
    addListener.mockReturnValue({ remove: jest.fn() } as never);
    try {
      await render(<ShiftScreen shiftId="shift-1" />);
      const reads = repository.getShiftData.mock.calls.length;
      const listener = addListener.mock.calls.at(-1)?.[1];
      if (typeof listener !== 'function') throw new Error('Se esperaba el listener de AppState');
      await act(async () => {
        listener('background');
      });
      expect(repository.getShiftData).toHaveBeenCalledTimes(reads);
      await act(async () => {
        listener('active');
      });
      expect(repository.getShiftData.mock.calls.length).toBeGreaterThan(reads);
    } finally {
      addListener.mockImplementation(original);
    }
  });

  it('vuelve a leer el turno cuando cambia el estado de sincronización', async () => {
    await render(<ShiftScreen shiftId="shift-1" />);
    await screen.findByText('Predio A');
    const reads = repository.getShiftData.mock.calls.length;
    await act(async () => {
      notifySyncState();
    });
    expect(repository.getShiftData.mock.calls.length).toBeGreaterThan(reads);
  });

  it('muestra el aviso de sin conexión y de envío en curso desde el estado de sincronización', async () => {
    jest.mocked(getSyncSnapshot).mockResolvedValue({
      isSyncing: true,
      isOffline: true,
      serverUnreachable: false,
      pendingCount: 0,
      lastSyncAt: null,
      notice: null,
    });
    await render(<ShiftScreen shiftId="shift-1" />);
    expect(await screen.findByText('Sin conexión')).toBeOnTheScreen();
    expect(screen.getByText('Enviando…')).toBeOnTheScreen();
  });

  it('informa el inicio tardío con los minutos de demora', async () => {
    repository.getShiftData.mockResolvedValue({
      ...data,
      serverTime: { serverNowUtc: new Date(Date.parse(nowUtc) + 10 * 60_000).toISOString() },
    });
    await render(<ShiftScreen shiftId="shift-1" />);
    expect(await screen.findByText(/Inicio tardío: \d+ minutos\./)).toBeOnTheScreen();
  });

  it('abre el recorrido con los puntos hechos y el siguiente', async () => {
    jest.mocked(createDefaultFieldRepository).mockResolvedValue({
      ...repository,
      listCheckpointRecords: async () => [
        {
          recordId: 'id-done',
          shiftId: 'shift-1',
          checkpointId: 'point-2',
          checkpointName: 'Acceso',
          countedFor: [{ roundId: 'round-1', windowIndex: 0, late: false }],
          occurredAtUtc: nowUtc,
          outOfWindow: false,
          serverResult: null,
          serverReason: null,
          createdAt: nowUtc,
        },
      ],
    } as never);
    await render(<ShiftScreen shiftId="shift-1" />);
    fireEvent.press(await screen.findByRole('button', { name: 'Ver recorrido en el mapa' }));
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/recorridos',
      params: { enCurso: '1', ids: 'version-1', hechos: 'point-2', siguiente: 'point-1' },
    });
  });

  it('muestra el punto de la ronda con su nombre o con su id si no está en el turno', async () => {
    repository.getShiftData.mockResolvedValue({
      ...data,
      rounds: [{ ...data.rounds[0]!, checkpointIds: ['point-x', 'point-1'] }],
    });
    await render(<ShiftScreen shiftId="shift-1" />);
    expect(await screen.findByRole('button', { name: 'Escanear point-x' })).toBeOnTheScreen();
  });

  it('marca los puntos tardíos y la ventana vencida o no realizada en el cierre', async () => {
    const hour = 60 * 60_000;
    const now = Date.now();
    const at = (offsetMs: number) => new Date(now + offsetMs).toISOString();
    const window = (index: number, startOffset: number, endOffset: number) => ({
      roundId: 'round-1',
      index,
      startUtc: at(startOffset),
      endUtc: at(endOffset),
      label: `Ventana ${index + 1}`,
    });
    const record = (checkpointId: string, windowIndex: number, late: boolean) => ({
      recordId: `${checkpointId}-${windowIndex}`,
      shiftId: 'shift-1',
      checkpointId,
      checkpointName: checkpointId,
      countedFor: [{ roundId: 'round-1', windowIndex, late }],
      occurredAtUtc: at(-1000),
      outOfWindow: false,
      serverResult: null,
      serverReason: null,
      createdAt: nowUtc,
    });
    repository.getShiftData.mockResolvedValue({
      ...data,
      windows: [
        window(0, -3 * hour, -2 * hour),
        window(1, -2 * hour, -hour),
        window(2, -hour - 60_000, -60_000),
        window(3, -150 * 60_000, -90 * 60_000),
        window(4, hour, 2 * hour),
        window(5, -60_000, hour),
      ],
    });
    jest.mocked(createDefaultFieldRepository).mockResolvedValue({
      ...repository,
      listCheckpointRecords: async () => [
        record('point-1', 1, true),
        record('point-2', 1, true),
        record('point-1', 2, false),
        record('point-1', 3, false),
        record('point-2', 3, false),
        record('point-2', 5, true),
      ],
    } as never);
    await render(<ShiftScreen shiftId="shift-1" />);
    await act(async () => {
      fireEvent.press(await screen.findByRole('button', { name: 'Cerrar turno' }));
    });
    expect(screen.getByLabelText(/, Ventana 1, No realizada$/)).toBeOnTheScreen();
    expect(screen.getByLabelText(/, Ventana 2, Tarde$/)).toBeOnTheScreen();
    expect(screen.getByLabelText(/, Ventana 3, Atrasada$/)).toBeOnTheScreen();
    expect(screen.getByLabelText(/, Ventana 4, A tiempo$/)).toBeOnTheScreen();
    expect(screen.getByLabelText(/, Ventana 5, Pendiente$/)).toBeOnTheScreen();
    expect(screen.getByLabelText(/, Ventana 6, En curso$/)).toBeOnTheScreen();
  });

  it('muestra cada motivo de rechazo del servidor con su texto', async () => {
    const reasons = [
      'outdated_version',
      'other_site',
      'malformed',
      'signature',
      'tag_not_associated',
      'tag_replaced',
      'motivo_nuevo',
      null,
    ] as const;
    const texts = [
      'Código QR desactualizado',
      'Este punto no pertenece a tu turno',
      'Código QR no válido',
      'Firma inválida',
      'Etiqueta no asociada',
      'Etiqueta reemplazada',
      'motivo_nuevo',
      'Rechazado',
    ];
    jest.mocked(createDefaultFieldRepository).mockResolvedValue({
      ...repository,
      listCheckpointRecords: async () =>
        reasons.map((reason, index) => ({
          recordId: `rechazo-${index}`,
          shiftId: 'shift-1',
          checkpointId: 'point-1',
          checkpointName: `Punto ${index + 1}`,
          countedFor: [],
          occurredAtUtc: nowUtc,
          outOfWindow: false,
          serverResult: 'rejected',
          serverReason: reason,
          createdAt: nowUtc,
        })),
    } as never);
    await render(<ShiftScreen shiftId="shift-1" />);
    expect(await screen.findByText('Registros observados por el servidor')).toBeOnTheScreen();
    texts.forEach((text, index) => {
      expect(screen.getByText(`• Punto ${index + 1}: ${text}`)).toBeOnTheScreen();
    });
  });

  it('muestra el error si el servidor no deja iniciar el turno', async () => {
    repository.getShiftData.mockResolvedValue(null as never);
    jest.mocked(apiGet).mockResolvedValueOnce([
      {
        id: 'shift-1',
        startsAt: new Date(Date.now() + 60 * 60_000).toISOString(),
        endsAt: new Date(Date.now() + 3 * 60 * 60_000).toISOString(),
        site: { name: 'Campo' },
        assignments: [{ startsAt: new Date(Date.now() + 60 * 60_000).toISOString() }],
      },
    ]);
    jest.mocked(beginShift).mockRejectedValueOnce(new Error('colgado'));
    await render(<ShiftScreen shiftId="shift-1" />);
    await act(async () => {
      fireEvent.press(await screen.findByRole('button', { name: 'Iniciar turno' }));
    });
    expect(
      await screen.findByText('No pudimos iniciar el turno. Volvé a intentar.'),
    ).toBeOnTheScreen();
  });

  it('lleva al permiso que falta cuando el inicio no tiene permisos', async () => {
    repository.getShiftData.mockResolvedValue(null as never);
    jest.mocked(apiGet).mockResolvedValueOnce([
      {
        id: 'shift-1',
        startsAt: new Date(Date.now() + 60 * 60_000).toISOString(),
        endsAt: new Date(Date.now() + 3 * 60 * 60_000).toISOString(),
        site: { name: 'Campo' },
        assignments: [{ startsAt: new Date(Date.now() + 60 * 60_000).toISOString() }],
      },
    ]);
    jest
      .mocked(beginShift)
      .mockResolvedValueOnce({ status: 'permissions', permission: 'location_denied' });
    await render(<ShiftScreen shiftId="shift-1" />);
    await act(async () => {
      fireEvent.press(await screen.findByRole('button', { name: 'Iniciar turno' }));
    });
    expect(mockReplace).toHaveBeenCalledWith('/permisos');
  });

  it('informa turno iniciado con demora cuando el servidor lo confirma tarde', async () => {
    repository.getShiftData.mockResolvedValue(null as never);
    jest.mocked(apiGet).mockResolvedValueOnce([
      {
        id: 'shift-1',
        startsAt: new Date(Date.now() - 60 * 60_000).toISOString(),
        endsAt: new Date(Date.now() + 3 * 60 * 60_000).toISOString(),
        site: { name: 'Campo' },
        assignments: [{ startsAt: new Date(Date.now() - 60 * 60_000).toISOString() }],
      },
    ]);
    jest.mocked(beginShift).mockResolvedValueOnce({ status: 'started', data, late: true });
    await render(<ShiftScreen shiftId="shift-1" />);
    await act(async () => {
      fireEvent.press(await screen.findByRole('button', { name: 'Iniciar turno' }));
    });
    expect(await screen.findByText('Turno iniciado con demora.')).toBeOnTheScreen();
  });

  it('recarga los datos locales si el turno ya estaba en curso en el servidor', async () => {
    repository.getShiftData.mockResolvedValue(null as never);
    jest.mocked(apiGet).mockResolvedValue([
      {
        id: 'shift-1',
        status: 'in_progress',
        startsAt: new Date(Date.now() - 60 * 60_000).toISOString(),
        endsAt: new Date(Date.now() + 3 * 60 * 60_000).toISOString(),
        site: { name: 'Campo' },
        assignments: [{ startsAt: new Date(Date.now() - 60 * 60_000).toISOString() }],
      },
    ]);
    jest
      .mocked(beginShift)
      .mockResolvedValueOnce({ status: 'error', started: true, message: 'Recuperá el turno' });
    await render(<ShiftScreen shiftId="shift-1" />);
    const reads = jest.mocked(createDefaultFieldRepository).mock.calls.length;
    await act(async () => {
      fireEvent.press(await screen.findByRole('button', { name: 'Recuperar turno' }));
    });
    expect(await screen.findByText('Recuperá el turno')).toBeOnTheScreen();
    expect(jest.mocked(createDefaultFieldRepository).mock.calls.length).toBeGreaterThan(reads);
  });

  it('vuelve al inicio cuando el cierre se completa', async () => {
    jest.mocked(finishShift).mockResolvedValueOnce({ status: 'closed' });
    await render(<ShiftScreen shiftId="shift-1" />);
    await act(async () => {
      fireEvent.press(await screen.findByRole('button', { name: 'Cerrar turno' }));
    });
    await act(async () => {
      fireEvent.changeText(
        screen.getByLabelText('Motivo del cierre anticipado'),
        'Relevo solicitado',
      );
    });
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: 'Confirmar cierre' }));
    });
    expect(mockReplace).toHaveBeenCalledWith('/(guard)');
    expect(screen.getByText('Turno cerrado.')).toBeOnTheScreen();
  });

  it('quita el resultado de la última lectura después de unos segundos', async () => {
    jest.useFakeTimers();
    try {
      await render(<ShiftScreen shiftId="shift-1" />);
      const props = jest.mocked(NfcReader).mock.calls.at(-1)?.[0];
      if (!props) throw new Error('NfcReader no se montó');
      await act(async () => {
        props.onResult?.({ status: 'counted', message: 'Acceso registrado' });
      });
      expect(screen.getByText('Acceso registrado')).toBeOnTheScreen();
      await act(async () => {
        await jest.advanceTimersByTimeAsync(8_000);
      });
      expect(screen.queryByText('Acceso registrado')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });
});
