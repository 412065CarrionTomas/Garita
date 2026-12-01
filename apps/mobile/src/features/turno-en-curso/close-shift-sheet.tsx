import { useRef, useState } from 'react';
import { KeyboardAvoidingView, Modal, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { radius, space } from '@garita/tokens';
import { Badge, Banner, Button, Input, Text, useTheme } from '@/ui';
import type { RoundWindowStatus } from './round-section';

const WINDOW_STAMPS = {
  ontime: { tone: 'neutral', label: 'A tiempo', variant: 'solid' },
  late: { tone: 'warning', label: 'Tarde', variant: 'solid' },
  overdue: { tone: 'warning', label: 'Atrasada', variant: 'solid' },
  missed: { tone: 'danger', label: 'No realizada', variant: 'solid' },
  current: { tone: 'neutral', label: 'En curso', variant: 'now' },
  pending: { tone: 'neutral', label: 'Pendiente', variant: 'dashed' },
} as const satisfies Record<
  RoundWindowStatus,
  { tone: 'neutral' | 'warning' | 'danger'; label: string; variant: 'solid' | 'dashed' | 'now' }
>;

export interface ClosureRow {
  key: string;
  time: string;
  name: string;
  status: RoundWindowStatus;
}

/** Resumen y confirmación del cierre. Se monta al abrirse: cada vez empieza sin motivo. */
export function CloseShiftSheet({
  rows,
  early,
  onConfirm,
  onClose,
}: {
  rows: ClosureRow[];
  early: boolean;
  /** Devuelve el error a mostrar, o null si el turno se cerró. */
  onConfirm: (reason: string) => Promise<string | null>;
  onClose: () => void;
}) {
  const { colors } = useTheme();
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // `busy` recién bloquea al volver a dibujar: dos toques seguidos pasarían.
  const sending = useRef(false);
  const missingReason = early && reason.trim().length < 3;
  const complete = rows.filter(({ status }) => status === 'ontime' || status === 'late').length;
  const dismiss = () => {
    if (!busy) onClose();
  };
  const confirm = async () => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError('');
    const failure = await onConfirm(early ? reason : '');
    // Si se cerró, la pantalla ya sacó la hoja.
    if (failure === null) return;
    setError(failure);
    setBusy(false);
    sending.current = false;
  };
  return (
    <Modal visible transparent animationType="slide" onRequestClose={dismiss}>
      <KeyboardAvoidingView style={styles.backdrop} behavior="padding">
        <View
          style={[StyleSheet.absoluteFill, styles.scrim, { backgroundColor: colors.foreground }]}
        />
        <SafeAreaView
          edges={['bottom']}
          accessibilityViewIsModal
          style={[styles.sheet, { backgroundColor: colors.card, borderColor: colors.foreground }]}
        >
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
            <Text variant="title">Cerrar turno</Text>
            <Text color="mutedForeground">
              {`${complete} de ${rows.length} ventanas completas`}
            </Text>
            <View>
              {rows.map(({ key, time, name, status }) => {
                const stamp = WINDOW_STAMPS[status];
                return (
                  <View
                    key={key}
                    accessible
                    accessibilityLabel={`${time}, ${name}, ${stamp.label}`}
                    style={[styles.row, { borderColor: colors.border }]}
                  >
                    <Text variant="numeral">{time}</Text>
                    <Text style={styles.name}>{name}</Text>
                    <View>
                      <Badge {...stamp} />
                    </View>
                  </View>
                );
              })}
            </View>
            {early && (
              <Input
                label="Motivo del cierre anticipado"
                accessibilityLabel="Motivo del cierre anticipado"
                value={reason}
                onChangeText={setReason}
                multiline
              />
            )}
            {missingReason && (
              <Text color="mutedForeground">
                Todavía no es la hora de fin: indicá un motivo de al menos 3 caracteres.
              </Text>
            )}
            {!!error && <Banner tone="danger">{error}</Banner>}
            <Button
              label="Confirmar cierre"
              variant="danger"
              size="lg"
              loading={busy}
              disabled={busy || missingReason}
              onPress={() => void confirm()}
            />
            <Button label="Volver" variant="ghost" disabled={busy} onPress={dismiss} />
          </ScrollView>
        </SafeAreaView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end' },
  scrim: { opacity: 0.4 },
  sheet: {
    maxHeight: '90%',
    borderTopWidth: 1.5,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
  },
  content: { padding: space[5], gap: space[3] },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[3],
    borderBottomWidth: 1,
    paddingVertical: space[2],
  },
  name: { flex: 1 },
});
