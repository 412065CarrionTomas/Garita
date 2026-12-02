import { useCallback, useEffect, useState } from 'react';
import { AppState, StyleSheet, View } from 'react-native';
import { space } from '@garita/tokens';
import { Badge, Banner, Button, Card, Screen, Text } from '@/ui';
import type { PointItem, PointStatus } from '@/ui';
import { useFocusEffect, useRouter } from 'expo-router';
import { currentRoundProgress, lateStartMinutes, type ShiftOfflineData } from '@garita/shared';
import { z } from 'zod';
import { apiGet } from '@/lib/api-client';
import { getSyncSnapshot, subscribeSyncState } from '@/lib/cola';
import { createDefaultFieldRepository, type LocalCheckpointRecord } from '@/lib/db/database';
import { beginShift, finishShift } from './actions';
import { NfcReader, type NfcScanResult } from '@/features/escaneo/nfc-reader';
import { resultTone } from '@/features/escaneo/result-tone';
import { CloseShiftSheet, type ClosureRow } from './close-shift-sheet';
import { formatTime } from './format';
import { RoundSection, type RoundWindowStatus } from './round-section';
import { readClock } from '@/lib/clock/clock';
import { LockedPanicPermissionNotice } from '@/features/panico/bloqueado/permission-notice';

const shiftsSchema = z.array(
  z.looseObject({
    id: z.string(),
    status: z.string().optional(),
    startsAt: z.string(),
    endsAt: z.string(),
    site: z.looseObject({ name: z.string() }),
    assignments: z.array(z.looseObject({ startsAt: z.string() })),
    rounds: z
      .array(
        z.looseObject({
          round: z.looseObject({ name: z.string(), currentVersionId: z.string().nullable() }),
        }),
      )
      .optional(),
  }),
);
type ScheduledShift = z.infer<typeof shiftsSchema>[number];

/** Cada cuánto se recalcula la ventana activa. */
const CLOCK_MS = 15_000;
/** Cuánto queda a la vista el resultado de una lectura. */
const SCAN_RESULT_MS = 8_000;

export function ShiftScreen({ shiftId }: { shiftId: string }) {
  const router = useRouter();
  const [scheduled, setScheduled] = useState<ScheduledShift | null>(null);
  const [data, setData] = useState<ShiftOfflineData | null>(null);
  const [checkpointRecords, setCheckpointRecords] = useState<LocalCheckpointRecord[]>([]);
  const [pendingClose, setPendingClose] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [lastSyncAt, setLastSyncAt] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [closing, setClosing] = useState(false);
  const [scan, setScan] = useState<NfcScanResult | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(new Date());
  const refreshLocal = useCallback(async () => {
    try {
      const repository = await createDefaultFieldRepository();
      const saved = await repository.getShiftData();
      if (saved?.shift.id === shiftId) {
        setData(saved);
        const pending = await repository.listPendingEvents();
        const count = repository.countPendingEvents
          ? await repository.countPendingEvents()
          : pending.length;
        setPendingCount(count);
        const syncMeta = repository.getSyncMeta
          ? await repository.getSyncMeta('last_sync_at')
          : null;
        setLastSyncAt(syncMeta);
        const snapshot = await getSyncSnapshot();
        setIsSyncing(snapshot.isSyncing);
        setIsOffline(snapshot.isOffline);
        const records = (await repository.listCheckpointRecords?.(shiftId)) ?? [];
        setCheckpointRecords(records);
        setPendingClose(
          pending.some(
            (event) =>
              event.type === 'shift_close' &&
              event.payload !== null &&
              typeof event.payload === 'object' &&
              'shiftId' in event.payload &&
              event.payload.shiftId === shiftId,
          ),
        );
        return true;
      }
      setData(null);
    } catch {
      setMessage('No pudimos leer los datos guardados del turno.');
    }
    return false;
  }, [shiftId]);
  const load = useCallback(async () => {
    if (await refreshLocal()) return;
    try {
      const shifts = await apiGet('/mis-turnos', shiftsSchema);
      const found = shifts.find((shift) => shift.id === shiftId);
      setScheduled(
        found ? { ...found, startsAt: found.assignments[0]?.startsAt ?? found.startsAt } : null,
      );
    } catch {
      setMessage('No pudimos cargar este turno. Revisá tu conexión.');
    }
  }, [refreshLocal, shiftId]);
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );
  useEffect(() => {
    const updateNow = () => {
      void createDefaultFieldRepository()
        .then((repository) => readClock(repository, new Date().toISOString()))
        .then((clock) => setNow(new Date(clock.trustedAt ?? clock.deviceTime)))
        .catch(() => setNow(new Date()));
    };
    updateNow();
    const timer = setInterval(updateNow, CLOCK_MS);
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        updateNow();
        void refreshLocal();
      }
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [refreshLocal]);
  useEffect(() => {
    const unsubscribe = subscribeSyncState(() => {
      void refreshLocal();
    });
    return unsubscribe;
  }, [refreshLocal]);

  useEffect(() => {
    if (!scan) return;
    const timer = setTimeout(() => setScan(null), SCAN_RESULT_MS);
    return () => clearTimeout(timer);
  }, [scan]);

  const start = async () => {
    if (!scheduled) return;
    setBusy(true);
    setMessage('');
    try {
      const result = await beginShift(shiftId, scheduled.startsAt, scheduled.endsAt);
      if (result.status === 'permissions') router.replace('/permisos');
      else if (result.status === 'started') {
        setData(result.data);
        setMessage(result.late ? 'Turno iniciado con demora.' : 'Turno iniciado.');
      } else if (result.status === 'error') {
        // Ya está en curso en el servidor: se actualiza para ofrecer recuperarlo.
        if (result.started) await load();
        setMessage(result.message);
      }
    } catch {
      setMessage('No pudimos iniciar el turno. Volvé a intentar.');
    } finally {
      setBusy(false);
    }
  };
  /** Devuelve el error para mostrarlo en la hoja, o null si el turno se cerró. */
  const close = async (reason: string): Promise<string | null> => {
    if (!data) return null;
    try {
      const result = await finishShift(data, reason);
      if (result.status === 'error') return result.message;
      setClosing(false);
      if (result.status === 'closed') {
        setData(null);
        setMessage('Turno cerrado.');
        router.replace('/(guard)');
      } else if (result.status === 'closed_rejected') {
        // El motivo queda en el aviso de la cabecera y en Envíos.
        setData(null);
        router.replace('/(guard)');
      } else if (result.status === 'closed_pending') {
        setPendingClose(true);
        setMessage('Turno cerrado, pendiente de envío. Sincronizá cuando tengas conexión.');
      }
      return null;
    } catch {
      return 'No pudimos guardar el cierre. Volvé a intentar.';
    }
  };

  const shift = data?.shift;
  const startsAt = shift?.startsAt ?? scheduled?.startsAt;
  const endsAt = shift?.endsAt ?? scheduled?.endsAt;
  const startAllowed = scheduled ? now.getTime() <= Date.parse(scheduled.endsAt) : false;
  const early = shift ? now.getTime() < Date.parse(shift.endsAt) : false;
  const recordedMap = new Map<string, Set<string>>();
  const lateWindows = new Set<string>();
  // Registro por punto y ventana, para mostrar la hora real y si fue tarde.
  const recordOf = new Map<string, { late: boolean; at: string }>();
  for (const record of checkpointRecords) {
    if (record.serverResult === 'rejected') continue;
    for (const item of record.countedFor) {
      const key = `${item.roundId}:${item.windowIndex}`;
      let set = recordedMap.get(key);
      if (!set) {
        set = new Set<string>();
        recordedMap.set(key, set);
      }
      set.add(record.checkpointId);
      if (item.late) lateWindows.add(key);
      recordOf.set(`${key}:${record.checkpointId}`, {
        late: item.late,
        at: record.occurredAtUtc,
      });
    }
  }
  const progress = data ? currentRoundProgress(data, now.toISOString(), recordedMap) : [];
  const rejectedRecords = checkpointRecords.filter((r) => r.serverResult === 'rejected');
  const checkpointNames = new Map(
    data?.checkpoints.map((checkpoint) => [checkpoint.id, checkpoint.name]) ?? [],
  );
  const timezone = data?.shift.timezone;
  const windowStatusOf = (
    window: ShiftOfflineData['windows'][number],
    required: number,
  ): RoundWindowStatus => {
    const at = now.getTime();
    if (at < Date.parse(window.startUtc)) return 'pending';
    if (at < Date.parse(window.endUtc)) return 'current';
    const key = `${window.roundId}:${window.index}`;
    if ((recordedMap.get(key)?.size ?? 0) < required) {
      const grace =
        data?.rounds.find((round) => round.roundId === window.roundId)?.graceMinutes ?? 0;
      return at < Date.parse(window.endUtc) + grace * 60_000 ? 'overdue' : 'missed';
    }
    return lateWindows.has(key) ? 'late' : 'ontime';
  };
  const roundWindows = (roundId: string, required: number) =>
    (data?.windows ?? [])
      .filter((window) => window.roundId === roundId)
      .map((window) => ({ window, status: windowStatusOf(window, required) }));
  const nextPoint = progress
    .map((round) => round.pendingCheckpointIds[0])
    .find((id): id is string => id !== undefined);
  const activeRounds = progress.filter((round) => round.currentWindow !== null);
  const roundComplete =
    activeRounds.length > 0 &&
    activeRounds.every((round) => round.pendingCheckpointIds.length === 0);
  const closureRows: ClosureRow[] = [...(data?.windows ?? [])]
    .sort((a, b) => Date.parse(a.startUtc) - Date.parse(b.startUtc))
    .map((window) => {
      const round = data?.rounds.find((item) => item.roundId === window.roundId);
      const prefix = data && data.rounds.length > 1 && round ? `${round.name} · ` : '';
      return {
        key: `${window.roundId}:${window.index}`,
        time: formatTime(window.startUtc, timezone),
        name: `${prefix}Ventana ${window.index + 1}`,
        status: windowStatusOf(window, round?.checkpointIds.length ?? 0),
      };
    });
  // Solo las rondas con versión vigente se pueden ver en el mapa.
  const scheduledVersionIds = (scheduled?.rounds ?? []).flatMap(
    ({ round }) => round.currentVersionId ?? [],
  );
  return (
    <Screen
      scroll
      top={
        scan && (
          <Banner tone={resultTone(scan.status)} accessibilityLiveRegion="assertive">
            {scan.message}
          </Banner>
        )
      }
    >
      {!data && <Text variant="heading">Turno</Text>}
      {startsAt && endsAt && (
        <Card>
          <Text variant="title">{shift?.siteName ?? scheduled?.site.name}</Text>
          <Text>
            Horario: {formatTime(startsAt)}–{formatTime(endsAt)}
          </Text>
          {data && (
            <>
              <View style={styles.badges}>
                <Badge
                  tone={pendingClose ? 'warning' : 'neutral'}
                  variant={pendingClose ? 'solid' : 'now'}
                  label={pendingClose ? 'Cerrado, pendiente de envío' : 'En curso'}
                />
                {isOffline && <Badge tone="warning" label="Sin conexión" />}
                {isSyncing && <Badge tone="info" label="Enviando…" />}
                {pendingCount > 0 && (
                  <Badge
                    tone="warning"
                    label={
                      pendingCount === 1
                        ? '1 registro pendiente de envío'
                        : `${pendingCount} registros pendientes de envío`
                    }
                  />
                )}
              </View>
              <Text variant="caption" accessibilityRole="text" color="mutedForeground">
                {lastSyncAt
                  ? `Último envío: ${formatTime(lastSyncAt, data.shift.timezone)}`
                  : 'Todavía no se envió nada'}
              </Text>
            </>
          )}
        </Card>
      )}
      {!data && scheduled?.status === 'in_progress' && (
        <Banner tone="warning" role="text">
          {startAllowed
            ? 'Tu turno está en curso, pero faltan sus datos en este celular. Recuperalo para seguir. Si lo iniciaste en otro celular, seguí en ese.'
            : 'Tu turno está en curso, pero faltan sus datos en este celular. Contactá a tu supervisor para cerrarlo.'}
        </Banner>
      )}
      {!data && scheduled && (startAllowed || scheduled.status !== 'in_progress') && (
        <Button
          label={scheduled.status === 'in_progress' ? 'Recuperar turno' : 'Iniciar turno'}
          size="lg"
          disabled={busy || !startAllowed}
          onPress={() => void start()}
        />
      )}
      {!data &&
        scheduled?.rounds?.map(({ round }) =>
          round.currentVersionId ? (
            <Button
              key={round.currentVersionId}
              variant="outline"
              label={`Ver recorrido: ${round.name}`}
              onPress={() =>
                router.push({
                  pathname: '/recorridos',
                  params: { ids: round.currentVersionId ?? '' },
                })
              }
            />
          ) : null,
        )}
      {!data && scheduledVersionIds.length > 1 && (
        <Button
          variant="outline"
          label="Ver todos los recorridos"
          onPress={() =>
            router.push({ pathname: '/recorridos', params: { ids: scheduledVersionIds.join(',') } })
          }
        />
      )}
      {!data && !scheduled && (
        <Banner tone="warning">El turno no está disponible o ya no está asignado.</Banner>
      )}
      {data && (
        <>
          {pendingClose && <Banner tone="warning">Turno cerrado, pendiente de envío.</Banner>}
          {lateStartMinutes(data.shift.startsAt, data.serverTime.serverNowUtc) !== null && (
            <Text>
              Inicio tardío: {lateStartMinutes(data.shift.startsAt, data.serverTime.serverNowUtc)}{' '}
              minutos.
            </Text>
          )}
          {!pendingClose && (
            <>
              <LockedPanicPermissionNotice shiftId={shiftId} />
              <NfcReader shiftData={data} onSaved={refreshLocal} onResult={setScan} />
              {progress.map((round) => {
                const definition = data.rounds.find((item) => item.roundId === round.roundId);
                const ids = definition?.checkpointIds ?? [];
                const pending = new Set(round.pendingCheckpointIds);
                const windowKey = round.currentWindow
                  ? `${round.roundId}:${round.currentWindow.index}`
                  : null;
                let currentIndex = -1;
                const points: PointItem[] = ids.map((id, index) => {
                  const record = windowKey ? recordOf.get(`${windowKey}:${id}`) : undefined;
                  let status: PointStatus = 'pending';
                  if (round.currentWindow) {
                    if (!pending.has(id)) status = record?.late ? 'late' : 'done';
                    else if (currentIndex === -1) {
                      status = 'current';
                      currentIndex = index;
                    }
                  }
                  return {
                    id,
                    number: index + 1,
                    name: checkpointNames.get(id) ?? id,
                    status,
                    time: record ? formatTime(record.at, timezone) : undefined,
                  };
                });
                return (
                  <RoundSection
                    key={round.roundId}
                    name={definition?.name ?? 'Ronda'}
                    windows={roundWindows(round.roundId, ids.length)}
                    current={round.currentWindow}
                    points={points}
                    now={now}
                    timezone={timezone}
                    onOpenMap={
                      definition &&
                      (() =>
                        router.push({
                          pathname: '/recorridos',
                          params: {
                            enCurso: '1',
                            ids: definition.roundVersionId,
                            hechos: points
                              .filter((p) => p.status === 'done' || p.status === 'late')
                              .map((p) => p.id)
                              .join(','),
                            siguiente: points.find((p) => p.status === 'current')?.id ?? '',
                          },
                        }))
                    }
                  />
                );
              })}
              {roundComplete ? (
                <Banner tone="success" role="text" accessibilityLiveRegion="polite">
                  Ronda completa. Se enviará a supervisión apenas recuperes señal.
                </Banner>
              ) : (
                <Button
                  label={
                    nextPoint
                      ? `Escanear ${checkpointNames.get(nextPoint) ?? nextPoint}`
                      : 'Escanear código QR'
                  }
                  size="lg"
                  onPress={() => router.push('/escaneo')}
                />
              )}
              <Button
                label="Reportar incidente"
                variant="secondary"
                onPress={() =>
                  router.push({ pathname: '/turno/[id]/incidente', params: { id: shiftId } })
                }
              />
              {rejectedRecords.length > 0 && (
                <Banner tone="danger" title="Registros observados por el servidor">
                  {rejectedRecords.map((r) => (
                    <Text key={r.recordId} color="danger">
                      • {r.checkpointName}: {formatServerReason(r.serverReason)}
                    </Text>
                  ))}
                </Banner>
              )}
              <Button label="Cerrar turno" variant="danger" onPress={() => setClosing(true)} />
              {closing && (
                <CloseShiftSheet
                  rows={closureRows}
                  early={early}
                  onConfirm={close}
                  onClose={() => setClosing(false)}
                />
              )}
            </>
          )}
        </>
      )}
      {!!message && (
        <Text accessibilityLiveRegion="polite" accessibilityRole="alert">
          {message}
        </Text>
      )}
    </Screen>
  );
}
function formatServerReason(reason?: string | null): string {
  switch (reason) {
    case 'outdated_version':
      return 'Código QR desactualizado';
    case 'other_site':
      return 'Este punto no pertenece a tu turno';
    case 'malformed':
      return 'Código QR no válido';
    case 'signature':
      return 'Firma inválida';
    case 'tag_not_associated':
      return 'Etiqueta no asociada';
    case 'tag_replaced':
      return 'Etiqueta reemplazada';
    default:
      return reason ?? 'Rechazado';
  }
}
const styles = StyleSheet.create({
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: space[2] },
});
