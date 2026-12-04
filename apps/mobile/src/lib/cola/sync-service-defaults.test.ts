import type { PendingFieldEvent, ShiftOfflineData } from '@garita/shared';
import { AppState } from 'react-native';
import * as Network from 'expo-network';
import type * as ApiClientModule from '@/lib/api-client';
import { ApiError, apiGet } from '@/lib/api-client';
import { createDefaultFieldRepository } from '@/lib/db/database';
import { processIncidentPhotos } from '@/lib/fotos/photo-queue';
import {
  getSyncSnapshot,
  initSyncService,
  processSyncQueue,
  resetSyncServiceForTesting,
  sendConnectionNoticeIfNeeded,
} from './sync-service';
import { sendConnectionNotice, sendSyncBatch } from './api';
import { readShiftCredentialToken } from './credential';

// Dependencias por defecto del servicio: ninguna prueba las reemplaza con setSyncServiceForTesting.
jest.mock('expo-network', () => ({
  getNetworkStateAsync: jest.fn(),
  addNetworkStateListener: jest.fn(() => ({ remove: jest.fn() })),
}));
jest.mock('@/lib/api-client', () => ({
  ...jest.requireActual<typeof ApiClientModule>('@/lib/api-client'),
  apiGet: jest.fn(),
}));
jest.mock('@/lib/db/database', () => ({
  createDefaultFieldRepository: jest.fn(),
}));
jest.mock('@/lib/fotos/photo-queue', () => ({ processIncidentPhotos: jest.fn() }));
jest.mock('@/lib/clock/clock', () => ({
  prepareEventClocks: jest.fn(async (_repository: unknown, events: unknown[]) => events),
  saveTimeReference: jest.fn(async () => undefined),
}));
jest.mock('@/features/panico/transport', () => ({ dispatchPanicAlert: jest.fn() }));
jest.mock('@/features/panico/running-shift', () => ({
  isPanicAfterLocalClose: jest.fn(async () => false),
  blockPanicAfterClose: jest.fn(async () => undefined),
}));
jest.mock('./api', () => ({
  sendSyncBatch: jest.fn(),
  sendConnectionNotice: jest.fn(),
}));
jest.mock('./credential', () => ({
  readShiftCredentialToken: jest.fn(),
  deleteShiftCredential: jest.fn(),
}));

const shiftData: ShiftOfflineData = {
  shift: {
    id: 'shift-100',
    siteId: 'site-1',
    siteName: 'Planta Industrial',
    startsAt: '2026-10-14T08:00:00.000Z',
    endsAt: '2026-10-14T16:00:00.000Z',
    timezone: 'America/Argentina/Buenos_Aires',
    assignmentId: 'assign-1',
  },
  rounds: [],
  windows: [],
  checkpoints: [],
  serverTime: { serverNowUtc: '2026-10-14T08:00:00.000Z' },
};

function pendingEvent(): PendingFieldEvent {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    type: 'checkpoint_record',
    payload: { recordId: '00000000-0000-4000-8000-000000000001', shiftId: 'shift-100' },
    occurredAtDevice: '2026-10-14T08:30:00.000Z',
    createdAt: '2026-10-14T08:30:00.000Z',
  } as unknown as PendingFieldEvent;
}

/** Repositorio local mínimo: solo lo que el servicio toca al sincronizar y reconciliar. */
function fakeRepository(pending: PendingFieldEvent[] = []) {
  return {
    listPanicAlerts: jest.fn(async () => []),
    listPendingEvents: jest.fn(async () => pending),
    countPendingEvents: jest.fn(async () => pending.length),
    getShiftData: jest.fn(async () => shiftData),
    listIncidentPhotos: jest.fn(async () => []),
    getSyncMeta: jest.fn(async () => null),
    setSyncMeta: jest.fn(async () => undefined),
    clearShiftData: jest.fn(async () => undefined),
    listCheckpointRecords: jest.fn(async () => []),
    markPendingEventRejected: jest.fn(async () => undefined),
    updateCheckpointRecordServerResult: jest.fn(async () => undefined),
  };
}

describe('SyncService con dependencias por defecto', () => {
  let repo: ReturnType<typeof fakeRepository>;

  afterEach(() => {
    resetSyncServiceForTesting();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    repo = fakeRepository();
    jest.mocked(createDefaultFieldRepository).mockResolvedValue(repo as never);
    jest.mocked(Network.getNetworkStateAsync).mockResolvedValue({
      isConnected: true,
      isInternetReachable: true,
    } as never);
    jest.mocked(apiGet).mockResolvedValue({ status: 'in_progress' } as never);
    jest.mocked(readShiftCredentialToken).mockResolvedValue('cred-token');
    jest.mocked(sendSyncBatch).mockResolvedValue({
      results: [],
      receivedAt: '2026-10-14T10:00:00.000Z',
    });
    AppState.currentState = 'active';
  });

  it('muestra el estado vacío si el almacenamiento local no abre', async () => {
    jest.mocked(createDefaultFieldRepository).mockRejectedValueOnce(new Error('sin base'));
    await expect(getSyncSnapshot()).resolves.toEqual({
      isSyncing: false,
      isOffline: false,
      serverUnreachable: false,
      pendingCount: 0,
      lastSyncAt: null,
      notice: null,
    });
  });

  it('no sincroniza sin red y lo deja anotado', async () => {
    jest.mocked(Network.getNetworkStateAsync).mockResolvedValueOnce({
      isConnected: false,
      isInternetReachable: false,
    } as never);

    const outcome = await processSyncQueue();

    expect(outcome).toEqual({ processed: 0, batchesSent: 0, success: false, rejected: 0 });
    expect((await getSyncSnapshot()).isOffline).toBe(true);
    expect(sendSyncBatch).not.toHaveBeenCalled();
  });

  it('considera sin red si la consulta de red falla', async () => {
    jest.mocked(Network.getNetworkStateAsync).mockRejectedValueOnce(new Error('sin módulo'));
    expect(await processSyncQueue()).toMatchObject({ success: false, batchesSent: 0 });
  });

  it('considera sin red si hay señal pero internet no responde', async () => {
    jest.mocked(Network.getNetworkStateAsync).mockResolvedValueOnce({
      isConnected: true,
      isInternetReachable: false,
    } as never);
    expect(await processSyncQueue()).toMatchObject({ success: false });
    expect(sendSyncBatch).not.toHaveBeenCalled();
  });

  it('consulta al servidor el estado del turno con la reconciliación por defecto', async () => {
    const outcome = await processSyncQueue();

    expect(outcome.success).toBe(true);
    expect(apiGet).toHaveBeenCalledWith('/turnos/shift-100', expect.anything());
    expect(await getSyncSnapshot()).toMatchObject({ isOffline: false });
    expect(processIncidentPhotos).toHaveBeenCalled();
  });

  it('no sincroniza ni avisa si la app no está en primer plano', async () => {
    AppState.currentState = 'background';

    expect(await sendConnectionNoticeIfNeeded()).toBe(false);
    expect(sendConnectionNotice).not.toHaveBeenCalled();
  });

  it('avisa la conexión con el token del turno por defecto', async () => {
    jest.mocked(sendConnectionNotice).mockResolvedValueOnce({
      receivedAt: '2026-10-14T10:00:00.000Z',
    });

    expect(await sendConnectionNoticeIfNeeded()).toBe(true);
    expect(sendConnectionNotice).toHaveBeenCalledWith(
      expect.objectContaining({ shiftId: 'shift-100', pendingCount: 0 }),
      'cred-token',
    );
  });

  it('no avisa si no hay turno cargado en el celular', async () => {
    repo.getShiftData.mockResolvedValueOnce(null as never);
    expect(await sendConnectionNoticeIfNeeded()).toBe(false);
    expect(sendConnectionNotice).not.toHaveBeenCalled();
  });

  it('no avisa si la credencial del turno no se puede leer', async () => {
    jest
      .mocked(readShiftCredentialToken)
      .mockRejectedValueOnce(new Error('almacenamiento bloqueado'));
    expect(await sendConnectionNoticeIfNeeded()).toBe(false);
    expect(sendConnectionNotice).not.toHaveBeenCalled();
  });

  it('no avisa si no hay credencial del turno', async () => {
    jest.mocked(readShiftCredentialToken).mockResolvedValueOnce(null);
    expect(await sendConnectionNoticeIfNeeded()).toBe(false);
    expect(sendConnectionNotice).not.toHaveBeenCalled();
  });

  it('reintenta la sincronización con la espera por defecto cuando el envío falla', async () => {
    jest.useFakeTimers();
    try {
      repo = fakeRepository([pendingEvent()]);
      jest.mocked(createDefaultFieldRepository).mockResolvedValue(repo as never);
      jest.mocked(sendSyncBatch).mockRejectedValueOnce(new TypeError('Network request failed'));

      const outcome = await processSyncQueue();
      expect(outcome).toMatchObject({ success: false, batchesSent: 0 });

      jest.mocked(sendSyncBatch).mockResolvedValueOnce({
        results: [],
        receivedAt: '2026-10-14T10:00:00.000Z',
      });
      await jest.advanceTimersByTimeAsync(60_000);
      expect(sendSyncBatch).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('marca sin conexión al recibir el cambio de red y programa avisos periódicos', async () => {
    jest.useFakeTimers();
    try {
      const stop = initSyncService();
      const onNetwork = jest.mocked(Network.addNetworkStateListener).mock.calls[0]?.[0];
      expect(onNetwork).toBeDefined();
      onNetwork?.({ isConnected: false, isInternetReachable: false } as never);
      expect((await getSyncSnapshot()).isOffline).toBe(true);

      jest.mocked(sendConnectionNotice).mockResolvedValue({
        receivedAt: '2026-10-14T10:00:00.000Z',
      });
      await jest.advanceTimersByTimeAsync(120_000);
      expect(sendConnectionNotice).toHaveBeenCalled();

      stop();
      jest.mocked(sendConnectionNotice).mockClear();
      await jest.advanceTimersByTimeAsync(120_000);
      expect(sendConnectionNotice).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('considera sin conexión si la lectura de red no se puede consultar', async () => {
    jest.mocked(Network.getNetworkStateAsync).mockRejectedValueOnce(new ApiError('x', 500));
    expect(await sendConnectionNoticeIfNeeded()).toBe(false);
    expect((await getSyncSnapshot()).isOffline).toBe(true);
  });
});
