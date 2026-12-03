import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import type * as TaskManager from 'expo-task-manager';
import type * as ReactNative from 'react-native';
import { Platform } from 'react-native';
import { createDefaultFieldRepository } from '@/lib/db/database';
import { triggerPanic } from '../actions';
import {
  dismissPanicNotification,
  expireLockedPanicArm,
  handleLockedPanicResponse,
  NOTIFICATION_ID,
  reconcilePanicNotification,
  recordLockedPanicFailure,
  subscribeLockedPanicResponses,
} from './notification';

jest.mock('expo-task-manager', () => ({ defineTask: jest.fn() }));
jest.mock('expo-notifications', () => ({
  addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  registerTaskAsync: jest.fn(async () => null),
  getPermissionsAsync: jest.fn(async () => ({ granted: true })),
  getPresentedNotificationsAsync: jest.fn(async () => []),
  setNotificationChannelAsync: jest.fn(async () => null),
  setNotificationCategoryAsync: jest.fn(async () => null),
  scheduleNotificationAsync: jest.fn(async () => 'notification'),
  dismissNotificationAsync: jest.fn(async () => undefined),
  AndroidImportance: { LOW: 2 },
  AndroidNotificationPriority: { LOW: 'low' },
  AndroidNotificationVisibility: { PUBLIC: 1 },
}));
jest.mock('@/lib/db/database', () => ({ createDefaultFieldRepository: jest.fn() }));
jest.mock('../actions', () => ({ triggerPanic: jest.fn(async () => ({})) }));

const getShiftData = jest.fn(async () => ({ shift: { id: 'shift-1' } }));
const getSyncMeta = jest.fn(async () => null);
const listPendingEvents = jest.fn(async () => []);
const response = (actionIdentifier: string) => ({
  actionIdentifier,
  notification: { request: { identifier: NOTIFICATION_ID } },
});

beforeEach(async () => {
  jest.useFakeTimers();
  jest.setSystemTime(10000);
  Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
  await AsyncStorage.clear();
  jest.clearAllMocks();
  getShiftData.mockResolvedValue({ shift: { id: 'shift-1' } });
  listPendingEvents.mockResolvedValue([]);
  getSyncMeta.mockResolvedValue(null);
  jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue({ granted: true } as never);
  jest
    .mocked(createDefaultFieldRepository)
    .mockResolvedValue({ getShiftData, getSyncMeta, listPendingEvents } as never);
});
afterEach(async () => {
  await dismissPanicNotification();
  jest.useRealTimers();
});

it('publishes a silent, ongoing notification with accessible actions and no site data', async () => {
  await reconcilePanicNotification();
  expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledWith({
    identifier: NOTIFICATION_ID,
    content: {
      title: 'Turno en curso',
      categoryIdentifier: 'panic-ready',
      sticky: true,
      autoDismiss: false,
      sound: false,
      priority: 'low',
    },
    trigger: { channelId: 'panico-bloqueado' },
  });
  expect(Notifications.setNotificationChannelAsync).toHaveBeenCalledWith(
    'panico-bloqueado',
    expect.objectContaining({ sound: null, enableVibrate: false, lockscreenVisibility: 1 }),
  );
  expect(Notifications.setNotificationCategoryAsync).toHaveBeenCalledWith('panic-ready', [
    {
      identifier: 'panic',
      buttonTitle: 'Pánico',
      options: { opensAppToForeground: false, isAuthenticationRequired: false },
    },
  ]);
});

it('two taps dispatch once; confirmation consumes the persisted arm', async () => {
  await reconcilePanicNotification();
  await expect(handleLockedPanicResponse(response('panic'))).resolves.toBe(5000);
  expect(triggerPanic).not.toHaveBeenCalled();
  expect(Notifications.setNotificationCategoryAsync).toHaveBeenLastCalledWith(
    'panic-confirm',
    expect.arrayContaining([expect.objectContaining({ buttonTitle: 'Confirmar pánico' })]),
  );
  jest.setSystemTime(14900);
  await expect(handleLockedPanicResponse(response('confirm'))).resolves.toBe(10000);
  await handleLockedPanicResponse(response('confirm'));
  expect(triggerPanic).toHaveBeenCalledTimes(1);
});

it('reads the persisted arm after process restart and ignores malformed or unrelated responses', async () => {
  await AsyncStorage.setItem(
    'garita:locked-panic',
    JSON.stringify({ shiftId: 'shift-1', armedUntil: 15000 }),
  );
  await handleLockedPanicResponse({ actionIdentifier: 'confirm' });
  await handleLockedPanicResponse({
    ...response('confirm'),
    notification: { request: { identifier: 'another' } },
  });
  expect(triggerPanic).not.toHaveBeenCalled();
  await handleLockedPanicResponse(response('confirm'));
  expect(triggerPanic).toHaveBeenCalledTimes(1);
});

it('restores Pánico at 5 s and treats an expired confirmation as a first tap', async () => {
  await reconcilePanicNotification();
  await handleLockedPanicResponse(response('panic'));
  await jest.advanceTimersByTimeAsync(5000);
  expect(Notifications.scheduleNotificationAsync).toHaveBeenLastCalledWith(
    expect.objectContaining({
      content: expect.objectContaining({ categoryIdentifier: 'panic-ready' }),
    }),
  );
  await handleLockedPanicResponse(response('confirm'));
  expect(triggerPanic).not.toHaveBeenCalled();
});

it.each(['no-data', 'queued-close', 'confirmed-close'])(
  'dismisses and never sends for %s',
  async (kind) => {
    await reconcilePanicNotification();
    if (kind === 'no-data') getShiftData.mockResolvedValue(null as never);
    if (kind === 'queued-close')
      listPendingEvents.mockResolvedValue([
        { type: 'shift_close', payload: { shiftId: 'shift-1' } },
      ] as never);
    if (kind === 'confirmed-close') getSyncMeta.mockResolvedValue('true' as never);
    await handleLockedPanicResponse(response('panic'));
    await handleLockedPanicResponse(response('confirm'));
    await reconcilePanicNotification();
    expect(triggerPanic).not.toHaveBeenCalled();
    expect(Notifications.dismissNotificationAsync).toHaveBeenCalledWith(NOTIFICATION_ID);
  },
);

it('dismissal disables stale actions after logout even with cached running shift', async () => {
  await reconcilePanicNotification();
  await handleLockedPanicResponse(response('panic'));
  await dismissPanicNotification();
  await handleLockedPanicResponse(response('confirm'));
  expect(triggerPanic).not.toHaveBeenCalled();
});

it('does not request permission again and dismisses when it is denied', async () => {
  jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue({ granted: false } as never);
  await reconcilePanicNotification();
  expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
  expect(Notifications.dismissNotificationAsync).toHaveBeenCalled();
});

it('is a complete no-op on iOS', async () => {
  Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });
  await reconcilePanicNotification();
  await handleLockedPanicResponse(response('panic'));
  await dismissPanicNotification();
  subscribeLockedPanicResponses()();
  expect(Notifications.addNotificationResponseReceivedListener).not.toHaveBeenCalled();
  expect(createDefaultFieldRepository).not.toHaveBeenCalled();
  expect(AsyncStorage.getItem).not.toHaveBeenCalled();
  expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
});

it('routes foreground actions once, deduplicates the background copy, and removes the listener', async () => {
  await reconcilePanicNotification();
  const stop = subscribeLockedPanicResponses();
  const listener = jest.mocked(Notifications.addNotificationResponseReceivedListener).mock
    .calls[0]?.[0];
  expect(listener).toBeDefined();
  const first = {
    ...response('panic'),
    notification: { ...response('panic').notification, date: 10001 },
  };
  listener?.(first as never);
  await expect(handleLockedPanicResponse(first)).resolves.toBe(5000);
  const second = {
    ...response('confirm'),
    notification: { ...response('confirm').notification, date: 10002 },
  };
  listener?.(second as never);
  await expect(handleLockedPanicResponse(second)).resolves.toBe(10000);
  expect(triggerPanic).toHaveBeenCalledTimes(1);
  expect(JSON.parse((await AsyncStorage.getItem('garita:locked-panic')) ?? '{}')).toEqual({
    shiftId: 'shift-1',
    armedUntil: 0,
  });
  stop();
  const subscription = jest.mocked(Notifications.addNotificationResponseReceivedListener).mock
    .results[0]?.value;
  expect(subscription.remove).toHaveBeenCalledTimes(1);
});

it('ignores shift pushes, default taps and malformed payloads in the foreground listener', () => {
  const stop = subscribeLockedPanicResponses();
  const listener = jest.mocked(Notifications.addNotificationResponseReceivedListener).mock
    .calls[0]?.[0];
  listener?.({
    actionIdentifier: 'panic',
    notification: { request: { identifier: 'shift-push' } },
  } as never);
  listener?.(response('default') as never);
  listener?.({} as never);
  expect(AsyncStorage.getItem).not.toHaveBeenCalled();
  expect(triggerPanic).not.toHaveBeenCalled();
  stop();
});

it('registers the task outside components', () => {
  jest.isolateModules(() => {
    const notifications = jest.requireMock<typeof Notifications>('expo-notifications');
    const taskManager = jest.requireMock<typeof TaskManager>('expo-task-manager');
    const native = jest.requireActual<typeof ReactNative>('react-native');
    Object.defineProperty(native.Platform, 'OS', { value: 'android', configurable: true });
    jest.requireActual('./register');
    expect(taskManager.defineTask).toHaveBeenCalledWith(
      'garita-locked-panic',
      expect.any(Function),
    );
    expect(notifications.registerTaskAsync).toHaveBeenCalledWith('garita-locked-panic');
  });
});

it('una operación que falla no frena las siguientes', async () => {
  jest.mocked(Notifications.getPermissionsAsync).mockRejectedValueOnce(new Error('sin permiso'));
  await expect(reconcilePanicNotification()).rejects.toThrow('sin permiso');
  await expect(reconcilePanicNotification()).resolves.toBeUndefined();
  expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(1);
});

it('guarda el aviso de falla en el almacenamiento local', async () => {
  const setSyncMeta = jest.fn(async () => undefined);
  jest.mocked(createDefaultFieldRepository).mockResolvedValueOnce({ setSyncMeta } as never);
  await recordLockedPanicFailure();
  expect(setSyncMeta).toHaveBeenCalledWith(
    'locked_panic_error',
    'No se pudo actualizar el acceso al pánico bloqueado',
  );
});

it('si el almacenamiento falla al registrar la falla, no interrumpe nada', async () => {
  jest.mocked(createDefaultFieldRepository).mockRejectedValueOnce(new Error('bloqueada'));
  await expect(recordLockedPanicFailure()).resolves.toBeUndefined();
});

it('con el arm vigente la notificación ya ofrece confirmar y no se vuelve a publicar si sigue igual', async () => {
  await AsyncStorage.setItem(
    'garita:locked-panic',
    JSON.stringify({ shiftId: 'shift-1', armedUntil: 15000 }),
  );
  jest.mocked(Notifications.getPresentedNotificationsAsync).mockResolvedValueOnce([
    {
      request: {
        identifier: NOTIFICATION_ID,
        content: { categoryIdentifier: 'panic-confirm' },
      },
    },
  ] as never);
  await reconcilePanicNotification();
  expect(Notifications.setNotificationChannelAsync).toHaveBeenCalled();
  expect(Notifications.setNotificationCategoryAsync).toHaveBeenLastCalledWith(
    'panic-confirm',
    expect.anything(),
  );
});

it('no vuelve a publicar la notificación visible si ya está en la misma categoría', async () => {
  jest.mocked(Notifications.getPresentedNotificationsAsync).mockResolvedValueOnce([
    {
      request: {
        identifier: NOTIFICATION_ID,
        content: { categoryIdentifier: 'panic-ready' },
      },
    },
  ] as never);
  await reconcilePanicNotification();
  expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
  expect(Notifications.setNotificationChannelAsync).not.toHaveBeenCalled();
});

it('al vencer el arm vuelve a Pánico aunque nadie toque la notificación', async () => {
  await reconcilePanicNotification();
  await handleLockedPanicResponse(response('panic'));
  jest.setSystemTime(20000);
  await expireLockedPanicArm();
  expect(Notifications.setNotificationCategoryAsync).toHaveBeenLastCalledWith(
    'panic-ready',
    expect.anything(),
  );
  expect(triggerPanic).not.toHaveBeenCalled();
});

it('no vence nada si el arm sigue vigente o no hay estado guardado', async () => {
  await expireLockedPanicArm();
  expect(Notifications.setNotificationChannelAsync).not.toHaveBeenCalled();
  await AsyncStorage.setItem(
    'garita:locked-panic',
    JSON.stringify({ shiftId: 'shift-1', armedUntil: 99999 }),
  );
  await expireLockedPanicArm();
  expect(Notifications.setNotificationChannelAsync).not.toHaveBeenCalled();
});

it('en iOS no vence ni pide nada sobre la notificación', async () => {
  Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });
  try {
    await expect(expireLockedPanicArm()).resolves.toBeUndefined();
    await expect(dismissPanicNotification()).resolves.toBeUndefined();
    expect(Notifications.setNotificationChannelAsync).not.toHaveBeenCalled();
  } finally {
    Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
  }
});

it('recuerda solo las últimas respuestas ya atendidas', async () => {
  await reconcilePanicNotification();
  for (let index = 0; index < 33; index++)
    await handleLockedPanicResponse({
      ...response('panic'),
      notification: { request: { identifier: NOTIFICATION_ID }, date: 1000 + index },
    });
  // La primera respuesta ya salió de la memoria: vuelve a contar como nueva.
  await expect(
    handleLockedPanicResponse({
      ...response('panic'),
      notification: { request: { identifier: NOTIFICATION_ID }, date: 1000 },
    }),
  ).resolves.toBeGreaterThan(0);
});

it('si la alerta no se puede disparar, anota la falla y termina el aviso si el turno ya no corre', async () => {
  await reconcilePanicNotification();
  await handleLockedPanicResponse(response('panic'));
  jest.mocked(triggerPanic).mockRejectedValueOnce(new Error('sin transporte'));
  getShiftData
    .mockResolvedValueOnce({ shift: { id: 'shift-1' } } as never)
    .mockResolvedValueOnce(null as never);
  const setSyncMeta = jest.fn(async () => undefined);
  jest
    .mocked(createDefaultFieldRepository)
    .mockResolvedValue({ getShiftData, getSyncMeta, listPendingEvents, setSyncMeta } as never);

  await expect(handleLockedPanicResponse(response('confirm'))).resolves.toBe(0);

  expect(setSyncMeta).toHaveBeenCalledWith(
    'locked_panic_error',
    'No se pudo actualizar el acceso al pánico bloqueado',
  );
  expect(Notifications.dismissNotificationAsync).toHaveBeenCalledWith(NOTIFICATION_ID);
});
