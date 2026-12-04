import { AccessibilityInfo } from 'react-native';
import { act, fireEvent, render, userEvent, waitFor } from '@testing-library/react-native';
import { triggerPanic } from './actions';
import { fetchPanicState, resumePanicAlerts } from './transport';
import {
  createDefaultFieldRepository,
  subscribePanicChanges,
  type LocalPanicAlert,
} from '@/lib/db/database';
import { PanicOverlay } from './panic-overlay';

jest.mock('./actions', () => ({ triggerPanic: jest.fn().mockResolvedValue(undefined) }));
jest.mock('./transport', () => ({
  resumePanicAlerts: jest.fn().mockResolvedValue(undefined),
  fetchPanicState: jest.fn(),
}));
jest.mock('@/lib/db/database', () => ({
  createDefaultFieldRepository: jest.fn(),
  subscribePanicChanges: jest.fn(),
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

describe('panic button', () => {
  let alerts: LocalPanicAlert[];
  let notify: () => void;
  beforeEach(() => {
    jest.useFakeTimers();
    jest.mocked(triggerPanic).mockClear();
    alerts = [];
    jest.mocked(subscribePanicChanges).mockImplementation((listener) => {
      notify = listener;
      return () => undefined;
    });
    jest.mocked(createDefaultFieldRepository).mockResolvedValue({
      listPanicAlerts: async () => alerts,
      getShiftData: async () => ({ shift: { id: 'shift' } }),
      patchPanicAlert: jest.fn(),
    } as never);
  });

  it('H2: retains confirmed status when a second activation is pending offline', async () => {
    const confirmed = {
      request: { shiftId: 'shift', alertId: 'first' },
      state: {
        alertId: 'first',
        status: 'confirmed',
        receivedAt: '2035-01-01T12:00:00Z',
        confirmedAt: '2035-01-01T12:01:00Z',
      },
    } as LocalPanicAlert;
    alerts = [confirmed];
    jest.mocked(fetchPanicState).mockResolvedValue(confirmed.state!);
    const rendered = await render(<PanicOverlay />);
    await waitFor(() => expect(rendered.getByText('Confirmada por el supervisor')).toBeTruthy());
    alerts.unshift({
      ...confirmed,
      state: null,
      request: { ...confirmed.request, alertId: 'second' },
    });
    await act(async () => {
      notify();
      await jest.advanceTimersByTimeAsync(10_000);
    });
    expect(rendered.getByText('Confirmada por el supervisor')).toBeTruthy();
  });

  it('H2: shows receipt immediately when transport persists the response, without a polling tick', async () => {
    alerts = [{ request: { shiftId: 'shift', alertId: 'first' }, state: null } as LocalPanicAlert];
    const rendered = await render(<PanicOverlay />);
    expect(rendered.queryByText('Alerta recibida por la central')).toBeNull();
    await act(async () => {
      alerts[0] = {
        ...alerts[0]!,
        state: {
          alertId: 'first',
          status: 'active',
          receivedAt: '2035-01-01T12:00:00Z',
          confirmedAt: null,
        },
      };
      notify();
    });
    await waitFor(() => expect(rendered.getByText('Alerta recibida por la central')).toBeTruthy());
  });

  it('shows the new SMS after an earlier alert was resolved in the same shift', async () => {
    alerts = [
      {
        request: { shiftId: 'shift', alertId: 'new' },
        state: null,
        smsState: 'sent',
      } as LocalPanicAlert,
      {
        request: { shiftId: 'shift', alertId: 'resolved' },
        state: {
          alertId: 'resolved',
          status: 'resolved',
          receivedAt: '2035-01-01T12:00:00Z',
          confirmedAt: '2035-01-01T12:01:00Z',
        },
      } as LocalPanicAlert,
    ];
    const rendered = await render(<PanicOverlay />);
    await waitFor(() => expect(rendered.getByText('SMS enviado')).toBeTruthy());
    expect(rendered.queryByText('Confirmada por el supervisor')).toBeNull();
  });
  afterEach(() => jest.useRealTimers());

  it('hides receipt and confirmation when the newest alert is resolved', async () => {
    alerts = [
      {
        request: { shiftId: 'shift', alertId: 'resolved' },
        state: {
          alertId: 'resolved',
          status: 'resolved',
          receivedAt: '2035-01-01T12:00:00Z',
          confirmedAt: '2035-01-01T12:01:00Z',
        },
      } as LocalPanicAlert,
    ];
    const rendered = await render(<PanicOverlay />);
    expect(rendered.queryByText('Confirmada por el supervisor')).toBeNull();
    expect(rendered.queryByText('Alerta recibida por la central')).toBeNull();
  });

  it('clears the status when polling observes resolution', async () => {
    alerts = [
      {
        request: { shiftId: 'shift', alertId: 'first' },
        state: {
          alertId: 'first',
          status: 'confirmed',
          receivedAt: '2035-01-01T12:00:00Z',
          confirmedAt: '2035-01-01T12:01:00Z',
        },
      } as LocalPanicAlert,
    ];
    jest.mocked(fetchPanicState).mockResolvedValue({ ...alerts[0]!.state!, status: 'resolved' });
    const rendered = await render(<PanicOverlay />);
    expect(rendered.queryByText('Confirmada por el supervisor')).toBeNull();
  });

  it.each([
    ['sent', 'SMS enviado'],
    ['delivered', 'SMS entregado'],
    ['prepared', 'SMS preparado, sin confirmación de entrega'],
    ['failed', 'No se pudo enviar'],
  ] as const)(
    'shows accessible honest SMS state %s and gives server receipt priority',
    async (smsState, message) => {
      alerts = [
        {
          request: { shiftId: 'shift', alertId: 'first' },
          state: null,
          smsState,
        } as LocalPanicAlert,
      ];
      const rendered = await render(<PanicOverlay />);
      await waitFor(() => expect(rendered.getByText(message)).toBeTruthy());
      expect(rendered.getByText(message).props.accessibilityLiveRegion).toBe('polite');
      expect(rendered.getByText(message).props.accessibilityRole).toBe('alert');
      await act(async () => {
        alerts[0] = {
          ...alerts[0]!,
          state: {
            alertId: 'a1234567-0000-4000-8000-000000000001',
            status: 'active',
            receivedAt: '2035-01-01T12:00:00Z',
            confirmedAt: null,
          },
        };
        notify();
      });
      await waitFor(() =>
        expect(rendered.getByText('Alerta recibida por la central')).toBeTruthy(),
      );
      expect(rendered.queryByText(message)).toBeNull();
    },
  );

  it('requires two seconds and allows the screen-reader activation actions', async () => {
    const rendered = await render(<PanicOverlay />);
    const button = rendered.getByLabelText('Pánico, mantener presionado');
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    await user.press(button);
    expect(triggerPanic).not.toHaveBeenCalled();
    await user.longPress(button, { duration: 1999 });
    expect(triggerPanic).not.toHaveBeenCalled();
    await user.longPress(button, { duration: 2000 });
    expect(triggerPanic).toHaveBeenCalledTimes(1);
    await fireEvent(button, 'accessibilityAction', { nativeEvent: { actionName: 'activate' } });
    await fireEvent(button, 'accessibilityAction', { nativeEvent: { actionName: 'longpress' } });
    expect(triggerPanic).toHaveBeenCalledTimes(3);
    expect(rendered.queryByText(/cancelar/i)).toBeNull();
  });

  it('shows receipt and supervisor confirmation only from server state', async () => {
    alerts = [{ request: { shiftId: 'shift' }, state: null } as LocalPanicAlert];
    const rendered = await render(<PanicOverlay />);
    expect(rendered.queryByText('Alerta recibida por la central')).toBeNull();
    const state = {
      alertId: '00000000-0000-4000-8000-000000000001',
      status: 'active' as const,
      receivedAt: '2035-01-01T12:00:00Z',
      confirmedAt: null,
    };
    alerts[0] = { ...alerts[0]!, state };
    jest.mocked(fetchPanicState).mockResolvedValue(state);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(10_000);
    });
    await waitFor(() => expect(rendered.getByText('Alerta recibida por la central')).toBeTruthy());
    expect(rendered.queryByText('Confirmada por el supervisor')).toBeNull();
    jest
      .mocked(fetchPanicState)
      .mockResolvedValue({ ...state, status: 'confirmed', confirmedAt: '2035-01-01T12:01:00Z' });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(10_000);
    });
    await waitFor(() => expect(rendered.getByText('Confirmada por el supervisor')).toBeTruthy());
  });

  describe('respaldos cuando algo falla', () => {
    const confirmedAlert = {
      request: { shiftId: 'shift', alertId: 'a1' },
      state: {
        alertId: 'a1',
        status: 'active',
        receivedAt: '2035-01-01T12:00:00Z',
        confirmedAt: null,
      },
    } as LocalPanicAlert;

    it('sigue sin preferencia de movimiento si el sistema no la informa', async () => {
      // Es un jest.fn del preset de RN: se restaura su implementación, no con mockRestore.
      const reduceMotion = jest.mocked(AccessibilityInfo.isReduceMotionEnabled);
      const original = reduceMotion.getMockImplementation();
      reduceMotion.mockRejectedValueOnce(new Error('sin preferencia'));
      try {
        const rendered = await render(<PanicOverlay />);
        expect(rendered.getByLabelText('Pánico, mantener presionado')).toBeTruthy();
      } finally {
        reduceMotion.mockReset();
        reduceMotion.mockImplementation(original);
      }
    });

    it('mantiene la última confirmación si el servidor no responde al consultarla', async () => {
      alerts = [confirmedAlert];
      jest.mocked(fetchPanicState).mockRejectedValue(new Error('sin red'));
      const rendered = await render(<PanicOverlay />);
      await act(async () => {
        await jest.advanceTimersByTimeAsync(10_000);
      });
      expect(rendered.getByText('Alerta recibida por la central')).toBeTruthy();
    });

    it('no rompe la pantalla si una actualización local no puede leer el turno', async () => {
      const rendered = await render(<PanicOverlay />);
      jest.mocked(createDefaultFieldRepository).mockRejectedValueOnce(new Error('base bloqueada'));
      await act(async () => {
        notify();
      });
      expect(rendered.getByLabelText('Pánico, mantener presionado')).toBeTruthy();
    });

    it('sigue aunque falle la revisión de alertas pendientes al entrar', async () => {
      jest.mocked(resumePanicAlerts).mockRejectedValueOnce(new Error('sin cola'));
      const rendered = await render(<PanicOverlay />);
      await act(async () => {
        await jest.advanceTimersByTimeAsync(0);
      });
      expect(rendered.getByLabelText('Pánico, mantener presionado')).toBeTruthy();
    });

    it('sigue revisando en segundo plano si una revisión periódica falla', async () => {
      await render(<PanicOverlay />);
      await act(async () => {
        await jest.advanceTimersByTimeAsync(0);
      });
      jest.mocked(createDefaultFieldRepository).mockRejectedValueOnce(new Error('base bloqueada'));
      await act(async () => {
        await jest.advanceTimersByTimeAsync(10_000);
      });
      const afterFailedTick = jest.mocked(createDefaultFieldRepository).mock.calls.length;
      await act(async () => {
        await jest.advanceTimersByTimeAsync(10_000);
      });
      expect(jest.mocked(createDefaultFieldRepository).mock.calls.length).toBeGreaterThan(
        afterFailedTick,
      );
    });

    it('no rompe la pantalla si el disparo del pánico falla', async () => {
      jest.mocked(triggerPanic).mockRejectedValueOnce(new Error('sin permiso'));
      const rendered = await render(<PanicOverlay />);
      await fireEvent(
        rendered.getByLabelText('Pánico, mantener presionado'),
        'accessibilityAction',
        {
          nativeEvent: { actionName: 'activate' },
        },
      );
      expect(triggerPanic).toHaveBeenCalledTimes(1);
      expect(rendered.getByLabelText('Pánico, mantener presionado')).toBeTruthy();
    });
  });
});
