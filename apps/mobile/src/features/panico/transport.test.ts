import { PANIC_SMS_FALLBACK_SECONDS, type CreatePanicAlertRequest } from '@garita/shared';
import { createDefaultFieldRepository, type LocalPanicAlert } from '@/lib/db/database';
import { getShiftCredentialToken } from '@/lib/cola/credential';
import * as Network from 'expo-network';
import {
  dispatchPanicAlert,
  fetchPanicState,
  resumePanicAlerts,
  sendBetterLocation,
  resetPanicTransportForTesting,
  setPanicTransportForTesting,
} from './transport';
import { apiRequest } from '@/lib/api-client';

jest.mock('@/lib/api-client', () => ({ apiRequest: jest.fn() }));

jest.mock('@/lib/db/database', () => ({ createDefaultFieldRepository: jest.fn() }));
jest.mock('@/lib/cola/credential', () => ({ getShiftCredentialToken: jest.fn() }));
jest.mock('expo-network', () => ({ getNetworkStateAsync: jest.fn() }));

const request: CreatePanicAlertRequest = {
  alertId: '00000000-0000-4000-8000-000000000001',
  shiftId: 'shift',
  occurredAtDevice: '2035-01-01T12:00:00.000Z',
  location: {
    status: 'unverifiable',
    latitude: null,
    longitude: null,
    accuracyMeters: null,
    simulation: 'unavailable',
    takenAt: null,
  },
};
const alert = {
  request,
  state: null,
  smsState: 'pending' as const,
  smsAttempted: false,
  attempts: 0,
};

describe('priority panic transport', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.mocked(getShiftCredentialToken).mockResolvedValue('credential');
    jest.mocked(createDefaultFieldRepository).mockResolvedValue({
      patchPanicAlert: jest.fn(async (_id: string, patch: Partial<LocalPanicAlert>) => ({
        ...alert,
        ...patch,
      })),
      listPanicAlerts: jest.fn().mockResolvedValue([alert]),
      listPendingEvents: async () => [],
    } as never);
  });
  afterEach(() => {
    resetPanicTransportForTesting();
    jest.useRealTimers();
  });

  it('starts SMS after eight seconds without server confirmation and keeps the alert pending', async () => {
    const sms = jest.fn().mockResolvedValue(undefined);
    setPanicTransportForTesting({
      online: async () => true,
      send: () => new Promise(() => undefined),
      sms,
    });
    void dispatchPanicAlert(alert);
    await jest.advanceTimersByTimeAsync(PANIC_SMS_FALLBACK_SECONDS * 1000);
    expect(sms).toHaveBeenCalledTimes(1);
    expect(jest.mocked(createDefaultFieldRepository)).toHaveBeenCalled();
  });

  it('starts SMS immediately without internet', async () => {
    const sms = jest.fn().mockResolvedValue(undefined);
    setPanicTransportForTesting({ online: async () => false, sms });
    await dispatchPanicAlert(alert);
    expect(sms).toHaveBeenCalledTimes(1);
  });

  it('retries a stalled request and persists only a server-confirmed state', async () => {
    const send = jest
      .fn()
      .mockImplementationOnce(() => new Promise(() => undefined))
      .mockResolvedValue({
        alertId: request.alertId,
        status: 'active',
        receivedAt: request.occurredAtDevice,
        confirmedAt: null,
      });
    setPanicTransportForTesting({ online: async () => true, send, sms: async () => undefined });
    const pending = dispatchPanicAlert(alert);
    const repo = await createDefaultFieldRepository();
    await jest.advanceTimersByTimeAsync(7999);
    expect(repo.patchPanicAlert).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    await pending;
    expect(repo.patchPanicAlert).toHaveBeenCalledWith(request.alertId, { attempts: 1 });
    await jest.advanceTimersByTimeAsync(5000);
    expect(send).toHaveBeenCalledTimes(2);
    expect(repo.patchPanicAlert).toHaveBeenCalledWith(
      request.alertId,
      expect.objectContaining({
        state: expect.objectContaining({ status: 'active' }),
      }),
    );
  });

  it('cancels the SMS timer after receipt and patches only a more precise location', async () => {
    const state = {
      alertId: request.alertId,
      status: 'active' as const,
      receivedAt: request.occurredAtDevice,
      confirmedAt: null,
    };
    const sms = jest.fn();
    setPanicTransportForTesting({ online: async () => true, send: async () => state, sms });
    await dispatchPanicAlert(alert);
    await jest.advanceTimersByTimeAsync(8000);
    expect(sms).not.toHaveBeenCalled();
    const location = {
      ...request.location,
      status: 'ok' as const,
      latitude: -34.6,
      longitude: -58.4,
      accuracyMeters: 5,
    };
    await sendBetterLocation({ ...alert, state }, location);
    expect(apiRequest).toHaveBeenCalledWith(
      'PATCH',
      `/alertas-panico/${request.alertId}/ubicacion`,
      expect.anything(),
      { location },
      expect.objectContaining({ headers: { Authorization: 'Bearer credential' } }),
    );
    jest.mocked(apiRequest).mockClear();
    await sendBetterLocation(
      { ...alert, state, request: { ...request, location } },
      { ...location, accuracyMeters: 20 },
    );
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('H3: shares the in-flight promise with queue callers until receipt is persisted', async () => {
    let receive!: (state: NonNullable<LocalPanicAlert['state']>) => void;
    const send = jest.fn(
      () =>
        new Promise<NonNullable<LocalPanicAlert['state']>>((resolve) => {
          receive = resolve;
        }),
    );
    setPanicTransportForTesting({ online: async () => true, send });
    const direct = dispatchPanicAlert(alert);
    const queued = dispatchPanicAlert(alert);
    expect(queued).toBe(direct);
    await jest.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(1);
    receive({
      alertId: request.alertId,
      status: 'active',
      receivedAt: request.occurredAtDevice,
      confirmedAt: null,
    });
    await Promise.all([direct, queued]);
    const repo = await createDefaultFieldRepository();
    expect(repo.patchPanicAlert).toHaveBeenCalledWith(
      request.alertId,
      expect.objectContaining({ state: expect.anything() }),
    );
  });

  it.each([
    { status: 'unverifiable' as const, latitude: null, longitude: null },
    { status: 'ok' as const, latitude: null, longitude: -58 },
    { status: 'ok' as const, latitude: -34, longitude: null },
  ])('H3: never patches unusable coordinates even with better accuracy: %j', async (invalid) => {
    jest.mocked(apiRequest).mockClear();
    await sendBetterLocation(
      {
        ...alert,
        state: {
          alertId: request.alertId,
          status: 'active',
          receivedAt: request.occurredAtDevice,
          confirmedAt: null,
        },
      },
      { ...request.location, ...invalid, accuracyMeters: 1 },
    );
    expect(apiRequest).not.toHaveBeenCalled();
  });

  describe('ramas de respaldo y de estado', () => {
    const okState = {
      alertId: request.alertId,
      status: 'active' as const,
      receivedAt: request.occurredAtDevice,
      confirmedAt: null,
    };
    const precise = {
      ...request.location,
      status: 'ok' as const,
      latitude: -34.6,
      longitude: -58.4,
      accuracyMeters: 5,
    };

    function repoWith(overrides: Record<string, unknown> = {}) {
      return {
        setSyncMeta: jest.fn(async () => undefined),
        patchPanicAlert: jest.fn(async (_id: string, patch: Partial<LocalPanicAlert>) => ({
          ...alert,
          ...patch,
        })),
        listPanicAlerts: jest.fn(async () => [alert]),
        listPendingEvents: jest.fn(async () => []),
        ...overrides,
      };
    }

    it('usa la red del celular por defecto para decidir si envía o va por SMS', async () => {
      const send = jest.fn(async () => okState);
      const sms = jest.fn(async () => undefined);
      setPanicTransportForTesting({ send, sms });
      jest.mocked(Network.getNetworkStateAsync).mockResolvedValueOnce({
        isConnected: true,
        isInternetReachable: true,
      } as never);
      await dispatchPanicAlert(alert);
      expect(send).toHaveBeenCalledTimes(1);
      expect(sms).not.toHaveBeenCalled();
    });

    it('toma la red sin conexión por defecto si la consulta falla', async () => {
      const send = jest.fn(async () => okState);
      const sms = jest.fn(async () => undefined);
      setPanicTransportForTesting({ send, sms });
      jest.mocked(Network.getNetworkStateAsync).mockRejectedValueOnce(new Error('sin módulo'));
      await dispatchPanicAlert(alert);
      expect(send).not.toHaveBeenCalled();
      expect(sms).toHaveBeenCalledTimes(1);
    });

    it('envía el aviso con el token del turno por defecto', async () => {
      setPanicTransportForTesting({ online: async () => true });
      jest.mocked(apiRequest).mockResolvedValueOnce(okState as never);
      await dispatchPanicAlert(alert);
      expect(apiRequest).toHaveBeenCalledWith(
        'POST',
        '/alertas-panico',
        expect.anything(),
        request,
        { headers: { Authorization: 'Bearer credential' } },
      );
    });

    it('no envía una alerta que ya tiene estado o quedó bloqueada', async () => {
      const send = jest.fn(async () => okState);
      setPanicTransportForTesting({ online: async () => true, send });
      await dispatchPanicAlert({ ...alert, state: okState });
      await dispatchPanicAlert({ ...alert, blockedReason: 'shift_closed' });
      expect(send).not.toHaveBeenCalled();
    });

    it('bloquea la alerta si el turno ya se cerró localmente antes del pánico', async () => {
      const repo = repoWith({
        listPendingEvents: jest.fn(async () => [
          {
            id: 'cierre',
            type: 'shift_close',
            payload: { shiftId: request.shiftId },
            occurredAtDevice: '2035-01-01T11:00:00.000Z',
            createdAt: '2035-01-01T11:00:00.000Z',
          },
        ]),
      });
      jest.mocked(createDefaultFieldRepository).mockResolvedValueOnce(repo as never);
      const send = jest.fn(async () => okState);
      setPanicTransportForTesting({ online: async () => true, send });

      await dispatchPanicAlert(alert);

      expect(send).not.toHaveBeenCalled();
      expect(repo.patchPanicAlert).toHaveBeenCalledWith(request.alertId, {
        blockedReason: 'shift_closed',
      });
    });

    it('va por SMS si no hay credencial del turno para enviar por la red', async () => {
      jest.mocked(getShiftCredentialToken).mockResolvedValueOnce(null);
      const sms = jest.fn(async () => undefined);
      setPanicTransportForTesting({ online: async () => true, sms });
      await dispatchPanicAlert(alert);
      expect(sms).toHaveBeenCalledTimes(1);
    });

    it('no vuelve a mandar SMS si el envío por red ya lo hizo o si la alerta ya tuvo SMS', async () => {
      const sms = jest.fn(async () => undefined);
      setPanicTransportForTesting({ online: async () => false, sms });
      await dispatchPanicAlert({ ...alert, smsAttempted: true });
      await dispatchPanicAlert({ ...alert, smsState: 'sent' });
      expect(sms).not.toHaveBeenCalled();
    });

    it('sigue intentando por red aunque el SMS falle o lance antes de enviarse', async () => {
      setPanicTransportForTesting({
        online: async () => false,
        sms: () => {
          throw new Error('composer cerrado');
        },
      });
      await expect(dispatchPanicAlert(alert)).resolves.toBeUndefined();
      const repo = await createDefaultFieldRepository();
      expect(repo.patchPanicAlert).toHaveBeenCalledWith(request.alertId, { attempts: 1 });
      expect(jest.getTimerCount()).toBeGreaterThan(0);
    });

    it('aplica la ubicación más precisa que llega con la confirmación', async () => {
      const send = jest.fn(async () => okState);
      const repo = repoWith({
        patchPanicAlert: jest.fn(async (_id: string, patch: Partial<LocalPanicAlert>) => ({
          ...alert,
          ...patch,
          betterLocation: precise,
        })),
      });
      jest.mocked(createDefaultFieldRepository).mockResolvedValueOnce(repo as never);
      setPanicTransportForTesting({ online: async () => true, send });
      jest.mocked(apiRequest).mockResolvedValueOnce(okState as never);

      await dispatchPanicAlert(alert);

      expect(apiRequest).toHaveBeenCalledWith(
        'PATCH',
        `/alertas-panico/${request.alertId}/ubicacion`,
        expect.anything(),
        { location: precise },
        expect.anything(),
      );
    });

    it('ignora el fallo al enviar la ubicación más precisa', async () => {
      const repo = repoWith({
        patchPanicAlert: jest.fn(async (_id: string, patch: Partial<LocalPanicAlert>) => ({
          ...alert,
          ...patch,
          betterLocation: precise,
        })),
      });
      jest.mocked(createDefaultFieldRepository).mockResolvedValueOnce(repo as never);
      setPanicTransportForTesting({ online: async () => true, send: async () => okState });
      jest.mocked(apiRequest).mockRejectedValueOnce(new Error('sin red'));

      await expect(dispatchPanicAlert(alert)).resolves.toBeUndefined();
    });

    it('cancela el reintento pendiente cuando la confirmación llega por otro envío', async () => {
      const send = jest.fn(async () => okState);
      setPanicTransportForTesting({ online: async () => false, send, sms: async () => undefined });
      await dispatchPanicAlert(alert);
      setPanicTransportForTesting({ online: async () => true, send, sms: async () => undefined });

      await dispatchPanicAlert(alert);
      await jest.advanceTimersByTimeAsync(10 * 60_000);

      expect(send).toHaveBeenCalledTimes(1);
    });

    it('suma un intento a partir de attempts de la alerta cuando ya no está guardada', async () => {
      const repo = repoWith({ listPanicAlerts: jest.fn(async () => []) });
      jest.mocked(createDefaultFieldRepository).mockResolvedValueOnce(repo as never);
      setPanicTransportForTesting({ online: async () => false, sms: async () => undefined });

      await dispatchPanicAlert({ ...alert, attempts: 3 });

      expect(repo.patchPanicAlert).toHaveBeenCalledWith(request.alertId, { attempts: 4 });
    });

    it('reprograma el reintento si al reanudarlo el almacenamiento falla', async () => {
      jest.mocked(createDefaultFieldRepository).mockClear();
      const online = jest.fn(async () => false);
      setPanicTransportForTesting({ online, sms: async () => undefined });
      await dispatchPanicAlert(alert);
      expect(createDefaultFieldRepository).toHaveBeenCalledTimes(1);
      online.mockClear();
      jest
        .mocked(createDefaultFieldRepository)
        .mockRejectedValueOnce(new Error('almacenamiento bloqueado'));

      // 5 s: primer reintento (computeSyncBackoff(0)); el almacenamiento falla y no escapa el rechazo.
      await expect(jest.advanceTimersByTimeAsync(5000)).resolves.toBeUndefined();
      expect(createDefaultFieldRepository).toHaveBeenCalledTimes(2);
      expect(jest.getTimerCount()).toBeGreaterThan(0);
      expect(online).not.toHaveBeenCalled();

      // 10 s: el siguiente backoff (computeSyncBackoff(1)); ahora el almacenamiento funciona.
      await jest.advanceTimersByTimeAsync(10_000);
      expect(online).toHaveBeenCalledTimes(1);
    });

    it('reanuda sin esperar y reprograma la alerta que falla antes de empezar a enviarse', async () => {
      const online = jest.fn(async () => false);
      setPanicTransportForTesting({ online, sms: async () => undefined });
      jest
        .mocked(createDefaultFieldRepository)
        .mockResolvedValueOnce(repoWith() as never)
        .mockRejectedValueOnce(new Error('almacenamiento bloqueado'));
      jest.mocked(createDefaultFieldRepository).mockClear();

      await expect(resumePanicAlerts()).resolves.toBeUndefined();
      await jest.advanceTimersByTimeAsync(0);
      expect(createDefaultFieldRepository).toHaveBeenCalledTimes(2);
      expect(online).not.toHaveBeenCalled();
      expect(jest.getTimerCount()).toBeGreaterThan(0);

      // 5 s: backoff del primer reintento (computeSyncBackoff(alert.attempts) con attempts 0); ahora sí envía.
      await jest.advanceTimersByTimeAsync(5000);
      expect(online).toHaveBeenCalledTimes(1);
    });

    it('si la alerta sigue fallando antes de enviarse sin poder guardar attempts, el backoff crece', async () => {
      const online = jest.fn(async () => false);
      setPanicTransportForTesting({ online, sms: async () => undefined });
      const blocked = new Error('almacenamiento bloqueado');
      jest
        .mocked(createDefaultFieldRepository)
        .mockResolvedValueOnce(repoWith() as never)
        .mockRejectedValueOnce(blocked)
        .mockResolvedValueOnce(repoWith() as never)
        .mockRejectedValueOnce(blocked);
      jest.mocked(createDefaultFieldRepository).mockClear();

      await resumePanicAlerts();
      await jest.advanceTimersByTimeAsync(0);
      // 5 s: primer reintento, que vuelve a fallar con el mismo attempts guardado (0).
      await jest.advanceTimersByTimeAsync(5000);
      expect(createDefaultFieldRepository).toHaveBeenCalledTimes(4);
      expect(online).not.toHaveBeenCalled();

      // El siguiente espera 10 s, no 5 s.
      await jest.advanceTimersByTimeAsync(5000);
      expect(createDefaultFieldRepository).toHaveBeenCalledTimes(4);
      await jest.advanceTimersByTimeAsync(5000);
      expect(online).toHaveBeenCalledTimes(1);
    });

    it('no reanuda las alertas ya confirmadas o bloqueadas', async () => {
      const repo = repoWith({
        listPanicAlerts: jest.fn(async () => [
          { ...alert, state: okState },
          { ...alert, blockedReason: 'shift_closed' },
        ]),
      });
      jest.mocked(createDefaultFieldRepository).mockResolvedValueOnce(repo as never);
      const send = jest.fn(async () => okState);
      setPanicTransportForTesting({ online: async () => true, send });
      await resumePanicAlerts();
      expect(send).not.toHaveBeenCalled();
    });

    it('consulta el estado de una alerta con la credencial del turno', async () => {
      jest.mocked(apiRequest).mockResolvedValueOnce(okState as never);
      await expect(fetchPanicState(request.alertId)).resolves.toEqual(okState);
      expect(apiRequest).toHaveBeenCalledWith(
        'GET',
        `/alertas-panico/${request.alertId}/estado`,
        expect.anything(),
        undefined,
        { headers: { Authorization: 'Bearer credential' } },
      );
    });

    it('no consulta el estado de una alerta sin credencial del turno', async () => {
      jest.mocked(getShiftCredentialToken).mockResolvedValueOnce(null);
      await expect(fetchPanicState(request.alertId)).rejects.toThrow(
        'Credencial de turno no disponible',
      );
    });

    it('no envía ubicación sin credencial ni estado de la alerta', async () => {
      jest.mocked(apiRequest).mockClear();
      jest.mocked(getShiftCredentialToken).mockResolvedValueOnce(null);
      await sendBetterLocation({ ...alert, state: okState }, precise);
      await sendBetterLocation({ ...alert, state: null }, precise);
      expect(apiRequest).not.toHaveBeenCalled();
    });
  });
});
