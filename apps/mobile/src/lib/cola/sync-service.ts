import { AppState, type AppStateStatus } from 'react-native';
import * as Network from 'expo-network';
import { z } from 'zod';
import {
  computeSyncedUntil,
  checkpointRecordResponseSchema,
  checkpointRecordRequestSchema,
  CONNECTION_NOTICE_INTERVAL_SECONDS,
  SYNC_BATCH_MAX_EVENTS,
  SYNC_ERROR_CODES,
  syncEventId,
  type ConnectionNoticeRequest,
  type ConnectionNoticeResponse,
  type SyncBatchRequest,
  type SyncBatchResponse,
} from '@garita/shared';
import {
  createDefaultFieldRepository,
  applyCheckpointRecordResponse,
  type FieldRepository,
  type LocalPanicAlert,
} from '@/lib/db/database';
import { prepareEventClocks, saveTimeReference } from '@/lib/clock/clock';
import { ApiError, apiGet } from '@/lib/api-client';
import { sendConnectionNotice, sendSyncBatch } from './api';
import { computeSyncBackoff } from './backoff';
import { deleteShiftCredential, readShiftCredentialToken } from './credential';
import { sendableEvents } from './held-events';
import { processIncidentPhotos } from '@/lib/fotos/photo-queue';
import { dispatchPanicAlert } from '@/features/panico/transport';
import { blockPanicAfterClose, isPanicAfterLocalClose } from '@/features/panico/running-shift';

export interface SyncStateSnapshot {
  isSyncing: boolean;
  isOffline: boolean;
  /** Hay señal pero el servidor no respondió el último envío (caído, inalcanzable o 5xx). */
  serverUnreachable: boolean;
  pendingCount: number;
  lastSyncAt: string | null;
  /** Aviso al vigilador cuando el servidor dio por terminado o rechazó el turno del celular. */
  notice: string | null;
}

export interface SyncServiceDependencies {
  now(): Date;
  online(): Promise<boolean>;
  appState(): AppStateStatus;
  repository(): Promise<FieldRepository>;
  sendBatch(request: SyncBatchRequest, token?: string | null): Promise<SyncBatchResponse>;
  sendNotice(
    request: ConnectionNoticeRequest,
    token?: string | null,
  ): Promise<ConnectionNoticeResponse>;
  getCredentialToken(): Promise<string | null>;
  deleteCredential(): Promise<void>;
  /** Estado del turno en el servidor; 403/404 si ya no es del vigilador. */
  fetchShiftStatus(shiftId: string): Promise<string>;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(id: unknown): void;
}

const defaultDependencies: SyncServiceDependencies = {
  now: () => new Date(),
  online: async () => {
    try {
      const state = await Network.getNetworkStateAsync();
      return state.isConnected === true && state.isInternetReachable !== false;
    } catch {
      return false;
    }
  },
  appState: () => AppState.currentState,
  repository: createDefaultFieldRepository,
  sendBatch: sendSyncBatch,
  sendNotice: sendConnectionNotice,
  getCredentialToken: readShiftCredentialToken,
  deleteCredential: deleteShiftCredential,
  fetchShiftStatus: async (shiftId) =>
    (await apiGet(`/turnos/${encodeURIComponent(shiftId)}`, shiftStatusSchema)).status,
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (id) => clearInterval(id as ReturnType<typeof setInterval>),
};

let overrides: Partial<SyncServiceDependencies> = {};

export function setSyncServiceForTesting(next: Partial<SyncServiceDependencies>): void {
  overrides = next;
}

export function resetSyncServiceForTesting(): void {
  overrides = {};
  isSyncing = false;
  syncAgain = false;
  isOffline = false;
  serverUnreachable = false;
  lastReconcileAt = 0;
  consecutiveFailures = 0;
  retryTimerId = null;
  noticeTimerId = null;
  listeners.clear();
}

function deps(): SyncServiceDependencies {
  return { ...defaultDependencies, ...overrides };
}

// In-memory state
let isSyncing = false;
/** Pidieron sincronizar durante un envío: lo nuevo puede no haber entrado en ese lote. */
let syncAgain = false;
let isOffline = false;
let serverUnreachable = false;
let lastReconcileAt = 0;
let consecutiveFailures = 0;
let retryTimerId: unknown = null;
let noticeTimerId: unknown = null;
let networkSubscribed = false;
let appStateSubscribed = false;
const listeners = new Set<() => void>();

export function notifySyncState(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Ignore listener error
    }
  }
}

export function subscribeSyncState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function getSyncSnapshot(): Promise<SyncStateSnapshot> {
  const d = deps();
  try {
    const repo = await d.repository();
    const pendingCount = repo.countPendingEvents
      ? await repo.countPendingEvents()
      : ((await repo.listPendingEvents?.())?.length ?? 0);
    const lastSyncAt = repo.getSyncMeta ? await repo.getSyncMeta('last_sync_at') : null;
    const notice = repo.getSyncMeta ? await repo.getSyncMeta(NOTICE_KEY) : null;
    return {
      isSyncing,
      isOffline,
      serverUnreachable,
      pendingCount,
      lastSyncAt,
      notice: notice || null,
    };
  } catch {
    return {
      isSyncing,
      isOffline,
      serverUnreachable,
      pendingCount: 0,
      lastSyncAt: null,
      notice: null,
    };
  }
}

export async function dismissSyncNotice(): Promise<void> {
  await (await deps().repository()).setSyncMeta(NOTICE_KEY, '');
  notifySyncState();
}

const NOTICE_KEY = 'sync_notice';
const shiftStatusSchema = z.object({ status: z.string() });
/** La reconciliación consulta al servidor; cada lectura dispara una sincronización. */
const RECONCILE_INTERVAL_MS = 60_000;

/**
 * Solo una respuesta JSON de la API de Garita decide algo: un 403/404 en HTML puede venir de un
 * portal cautivo o un proxy, y borrar el turno por eso perdería registros válidos.
 */
function garitaCode(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  const payload = error.payload;
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return null;
  return 'code' in payload && typeof payload.code === 'string' ? payload.code : '';
}

/** El turno o su credencial ya no valen en el servidor: reintentar no lo arregla. */
function isShiftRejection(error: unknown): error is ApiError {
  const code = garitaCode(error);
  const status = error instanceof ApiError ? error.status : undefined;
  return (
    (status === 401 && code === SYNC_ERROR_CODES.invalidCredential) ||
    // Sin constante compartida: la API lo lanza literal en sync-batch.service.ts.
    (status === 409 && code === 'SHIFT_ID_MISMATCH')
  );
}

/** El lote es inválido (lo rechazó la API o ni siquiera pasa el esquema local). */
function isBatchRejection(error: unknown): boolean {
  if (error instanceof z.ZodError) return true;
  const status = error instanceof ApiError ? error.status : undefined;
  return (status === 400 || status === 422) && garitaCode(error) !== null;
}

/** Libera el turno del celular: datos, credencial y cualquier reintento pendiente. */
async function clearLocalShift(repo: FieldRepository, d: SyncServiceDependencies): Promise<void> {
  await repo.clearShiftData();
  await d.deleteCredential();
  await repo.setSyncMeta('shift_closed_done', 'false');
  if (retryTimerId !== null) {
    d.clearTimeout(retryTimerId);
    retryTimerId = null;
  }
  consecutiveFailures = 0;
}

/**
 * El servidor ya no reconoce el turno: lo pendiente queda en el celular marcado como rechazado
 * (para diagnóstico) y se libera el turno para no bloquear el siguiente. Devuelve cuántos
 * registros quedaron sin enviar.
 */
async function abandonShift(
  repo: FieldRepository,
  d: SyncServiceDependencies,
  notice: string,
): Promise<number> {
  const pending = await repo.listPendingEvents();
  for (const event of pending) await repo.markPendingEventRejected(event.id, notice);
  // shortcut: el archivo de la foto queda en el celular sin referencia; borrarlo si ocupa espacio.
  for (const photo of await repo.listIncidentPhotos())
    await repo.removeIncidentPhoto(photo.photoId);
  await clearLocalShift(repo, d);
  await repo.setSyncMeta(NOTICE_KEY, notice);
  return pending.length;
}

/** Un evento que el servidor no va a aceptar: queda guardado con el motivo y no frena al resto. */
async function rejectEvent(
  repo: FieldRepository,
  event: { id: string; type: string },
  message: string,
): Promise<void> {
  await repo.markPendingEventRejected(event.id, message);
  if (event.type === 'checkpoint_record')
    await repo.updateCheckpointRecordServerResult(event.id, 'rejected', message);
  if (event.type === 'shift_close') await closeRejected(repo, message);
  else
    await repo.setSyncMeta(
      NOTICE_KEY,
      `El servidor rechazó un registro (${message}). Quedó guardado en el celular; avisale a tu supervisor.`,
    );
}

const SHIFT_ENDED: Record<string, string> = {
  closed: 'El turno ya figura cerrado en el servidor.',
  auto_closed: 'El turno se cerró automáticamente en el servidor.',
  cancelled: 'El turno fue cancelado.',
  cancelled_by_suspension: 'El turno fue cancelado por la suspensión de la cuenta.',
};

/**
 * Con la cola vacía, el turno del celular se compara con el del servidor: si allá ya no está en
 * curso o no es del vigilador, se libera. Un error de red no decide nada.
 */
async function reconcileShift(
  repo: FieldRepository,
  d: SyncServiceDependencies,
  shiftId: string,
): Promise<void> {
  // Las fotos todavía pueden subir a un turno ya cerrado: se espera a que terminen, sin gastar
  // la ventana de un minuto.
  if ((await repo.listIncidentPhotos()).length > 0) return;
  const now = d.now().getTime();
  if (now - lastReconcileAt < RECONCILE_INTERVAL_MS) return;
  lastReconcileAt = now;
  let notice: string;
  try {
    const status = await d.fetchShiftStatus(shiftId);
    if (status === 'in_progress') return;
    notice = SHIFT_ENDED[status] ?? 'El turno ya no está en curso en el servidor.';
  } catch (error) {
    const status = error instanceof ApiError ? error.status : undefined;
    if ((status !== 403 && status !== 404) || garitaCode(error) === null) return;
    notice = 'El turno ya no está asignado a vos.';
  }
  // Mientras esperaba la respuesta pudo entrar una lectura, un incidente o el cierre: el
  // servidor los acepta aun con el turno cerrado, así que se envían antes de liberar nada.
  if (
    (await repo.countPendingEvents()) > 0 ||
    (await repo.listIncidentPhotos()).length > 0 ||
    (await repo.getSyncMeta('shift_closed_done')) === 'true'
  ) {
    lastReconcileAt = 0;
    return;
  }
  await abandonShift(repo, d, notice);
}

function shiftRejectedNotice(message: string): string {
  return `El servidor ya no acepta los registros de este turno (${message}). Quedaron guardados en el celular; avisale a tu supervisor.`;
}

async function closeRejected(repo: FieldRepository, message: string): Promise<void> {
  // El cierre no se reintenta: el turno se libera igual que con un cierre confirmado.
  await repo.setSyncMeta('shift_closed_done', 'true');
  await repo.setSyncMeta(
    NOTICE_KEY,
    `El servidor rechazó el cierre del turno (${message}). Avisale a tu supervisor.`,
  );
}

/**
 * Extensibility point for HU-21 (panic alert):
 * Urgent events bypass normal queue waiting and are sent immediately.
 */
export async function sendUrgentEvent(event: LocalPanicAlert): Promise<void> {
  await dispatchPanicAlert(event);
}

/**
 * Primary sync function: drains the pending queue in batches of up to SYNC_BATCH_MAX_EVENTS (100).
 * Handles network failures with exponential backoff (no attempt limit, CA11),
 * updates local checkpoint_records, ignores rejected events for subsequent batches (recording reason),
 * and cleans up shift data/credentials when shift_close completes and queue is empty.
 */
export async function processSyncQueue(): Promise<{
  processed: number;
  batchesSent: number;
  success: boolean;
  /** Registros que el servidor no va a aceptar: quedan en el celular con el motivo. */
  rejected: number;
}> {
  if (isSyncing) {
    syncAgain = true;
    return { processed: 0, batchesSent: 0, success: false, rejected: 0 };
  }

  const d = deps();
  const online = await d.online();
  if (!online) {
    isOffline = true;
    notifySyncState();
    return { processed: 0, batchesSent: 0, success: false, rejected: 0 };
  }

  isOffline = false;
  isSyncing = true;
  notifySyncState();

  let totalProcessed = 0;
  let batchesSent = 0;
  let overallSuccess = true;
  let rejected = 0;
  // Si el servidor rechaza un lote entero, se reenvía de a uno para no perder los válidos.
  let batchLimit = SYNC_BATCH_MAX_EVENTS;

  try {
    const repo = await d.repository();

    while (true) {
      const pendingPanics = (await repo.listPanicAlerts()).filter(
        (alert) => !alert.state && !alert.blockedReason,
      );
      for (const alert of pendingPanics) {
        if (await isPanicAfterLocalClose(repo, alert)) await blockPanicAfterClose(repo, alert);
        else await sendUrgentEvent(alert);
      }
      if ((await repo.listPanicAlerts()).some((alert) => !alert.state && !alert.blockedReason)) {
        scheduleRetry(computeSyncBackoff(consecutiveFailures++));
        overallSuccess = false;
        break;
      }
      // Re-verify network connection before each batch
      if (!(await d.online())) {
        isOffline = true;
        overallSuccess = false;
        break;
      }

      // Read pending events in order (occurredAtDevice / createdAt)
      const allPending = sendableEvents(
        await repo.listPendingEvents({ limit: SYNC_BATCH_MAX_EVENTS }),
      );
      // Photo bytes use their own queue; incident metadata travels through batch sync.
      const syncableEvents = allPending.filter(
        (e) => e.type === 'checkpoint_record' || e.type === 'shift_close' || e.type === 'incident',
      );

      if (syncableEvents.length === 0) {
        // Check if there was a closed shift whose queue is now completely empty
        const shiftData = await repo.getShiftData();
        const pendingCount = await repo.countPendingEvents();
        if (shiftData && pendingCount === 0) {
          // If all events are sent, check if shift was closed locally
          // (i.e. shift_close was sent or shift marked closed)
          const allEvents = await repo.listPendingEvents({ limit: 1 });
          if (allEvents.length === 0) {
            // Check if shift close was sent in the past
            // If shift_close was processed, we clear shift data and credentials
            const wasShiftClosed = await repo.getSyncMeta('shift_closed_done');
            if (wasShiftClosed === 'true' && (await repo.listIncidentPhotos()).length === 0) {
              await clearLocalShift(repo, d);
            } else if (wasShiftClosed !== 'true') {
              await reconcileShift(repo, d, shiftData.shift.id);
            }
          }
        }
        break;
      }

      // Take batch of at most SYNC_BATCH_MAX_EVENTS (100)
      let batchSlice;
      try {
        batchSlice = await prepareEventClocks(repo, syncableEvents.slice(0, batchLimit));
      } catch {
        scheduleRetry(computeSyncBackoff(consecutiveFailures++));
        overallSuccess = false;
        break;
      }
      if (batchSlice.length === 0) {
        scheduleRetry(computeSyncBackoff(consecutiveFailures++));
        overallSuccess = false;
        break;
      }
      const totalPending = await repo.countPendingEvents();
      const remainingCount = Math.max(0, totalPending - batchSlice.length);

      // Extract shiftId from current shift or payload
      const shiftData = await repo.getShiftData();
      let shiftId = shiftData?.shift.id;
      const firstEvent = batchSlice[0];
      if (!shiftId && firstEvent) {
        const payload = firstEvent.payload as { shiftId?: string };
        shiftId = payload?.shiftId ?? '';
      }

      const previousSyncedUntil = await repo.getSyncMeta('synced_until');

      const batchRequest: SyncBatchRequest = {
        shiftId: shiftId ?? '',
        events: batchSlice.map((e) => ({
          type: e.type as 'checkpoint_record' | 'shift_close' | 'incident',
          payload: e.payload as never,
        })),
        pendingCount: remainingCount,
        syncedUntil: previousSyncedUntil,
      };

      let credentialToken: string | null;
      try {
        credentialToken = await d.getCredentialToken();
      } catch {
        // Almacenamiento seguro bloqueado (p. ej. pantalla bloqueada): se reintenta.
        scheduleRetry(computeSyncBackoff(consecutiveFailures++));
        overallSuccess = false;
        break;
      }
      if (!credentialToken) {
        // Sin credencial el servidor nunca acepta el lote; tampoco se manda el token de Firebase.
        rejected += await abandonShift(
          repo,
          d,
          shiftRejectedNotice('falta la credencial del turno en el celular'),
        );
        serverUnreachable = false;
        break;
      }
      let response: SyncBatchResponse;

      try {
        response = await d.sendBatch(batchRequest, credentialToken);
      } catch (error) {
        if (isShiftRejection(error)) {
          rejected += await abandonShift(repo, d, shiftRejectedNotice(error.message));
          serverUnreachable = false;
          break;
        }
        if (isBatchRejection(error)) {
          serverUnreachable = false;
          if (batchSlice.length > 1) {
            batchLimit = 1;
            continue;
          }
          const message =
            error instanceof ApiError ? error.message : 'el registro no tiene un formato válido';
          for (const event of batchSlice) await rejectEvent(repo, event, message);
          rejected += batchSlice.length;
          batchLimit = SYNC_BATCH_MAX_EVENTS;
          // El servidor respondió: un reintento por un error anterior ya no hace falta.
          consecutiveFailures = 0;
          if (retryTimerId !== null) {
            d.clearTimeout(retryTimerId);
            retryTimerId = null;
          }
          continue;
        }
        const status = error instanceof ApiError ? error.status : undefined;
        // Red, 5xx o respuesta ilegible: se reintenta sin marcar nada (CA11).
        serverUnreachable = !(error instanceof ApiError) || (status ?? 0) >= 500;
        const waitSeconds = computeSyncBackoff(consecutiveFailures);
        consecutiveFailures++;
        scheduleRetry(waitSeconds);
        overallSuccess = false;
        break;
      }

      // Success for this batch
      if (response.serverTime) await saveTimeReference(repo, response.serverTime);
      consecutiveFailures = 0;
      serverUnreachable = false;
      if (retryTimerId !== null) {
        d.clearTimeout(retryTimerId);
        retryTimerId = null;
      }

      batchesSent++;
      totalProcessed += batchSlice.length;

      const receivedEventIds = new Set<string>();
      // Una sola lectura por lote: releer la tabla por evento vuelve cuadrático el envío.
      const knownRecords = response.results.some((result) => result.status === 'accepted')
        ? await repo.listCheckpointRecords()
        : [];

      for (const result of response.results) {
        const matchingEvent = batchSlice.find(
          (e) => syncEventId(e as never) === result.eventId || e.id === result.eventId,
        );

        if (result.status === 'accepted') {
          receivedEventIds.add(result.eventId);
          if (matchingEvent?.type === 'shift_close') {
            await repo.setSyncMeta('shift_closed_done', 'true');
          }
          if (
            matchingEvent?.type === 'checkpoint_record' &&
            'outcome' in result &&
            result.outcome
          ) {
            await applyCheckpointRecordResponse(
              repo,
              checkpointRecordRequestSchema.parse(matchingEvent.payload),
              checkpointRecordResponseSchema.parse(result.outcome),
              knownRecords,
            );
          }
          await repo.markPendingEventSent(result.eventId);
        } else if (result.status === 'duplicate') {
          receivedEventIds.add(result.eventId);
          await repo.markPendingEventSent(result.eventId);
          if (matchingEvent?.type === 'shift_close') {
            await repo.setSyncMeta('shift_closed_done', 'true');
          }
          if (matchingEvent?.type === 'checkpoint_record')
            await repo.updateCheckpointRecordServerResult(result.eventId, 'recorded');
        } else if (result.status === 'rejected') {
          receivedEventIds.add(result.eventId);
          rejected++;
          // Keep on phone for diagnosis, record reason, and continue with the rest
          await repo.markPendingEventRejected(result.eventId, result.reason);
          if (matchingEvent?.type === 'shift_close') await closeRejected(repo, result.message);
          if (matchingEvent?.type === 'checkpoint_record')
            await repo.updateCheckpointRecordServerResult(
              result.eventId,
              'rejected',
              result.reason,
            );
        }
      }

      // Update syncedUntil (CA7)
      const receivedInOrder = batchSlice
        .filter((event) => receivedEventIds.has(syncEventId(event as never) ?? event.id))
        .map((event) => ({
          occurredAtDevice: event.occurredAtDevice,
          clock: batchRequest.events.find((item) => syncEventId(item) === event.id)?.payload.clock,
        }));
      const nextSyncedUntil = computeSyncedUntil(receivedInOrder, previousSyncedUntil);
      if (nextSyncedUntil) {
        await repo.setSyncMeta('synced_until', nextSyncedUntil);
      }

      // Update last successful sync timestamp
      await repo.setSyncMeta('last_sync_at', d.now().toISOString());

      // If a shift close was confirmed and queue is now empty, clear shift and credential
      const remainingTotal = await repo.countPendingEvents();
      const isShiftClosed = (await repo.getSyncMeta('shift_closed_done')) === 'true';
      if (isShiftClosed && remainingTotal === 0 && (await repo.listIncidentPhotos()).length === 0) {
        await clearLocalShift(repo, d);
      }

      notifySyncState();

      // If no more events remain for the next batch, break out
      if (remainingCount === 0) {
        break;
      }
    }
  } finally {
    isSyncing = false;
    notifySyncState();
    // Si falló el envío, ya quedó programado el reintento con su espera.
    if (syncAgain && overallSuccess) scheduleRetry(0);
    syncAgain = false;
  }

  void processIncidentPhotos();

  return { processed: totalProcessed, batchesSent, success: overallSuccess, rejected };
}

/** Sin nadie que espere el resultado: un error inesperado se reintenta con espera creciente. */
function syncInBackground(): void {
  processSyncQueue().catch(() => scheduleRetry(computeSyncBackoff(consecutiveFailures++)));
}

export function scheduleSyncRetry(): void {
  notifySyncState();
  scheduleRetry(0);
}

function scheduleRetry(seconds: number): void {
  const d = deps();
  if (retryTimerId !== null) {
    d.clearTimeout(retryTimerId);
  }
  retryTimerId = d.setTimeout(() => {
    retryTimerId = null;
    syncInBackground();
  }, seconds * 1000);
}

/**
 * Sends a connection notice if a shift is in progress, device is online,
 * and app is in foreground (CA5). Failures are silently ignored.
 */
export async function sendConnectionNoticeIfNeeded(): Promise<boolean> {
  const d = deps();

  // App must be in foreground
  if (d.appState() !== 'active') {
    return false;
  }

  // Must be online
  if (!(await d.online())) {
    isOffline = true;
    notifySyncState();
    return false;
  }

  const repo = await d.repository();
  const shiftData = await repo.getShiftData();
  if (!shiftData) {
    // No shift in progress: do not send notice
    return false;
  }

  const pendingCount = await repo.countPendingEvents();
  const syncedUntil = await repo.getSyncMeta('synced_until');
  // Ahora la lectura puede fallar (almacenamiento bloqueado): el aviso se reintenta en el próximo ciclo.
  const credentialToken = await d.getCredentialToken().catch(() => null);
  if (!credentialToken) return false;

  try {
    await d.sendNotice(
      {
        shiftId: shiftData.shift.id,
        sentAtDevice: d.now().toISOString(),
        pendingCount,
        syncedUntil,
      },
      credentialToken,
    );
    return true;
  } catch {
    // Silently ignore failures; will retry on next cycle (CA5)
    return false;
  }
}

/**
 * Starts background sync triggers:
 * 1. Network listener
 * 2. AppState listener
 * 3. Connection notice interval (every CONNECTION_NOTICE_INTERVAL_SECONDS)
 */
export function initSyncService(): () => void {
  const d = deps();

  if (!networkSubscribed) {
    networkSubscribed = true;
    Network.addNetworkStateListener((state) => {
      if (state.isConnected && state.isInternetReachable !== false) {
        isOffline = false;
        notifySyncState();
        syncInBackground();
      } else {
        isOffline = true;
        notifySyncState();
      }
    });
  }

  if (!appStateSubscribed) {
    appStateSubscribed = true;
    AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        syncInBackground();
        void sendConnectionNoticeIfNeeded();
      }
    });
  }

  if (noticeTimerId === null) {
    noticeTimerId = d.setInterval(() => {
      void sendConnectionNoticeIfNeeded();
    }, CONNECTION_NOTICE_INTERVAL_SECONDS * 1000);
  }

  return () => {
    if (noticeTimerId !== null) {
      d.clearInterval(noticeTimerId);
      noticeTimerId = null;
    }
  };
}
