import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { useFocusEffect } from 'expo-router';
import type { ShiftOfflineData } from '@garita/shared';
import { Banner, Button, Card, Text } from '@/ui';
import {
  cancelNfcRead,
  nfcAvailability,
  openNfcSettings,
  readNfcTag,
  type NfcRead,
} from '@/lib/nfc';
import { useLocationUpdates } from '@/lib/use-location-updates';
import { processScan, type ScanActionResult } from './scan-action';

export type NfcScanResult = Pick<ScanActionResult, 'status' | 'message'>;

export function NfcReader({
  shiftData,
  onQr,
  onSaved,
  onResult,
}: {
  shiftData: ShiftOfflineData;
  onQr?: () => void;
  onSaved?: () => void;
  /** Si se pasa, el resultado lo muestra quien llama en lugar de esta tarjeta. */
  onResult?: (result: NfcScanResult) => void;
}) {
  useLocationUpdates();
  const [availability, setAvailability] =
    useState<Awaited<ReturnType<typeof nfcAvailability>>>('unsupported');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const processing = useRef(false);
  const reading = useRef(false);
  const latestScan = useRef(0);
  // Por ref: la pantalla relee el turno cada pocos segundos y eso no debe reiniciar el lector.
  const latest = useRef({ shiftData, onSaved, onResult });
  useEffect(() => {
    latest.current = { shiftData, onSaved, onResult };
  }, [shiftData, onSaved, onResult]);
  const report = useCallback((result: NfcScanResult) => {
    if (latest.current.onResult) latest.current.onResult(result);
    else setMessage(result.message);
  }, []);
  const scan = useCallback(
    async (tag: NfcRead) => {
      if (!active.current || processing.current) return;
      processing.current = true;
      const scanId = ++latestScan.current;
      setBusy(true);
      try {
        const result = await processScan(
          tag.uid,
          latest.current.shiftData,
          'nfc',
          (saved) => {
            latest.current.onSaved?.();
            processing.current = false;
            if (active.current) {
              report(saved);
              setBusy(false);
            }
          },
          tag.sdmMessage,
        );
        latest.current.onSaved?.();
        if (active.current && scanId === latestScan.current) report(result);
      } catch {
        if (active.current && scanId === latestScan.current)
          report({
            status: 'error',
            message: 'No pudimos guardar la lectura. Volvé a acercar la etiqueta.',
          });
      } finally {
        if (scanId === latestScan.current) {
          processing.current = false;
          if (active.current) setBusy(false);
        }
      }
    },
    [report],
  );

  useFocusEffect(
    useCallback(() => {
      let disposed = false;
      // Serialize restart and cleanup so returning from settings cannot leave a hidden reader.
      let lifecycle = Promise.resolve();
      const refresh = () => {
        active.current = false;
        lifecycle = lifecycle
          .then(async () => {
            await cancelNfcRead();
            if (disposed || AppState.currentState !== 'active') return;
            const state = await nfcAvailability();
            if (disposed) return;
            active.current = true;
            setAvailability(state);
            if (state === 'ready' && Platform.OS === 'android')
              await readNfcTag((tag) => void scan(tag));
          })
          .catch(() => {
            if (!disposed) setMessage('No pudimos iniciar la lectura. Volvé a abrir la pantalla.');
          });
      };
      refresh();
      const subscription = AppState.addEventListener('change', refresh);
      return () => {
        disposed = true;
        active.current = false;
        subscription.remove();
        void lifecycle.then(cancelNfcRead);
      };
    }, [scan]),
  );

  const read = async () => {
    if (processing.current || reading.current) return;
    reading.current = true;
    setBusy(true);
    try {
      await scan(await readNfcTag());
    } catch {
      if (active.current) setMessage('Lectura cancelada o etiqueta no legible. Volvé a intentar.');
    } finally {
      reading.current = false;
      if (active.current) setBusy(false);
    }
  };

  const qrButton = onQr && (
    <Button
      label="Escanear código QR"
      size="lg"
      variant={
        availability === 'ready' && shiftData.checkpoints.some((point) => point.nfcUid)
          ? 'secondary'
          : 'primary'
      }
      onPress={onQr}
    />
  );
  if (availability === 'unsupported') return qrButton || null;
  // Dentro de otra pantalla alcanza con una línea: no hay nada para tocar.
  if (onResult && availability === 'ready' && Platform.OS === 'android')
    return (
      <Text variant="caption" color="mutedForeground">
        Lectura de etiquetas activa: acercá el celular al punto o usá el código QR.
      </Text>
    );
  return (
    <>
      <Card>
        {availability === 'disabled' ? (
          <>
            <Banner tone="warning">El NFC está apagado</Banner>
            <Button
              label="Abrir ajustes"
              onPress={() =>
                void openNfcSettings().catch(() => setMessage('No pudimos abrir los ajustes.'))
              }
            />
          </>
        ) : (
          <>
            <Text>
              {shiftData.checkpoints.some((point) => point.nfcUid)
                ? 'Acercá el celular a la etiqueta del punto. También podés usar el código QR.'
                : 'Podés registrar con una etiqueta o con el código QR.'}
            </Text>
            {Platform.OS === 'ios' && (
              <Button
                label="Leer etiqueta"
                size="lg"
                loading={busy}
                disabled={busy}
                onPress={() => void read()}
              />
            )}
            {Platform.OS === 'android' && <Text>Lectura de etiquetas activa</Text>}
          </>
        )}
        {!!message && (
          <Text accessibilityRole="alert" accessibilityLiveRegion="assertive">
            {message}
          </Text>
        )}
      </Card>
      {qrButton}
    </>
  );
}
