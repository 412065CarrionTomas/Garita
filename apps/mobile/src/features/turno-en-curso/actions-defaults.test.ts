import { waitFor } from '@testing-library/react-native';
import type { ShiftOfflineData } from '@garita/shared';
import * as Network from 'expo-network';
import { checkFieldPermissions } from '@/features/permisos/permissions';
import { requestPanicSmsPermission } from '@/features/permisos/sms-permission';
import { getCurrentLocation } from '@/lib/location';
import { createDefaultFieldRepository } from '@/lib/db/database';
import { processSyncQueue } from '@/lib/cola';
import { readClock } from '@/lib/clock/clock';
import type * as ApiModule from './api';
import { startShift } from './api';
import { beginShift, finishShift, resetShiftActionsForTesting } from './actions';

jest.mock('@/features/panico/bloqueado/notification', () => ({
  dismissPanicNotification: jest.fn(async () => undefined),
  reconcilePanicNotification: jest.fn(async () => undefined),
  recordLockedPanicFailure: jest.fn(),
}));
jest.mock('@/features/permisos/permissions', () => ({
  checkFieldPermissions: jest.fn(async () => 'ok'),
}));
jest.mock('@/features/permisos/sms-permission', () => ({
  requestPanicSmsPermission: jest.fn(async () => undefined),
}));
jest.mock('@/lib/location', () => ({
  getCurrentLocation: jest.fn(),
}));
jest.mock('expo-network', () => ({
  getNetworkStateAsync: jest.fn(),
}));
jest.mock('@/lib/db/database', () => ({
  createDefaultFieldRepository: jest.fn(),
}));
jest.mock('@/lib/cola', () => ({
  saveShiftCredential: jest.fn(async () => undefined),
  deleteShiftCredential: jest.fn(async () => undefined),
  processSyncQueue: jest.fn(async () => ({ sent: 0 })),
}));
jest.mock('@/lib/clock/clock', () => ({
  readClock: jest.fn(async (_repository: unknown, deviceTime: string) => ({
    deviceTime,
    trustedAt: deviceTime,
    elapsedMs: 1000,
    bootId: 'test-boot',
    referenceOffsetMs: 0,
    timeStatus: 'verified',
  })),
  saveTimeReference: jest.fn(async () => undefined),
}));
jest.mock('./api', () => ({
  ...jest.requireActual<typeof ApiModule>('./api'),
  startShift: jest.fn(),
  closeShift: jest.fn(),
}));

const shiftData: ShiftOfflineData = {
  shift: {
    id: 'shift-1',
    siteId: 'site-1',
    siteName: 'Predio',
    startsAt: '2030-01-01T22:00:00.000Z',
    endsAt: '2030-01-02T06:00:00.000Z',
    timezone: 'UTC',
    assignmentId: 'assignment-1',
  },
  rounds: [],
  windows: [],
  checkpoints: [],
  serverTime: { serverNowUtc: '2030-01-01T22:00:00.000Z' },
};
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const repo = {
  getShiftData: jest.fn(async () => null),
  saveShiftData: jest.fn(async () => shiftData),
  countPendingEvents: jest.fn(async () => 0),
  listIncidentPhotos: jest.fn(async () => []),
  addPendingEvent: jest.fn(async () => undefined),
  isPendingEventConfirmed: jest.fn(async () => true),
  getPendingEventRejectReason: jest.fn(async () => null),
  setSyncMeta: jest.fn(async () => undefined),
  getSyncMeta: jest.fn(async () => null),
};

function startedResponse() {
  return {
    status: 'in_progress',
    startedAt: shiftData.shift.startsAt,
    lateStartMinutes: null,
    data: shiftData,
  };
}

function startBody() {
  const body = jest.mocked(startShift).mock.calls[0]?.[1];
  if (!body) throw new Error('startShift no fue llamado');
  return body;
}

function closedLocation() {
  const payload = jest.mocked(repo.addPendingEvent).mock.calls[0]?.[0] as
    { payload: { location: { status: string } } } | undefined;
  return payload?.payload.location;
}

describe('shift execution actions: valores por defecto', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetShiftActionsForTesting();
    jest.mocked(createDefaultFieldRepository).mockResolvedValue(repo as never);
    jest.mocked(Network.getNetworkStateAsync).mockResolvedValue({
      isConnected: true,
      isInternetReachable: true,
    } as never);
    jest.mocked(checkFieldPermissions).mockResolvedValue('ok');
    jest.mocked(startShift).mockResolvedValue(startedResponse() as never);
  });

  it('considera sin conexión cuando la red no se puede consultar', async () => {
    jest.mocked(Network.getNetworkStateAsync).mockRejectedValueOnce(new Error('sin módulo'));
    await expect(
      beginShift('shift-1', shiftData.shift.startsAt, shiftData.shift.endsAt),
    ).resolves.toEqual({ status: 'error', message: 'Necesitás conexión para iniciar el turno' });
    expect(startShift).not.toHaveBeenCalled();
  });

  it('considera sin conexión cuando hay red pero no llega a internet', async () => {
    jest
      .mocked(Network.getNetworkStateAsync)
      .mockResolvedValueOnce({ isConnected: true, isInternetReachable: false } as never);
    await expect(
      beginShift('shift-1', shiftData.shift.startsAt, shiftData.shift.endsAt),
    ).resolves.toMatchObject({ status: 'error' });
    expect(startShift).not.toHaveBeenCalled();
  });

  it('considera con conexión cuando la alcanzabilidad todavía no se conoce', async () => {
    jest
      .mocked(Network.getNetworkStateAsync)
      .mockResolvedValueOnce({ isConnected: true, isInternetReachable: null } as never);
    await expect(
      beginShift('shift-1', shiftData.shift.startsAt, shiftData.shift.endsAt),
    ).resolves.toMatchObject({ status: 'started' });
    expect(startShift).toHaveBeenCalledTimes(1);
  });

  it('genera el identificador del evento con randomUUID del entorno', async () => {
    const id = '0199c2c6-958d-7a4a-9f4f-f2ca1b852077';
    const original = globalThis.crypto;
    Object.defineProperty(globalThis, 'crypto', {
      value: { randomUUID: () => id },
      configurable: true,
    });
    try {
      await beginShift('shift-1', shiftData.shift.startsAt, shiftData.shift.endsAt);
    } finally {
      Object.defineProperty(globalThis, 'crypto', { value: original, configurable: true });
    }
    expect(startBody().eventId).toBe(id);
  });

  it('genera un UUID v4 cuando el entorno no tiene crypto', async () => {
    const original = globalThis.crypto;
    Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });
    try {
      await beginShift('shift-1', shiftData.shift.startsAt, shiftData.shift.endsAt);
    } finally {
      Object.defineProperty(globalThis, 'crypto', { value: original, configurable: true });
    }
    expect(startBody().eventId).toMatch(UUID_V4);
  });

  it('informa la ubicación disponible con permisos concedidos', async () => {
    jest.mocked(getCurrentLocation).mockResolvedValueOnce({
      latitude: -34.6,
      longitude: -58.4,
      accuracyMeters: 6,
      timestamp: '2030-01-01T22:00:00.000Z',
      simulation: 'not_simulated',
    });
    await beginShift('shift-1', shiftData.shift.startsAt, shiftData.shift.endsAt);
    expect(getCurrentLocation).toHaveBeenCalledWith({ timeoutMs: 5000 });
    expect(startBody().location).toEqual({
      status: 'ok',
      latitude: -34.6,
      longitude: -58.4,
      accuracyMeters: 6,
      simulation: 'not_simulated',
      takenAt: '2030-01-01T22:00:00.000Z',
    });
  });

  it('no pide la ubicación si el permiso no está concedido', async () => {
    jest.mocked(checkFieldPermissions).mockResolvedValueOnce('location_denied');
    await finishShift(shiftData, 'Corte de luz');
    expect(getCurrentLocation).not.toHaveBeenCalled();
    expect(closedLocation()).toMatchObject({ status: 'disabled', latitude: null });
  });

  it('marca la ubicación como sin verificar si no llega a tiempo', async () => {
    jest.mocked(getCurrentLocation).mockRejectedValueOnce(new Error('sin fix'));
    await finishShift(shiftData, 'Corte de luz');
    expect(closedLocation()).toMatchObject({ status: 'unverifiable', latitude: null });
  });

  it('devuelve los permisos faltantes sin redirigir en el valor por defecto', async () => {
    jest.mocked(checkFieldPermissions).mockResolvedValueOnce('location_services_off');
    await expect(
      beginShift('shift-1', shiftData.shift.startsAt, shiftData.shift.endsAt),
    ).resolves.toEqual({ status: 'permissions', permission: 'location_services_off' });
    expect(startShift).not.toHaveBeenCalled();
  });

  it('envía la cola con el sincronizador por defecto al cerrar con señal', async () => {
    await expect(finishShift(shiftData, 'Corte de luz')).resolves.toEqual({ status: 'closed' });
    expect(processSyncQueue).toHaveBeenCalledTimes(1);
  });

  it('usa el repositorio local por defecto para leer el reloj', async () => {
    await beginShift('shift-1', shiftData.shift.startsAt, shiftData.shift.endsAt);
    expect(readClock).toHaveBeenCalledWith(repo, expect.any(String));
  });

  it('pide el permiso de SMS de pánico al iniciar el turno', async () => {
    await beginShift('shift-1', shiftData.shift.startsAt, shiftData.shift.endsAt);
    await waitFor(() => expect(requestPanicSmsPermission).toHaveBeenCalledWith(repo, 'shift-1'));
  });
});
