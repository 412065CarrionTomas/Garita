import {
  fieldLocationSchema,
  isEarlyClose,
  SHIFT_EXECUTION_ERROR_CODES,
  type FieldLocation,
  type ShiftCredential,
  type ShiftOfflineData,
} from '@garita/shared';
import * as Network from 'expo-network';
import {
  dismissPanicNotification,
  reconcilePanicNotification,
  recordLockedPanicFailure,
} from '@/features/panico/bloqueado/notification';
import { checkFieldPermissions, type FieldPermissionState } from '@/features/permisos/permissions';
import { requestPanicSmsPermission } from '@/features/permisos/sms-permission';
import { ApiError } from '@/lib/api-client';
import { deleteShiftCredential, processSyncQueue, saveShiftCredential } from '@/lib/cola';
import { createDefaultFieldRepository } from '@/lib/db/database';
import { getCurrentLocation } from '@/lib/location';
import { readClock, saveTimeReference } from '@/lib/clock/clock';
import { closeShift, ShiftExecutionApiError, startShift } from './api';

export type ShiftActionResult =
  | { status: 'started'; data: ShiftOfflineData; late: boolean }
  | { status: 'closed' }
  | { status: 'closed_pending' }
  /** El servidor rechazó el cierre: el turno se liberó y el motivo queda en el aviso de envíos. */
  | { status: 'closed_rejected' }
  | { status: 'permissions'; permission: FieldPermissionState }
  /** `started`: el servidor ya lo tiene en curso, pero este celular no pudo guardarlo. */
  | { status: 'error'; message: string; started?: boolean };

interface ShiftActionsDependencies {
  now(): Date;
  online(): Promise<boolean>;
  permissions(): Promise<FieldPermissionState>;
  location(): Promise<FieldLocation>;
  uuid(): string;
  start(id: string, body: Parameters<typeof startShift>[1]): ReturnType<typeof startShift>;
  close?(id: string, body: Parameters<typeof closeShift>[1]): ReturnType<typeof closeShift>;
  repository(): ReturnType<typeof createDefaultFieldRepository>;
  redirectToPermissions(): void;
  saveCredential(credential: ShiftCredential): Promise<void>;
  deleteCredential?(): Promise<void>;
  triggerSync(): Promise<unknown>;
}

function uuid(): string {
  const cryptoProvider = globalThis.crypto;
  if (cryptoProvider?.randomUUID) return cryptoProvider.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (character) => {
    const random = Math.floor(Math.random() * 16);
    return (character === 'x' ? random : (random & 0x3) | 0x8).toString(16);
  });
}

async function readLocation(): Promise<FieldLocation> {
  const permission = await checkFieldPermissions();
  if (permission !== 'ok')
    return fieldLocationSchema.parse({
      status: 'disabled',
      latitude: null,
      longitude: null,
      accuracyMeters: null,
      simulation: 'unavailable',
      takenAt: null,
    });
  try {
    const location = await getCurrentLocation({ timeoutMs: 5000 });
    return fieldLocationSchema.parse({
      status: 'ok',
      latitude: location.latitude,
      longitude: location.longitude,
      accuracyMeters: location.accuracyMeters,
      simulation: location.simulation,
      takenAt: location.timestamp,
    });
  } catch {
    return fieldLocationSchema.parse({
      status: 'unverifiable',
      latitude: null,
      longitude: null,
      accuracyMeters: null,
      simulation: 'unavailable',
      takenAt: null,
    });
  }
}

const dependencies: ShiftActionsDependencies = {
  now: () => new Date(),
  online: async () => {
    try {
      const state = await Network.getNetworkStateAsync();
      return state.isConnected === true && state.isInternetReachable !== false;
    } catch {
      return false;
    }
  },
  permissions: checkFieldPermissions,
  location: readLocation,
  uuid,
  start: startShift,
  close: closeShift,
  repository: createDefaultFieldRepository,
  redirectToPermissions: () => undefined,
  saveCredential: saveShiftCredential,
  deleteCredential: deleteShiftCredential,
  triggerSync: processSyncQueue,
};

let overrides: Partial<ShiftActionsDependencies> = {};
export function setShiftActionsForTesting(next: Partial<ShiftActionsDependencies>): void {
  overrides = next;
}
function deps(): ShiftActionsDependencies {
  return { ...dependencies, ...overrides };
}
export function resetShiftActionsForTesting(): void {
  overrides = {};
}

type StartStage =
  | 'datos_locales'
  | 'reloj'
  | 'ubicacion'
  | 'servidor'
  | 'referencia_horaria'
  | 'credencial'
  | 'base_local';

const STAGE_LABELS: Partial<Record<StartStage, string>> = {
  reloj: 'leer el reloj',
  ubicacion: 'leer la ubicación',
  referencia_horaria: 'la hora del servidor',
  credencial: 'la credencial',
  base_local: 'los datos del turno',
};

/** Para diagnosticar: etapa y error, sin token ni datos personales. */
function reportStartFailure(stage: StartStage, error: unknown): void {
  // eslint-disable-next-line no-console -- la app no tiene otro registro y SQLite puede ser lo que falló
  console.warn('shift.start_failed', {
    stage,
    error: error instanceof Error ? error.name : typeof error,
    ...(error instanceof ApiError ? { status: error.status } : {}),
    ...(error instanceof Error && stage !== 'servidor' && stage !== 'credencial'
      ? { message: error.message.slice(0, 200) }
      : {}),
  });
}

/** Inicia el turno o, si ya está en curso, vuelve a bajar sus datos y su credencial. */
export async function beginShift(
  id: string,
  scheduledStart: string,
  scheduledEnd: string,
): Promise<ShiftActionResult> {
  const progress: { stage: StartStage } = { stage: 'datos_locales' };
  try {
    return await runStart(id, scheduledStart, scheduledEnd, (next) => {
      progress.stage = next;
    });
  } catch (error) {
    const { stage } = progress;
    reportStartFailure(stage, error);
    const label = STAGE_LABELS[stage];
    if (stage === 'referencia_horaria' || stage === 'credencial' || stage === 'base_local')
      return {
        status: 'error',
        started: true,
        message: `El turno se inició, pero no pudimos guardar ${label} en este celular. Tocá Recuperar turno.`,
      };
    return {
      status: 'error',
      message: label
        ? `No pudimos ${label}. Volvé a intentar.`
        : 'No pudimos leer los datos guardados en este celular. Volvé a intentar.',
    };
  }
}

async function runStart(
  id: string,
  _scheduledStart: string,
  scheduledEnd: string,
  enter: (stage: StartStage) => void,
): Promise<ShiftActionResult> {
  const d = deps();
  if (!(await d.online()))
    return { status: 'error', message: 'Necesitás conexión para iniciar el turno' };
  const permission = await d.permissions();
  if (permission !== 'ok') {
    d.redirectToPermissions();
    return { status: 'permissions', permission };
  }
  // The phone keeps one credential: starting another shift would orphan the previous queue.
  const repository = await d.repository();
  const previous = await repository.getShiftData();
  if (
    previous &&
    previous.shift.id !== id &&
    ((await repository.countPendingEvents()) > 0 ||
      (await repository.listIncidentPhotos()).length > 0)
  ) {
    void d.triggerSync();
    return {
      status: 'error',
      message:
        'Todavía hay registros del turno anterior sin enviar. Esperá a que se envíen e intentá de nuevo',
    };
  }
  const now = d.now();
  if (now.getTime() > Date.parse(scheduledEnd))
    return {
      status: 'error',
      message: 'Todavía no podés iniciar este turno o el turno ya terminó',
    };
  enter('reloj');
  const clock = await readClock(repository, now.toISOString());
  enter('ubicacion');
  const location = await d.location();
  enter('servidor');
  const result = await d
    .start(id, { clock, eventId: d.uuid(), occurredAtDevice: now.toISOString(), location })
    .catch(async (error: unknown) => {
      if (error instanceof ShiftExecutionApiError) {
        const messages: Record<string, string> = {
          [SHIFT_EXECUTION_ERROR_CODES.reassigned]:
            'Tu turno fue reasignado. Consultá a tu supervisor',
          [SHIFT_EXECUTION_ERROR_CODES.outsideStartMargin]: error.allowedStart
            ? `Podés iniciarlo desde las ${new Date(error.allowedStart.startFrom).toLocaleTimeString('es-AR', { timeZone: error.allowedStart.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}`
            : 'Todavía no podés iniciar este turno o el turno ya terminó',
          [SHIFT_EXECUTION_ERROR_CODES.anotherInProgress]: 'Ya tenés otro turno en curso',
          [SHIFT_EXECUTION_ERROR_CODES.invitationPending]:
            'Tu invitación está pendiente. Consultá a tu supervisor',
          [SHIFT_EXECUTION_ERROR_CODES.notStartable]: 'Este turno ya no se puede iniciar',
        };
        return { status: 'error' as const, message: messages[error.code ?? ''] ?? error.message };
      }
      reportStartFailure('servidor', error);
      // Mismo criterio que la cola: red o 5xx es no llegar al servidor; una respuesta ilegible no.
      if (!(error instanceof ApiError) || (error.status ?? 0) >= 500)
        return {
          status: 'error' as const,
          // Con señal, lo que falla es llegar al servidor: decir "sin conexión" confunde.
          message: (await d.online())
            ? 'Hay señal, pero no se pudo conectar con el servidor de Garita. Volvé a intentar; si sigue, avisale a tu supervisor'
            : 'Necesitás conexión para iniciar el turno',
        };
      return {
        status: 'error' as const,
        message: 'No pudimos iniciar el turno. Volvé a intentar.',
      };
    });
  if (result.status === 'error') return result;
  enter('referencia_horaria');
  if (result.serverTime) await saveTimeReference(repository, result.serverTime);
  enter('credencial');
  if ('credential' in result && result.credential) {
    await d.saveCredential(result.credential);
  }
  enter('base_local');
  await repository.saveShiftData(result.data);
  await reconcilePanicNotification().catch(recordLockedPanicFailure);
  void d
    .repository()
    .then((repository) => requestPanicSmsPermission(repository, id))
    .catch(() => undefined);
  return { status: 'started', data: result.data, late: result.lateStartMinutes !== null };
}

export async function finishShift(
  data: ShiftOfflineData,
  reason: string,
): Promise<ShiftActionResult> {
  const d = deps();
  const now = d.now();
  const repository = await d.repository();
  const clock = await readClock(repository, now.toISOString());
  const early = isEarlyClose(data.shift.endsAt, clock.trustedAt ?? now.toISOString());
  const trimmedReason = reason.trim();
  if (early && trimmedReason.length < 3)
    return { status: 'error', message: 'Indicá un motivo de al menos 3 caracteres' };
  const eventId = d.uuid();
  const location = await d.location();
  const occurredAtDevice = now.toISOString();
  await repository.addPendingEvent({
    id: eventId,
    type: 'shift_close',
    payload: {
      shiftId: data.shift.id,
      clock,
      eventId,
      occurredAtDevice,
      location,
      ...(early ? { reason: trimmedReason } : {}),
    },
    occurredAtDevice,
    createdAt: new Date().toISOString(),
  });
  await dismissPanicNotification().catch(recordLockedPanicFailure);
  if (!(await d.online())) return { status: 'closed_pending' };
  try {
    await d.triggerSync();
  } catch {
    return { status: 'closed_pending' };
  }
  if (await repository.isPendingEventConfirmed(eventId)) return { status: 'closed' };
  // Rechazado: no queda nada por enviar y la cola ya liberó el turno con su aviso.
  const rejectReason = await repository.getPendingEventRejectReason(eventId);
  return rejectReason ? { status: 'closed_rejected' } : { status: 'closed_pending' };
}
