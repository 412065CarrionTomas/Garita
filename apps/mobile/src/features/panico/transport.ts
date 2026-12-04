import * as Network from 'expo-network';
import {
  PANIC_SMS_FALLBACK_SECONDS,
  panicAlertStateResponseSchema,
  type PanicAlertStateResponse,
} from '@garita/shared';
import { apiRequest } from '@/lib/api-client';
import { computeSyncBackoff } from '@/lib/cola/backoff';
import { getShiftCredentialToken } from '@/lib/cola/credential';
import { createDefaultFieldRepository, type LocalPanicAlert } from '@/lib/db/database';
import { blockPanicAfterClose, isPanicAfterLocalClose } from './running-shift';
import { sendPanicSms } from './sms/send-panic-sms';

export interface PanicTransportDependencies {
  online(): Promise<boolean>;
  send(alert: LocalPanicAlert, token: string): Promise<PanicAlertStateResponse>;
  sms(alert: LocalPanicAlert): Promise<void>;
  setTimeout(callback: () => void, ms: number): ReturnType<typeof setTimeout>;
  clearTimeout(timer: ReturnType<typeof setTimeout>): void;
}

const defaultTransport: PanicTransportDependencies = {
  online: async () => {
    try {
      const state = await Network.getNetworkStateAsync();
      return state.isConnected === true && state.isInternetReachable !== false;
    } catch {
      return false;
    }
  },
  send: (alert, token) =>
    apiRequest('POST', '/alertas-panico', panicAlertStateResponseSchema, alert.request, {
      headers: { Authorization: `Bearer ${token}` },
    }),
  sms: sendPanicSms,
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (timer) => clearTimeout(timer),
};
let transportOverrides: Partial<PanicTransportDependencies> = {};
const sending = new Map<string, Promise<void>>();
const retries = new Map<string, ReturnType<typeof setTimeout>>();
// Último intento programado por alerta: si no se puede guardar `attempts`, el backoff igual crece.
const retryAttempts = new Map<string, number>();
export function setPanicTransportForTesting(next: Partial<PanicTransportDependencies>): void {
  transportOverrides = next;
}
export function resetPanicTransportForTesting(): void {
  transportOverrides = {};
  sending.clear();
  for (const timer of retries.values()) clearTimeout(timer);
  retries.clear();
  retryAttempts.clear();
}
function transport(): PanicTransportDependencies {
  return { ...defaultTransport, ...transportOverrides };
}

export function dispatchPanicAlert(alert: LocalPanicAlert): Promise<void> {
  const id = alert.request.alertId;
  const running = sending.get(id);
  if (running) return running;
  if (alert.state || alert.blockedReason) return Promise.resolve();
  const pending = sendPanicAlert(alert).finally(() => {
    sending.delete(id);
  });
  sending.set(id, pending);
  return pending;
}

async function sendPanicAlert(alert: LocalPanicAlert): Promise<void> {
  const id = alert.request.alertId;
  const repository = await createDefaultFieldRepository();
  if (await isPanicAfterLocalClose(repository, alert)) {
    await blockPanicAfterClose(repository, alert);
    return;
  }
  const deps = transport();
  let confirmed = false;
  let smsStarted = false;
  const fallback = async () => {
    if (confirmed || smsStarted || alert.smsAttempted || alert.smsState !== 'pending') return;
    smsStarted = true;
    // The system composer may remain open indefinitely; internet retries must continue.
    void deps.sms(alert).catch(() => undefined);
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const state = await Promise.race([
      (async () => {
        if (!(await deps.online())) throw new Error('Sin conexión');
        const token = await getShiftCredentialToken();
        if (!token) throw new Error('Credencial de turno no disponible');
        return deps.send(alert, token);
      })(),
      new Promise<never>((_, reject) => {
        timer = deps.setTimeout(
          () => reject(new Error('Sin confirmación')),
          PANIC_SMS_FALLBACK_SECONDS * 1000,
        );
      }),
    ]);
    confirmed = true;
    const saved = await repository.patchPanicAlert(id, { state });
    if (saved?.betterLocation)
      void sendBetterLocation({ ...saved, state }, saved.betterLocation).catch(() => undefined);
    const retry = retries.get(id);
    if (retry) deps.clearTimeout(retry);
    retries.delete(id);
    retryAttempts.delete(id);
  } catch {
    await fallback().catch(() => undefined);
  } finally {
    if (timer !== undefined) deps.clearTimeout(timer);
    if (!confirmed && !retries.has(id)) {
      const current = (await repository.listPanicAlerts()).find(
        (item) => item.request.alertId === id,
      );
      const attempts = (current?.attempts ?? alert.attempts) + 1;
      await repository.patchPanicAlert(id, { attempts });
      scheduleRetry(id, attempts);
    }
  }
}

function scheduleRetry(id: string, attempts: number): void {
  if (retries.has(id)) return;
  const deps = transport();
  const next = Math.max(attempts, (retryAttempts.get(id) ?? 0) + 1);
  retryAttempts.set(id, next);
  retries.set(
    id,
    deps.setTimeout(
      () => {
        retries.delete(id);
        // Si la reanudación falla (p. ej. el almacenamiento), vuelve a programar el reintento.
        void resumePanicAlerts().catch(() => scheduleRetry(id, next + 1));
      },
      computeSyncBackoff(next - 1) * 1000,
    ),
  );
}

export async function resumePanicAlerts(): Promise<void> {
  const repository = await createDefaultFieldRepository();
  for (const alert of await repository.listPanicAlerts())
    if (!alert.state && !alert.blockedReason)
      void dispatchPanicAlert(alert).catch(() =>
        scheduleRetry(alert.request.alertId, alert.attempts + 1),
      );
}

export async function fetchPanicState(alertId: string): Promise<PanicAlertStateResponse> {
  const token = await getShiftCredentialToken();
  if (!token) throw new Error('Credencial de turno no disponible');
  return apiRequest(
    'GET',
    `/alertas-panico/${alertId}/estado`,
    panicAlertStateResponseSchema,
    undefined,
    { headers: { Authorization: `Bearer ${token}` } },
  );
}

export async function sendBetterLocation(
  alert: LocalPanicAlert,
  location: LocalPanicAlert['request']['location'],
): Promise<void> {
  if (
    location.status !== 'ok' ||
    location.latitude === null ||
    location.longitude === null ||
    location.accuracyMeters === null ||
    (alert.request.location.accuracyMeters !== null &&
      location.accuracyMeters >= alert.request.location.accuracyMeters)
  )
    return;
  const token = await getShiftCredentialToken();
  if (!token) return;
  const state = alert.state;
  if (!state) return;
  await apiRequest(
    'PATCH',
    `/alertas-panico/${state.alertId}/ubicacion`,
    panicAlertStateResponseSchema,
    { location },
    { headers: { Authorization: `Bearer ${token}` } },
  );
}
