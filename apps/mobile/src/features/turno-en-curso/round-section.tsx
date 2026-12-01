import { StyleSheet, View } from 'react-native';
import { radius, space } from '@garita/tokens';
import type { ShiftOfflineData } from '@garita/shared';
import { Badge, Button, PointRoute, Text, WindowBar, useTheme } from '@/ui';
import type { PointItem, WindowStatus } from '@/ui';
import { formatDuration, formatTime } from './format';

export type RoundWindowStatus = WindowStatus | 'overdue';
type ShiftWindow = Pick<ShiftOfflineData['windows'][number], 'startUtc' | 'endUtc'>;

/** Una ronda del turno: qué ventana corre, cuánto va y el recorrido por los puntos. */
export function RoundSection({
  name,
  windows,
  current,
  points,
  now,
  timezone,
  onOpenMap,
}: {
  name: string;
  windows: { window: ShiftWindow; status: RoundWindowStatus }[];
  current: ShiftWindow | null;
  points: PointItem[];
  now: Date;
  timezone?: string;
  onOpenMap?: () => void;
}) {
  const done = points.filter((item) => item.status === 'done' || item.status === 'late').length;
  const complete = windows.filter(({ status }) => status === 'ontime' || status === 'late').length;
  const next = windows.find(({ status }) => status === 'pending')?.window ?? null;
  return (
    <View style={styles.round}>
      <Text variant="heading">{name}</Text>
      <WindowPanel current={current} next={next} now={now} timezone={timezone} />
      <View style={styles.progress}>
        <Text variant="subheading" accessibilityRole="none">
          {`${done} de ${points.length} puntos`}
        </Text>
        {windows.length > 1 && (
          <Text color="mutedForeground">{`${complete} de ${windows.length} ventanas`}</Text>
        )}
      </View>
      {windows.length > 1 && (
        <WindowBar
          windows={windows.map(({ status }) => (status === 'overdue' ? 'current' : status))}
        />
      )}
      <PointRoute points={points} />
      {onOpenMap && (
        <Button variant="outline" label="Ver recorrido en el mapa" onPress={onOpenMap} />
      )}
    </View>
  );
}

function WindowPanel({
  current,
  next,
  now,
  timezone,
}: {
  current: ShiftWindow | null;
  next: ShiftWindow | null;
  now: Date;
  timezone?: string;
}) {
  const { colors } = useTheme();
  const window = current ?? next;
  if (!window) return <Text color="mutedForeground">No quedan ventanas en este turno.</Text>;
  const left = Date.parse(window.endUtc) - now.getTime();
  const overdue = current !== null && left <= 0;
  const state = overdue
    ? {
        title: 'Ventana vencida',
        detail: 'Ya terminó: lo que registres ahora cuenta como tarde.',
        badge: { tone: 'warning', label: 'Atrasada', variant: 'solid' } as const,
      }
    : current
      ? {
          title: 'Ventana activa',
          detail: `Termina en ${formatDuration(left)}`,
          badge: { tone: 'neutral', label: 'En curso', variant: 'now' } as const,
        }
      : {
          title: 'Próxima ventana',
          detail: `Empieza en ${formatDuration(Date.parse(window.startUtc) - now.getTime())}. Lo que registres antes queda fuera de ventana.`,
          badge: { tone: 'neutral', label: 'Programada', variant: 'dashed' } as const,
        };
  const borderColor = overdue ? colors.warning : current ? colors.foreground : colors.input;
  return (
    <View style={[styles.panel, { backgroundColor: colors.card, borderColor }]}>
      <View style={styles.panelHead}>
        <Text variant="label" color="mutedForeground">
          {state.title}
        </Text>
        <Badge {...state.badge} />
      </View>
      <Text variant="title" accessibilityRole="none">
        {`${formatTime(window.startUtc, timezone)}–${formatTime(window.endUtc, timezone)}`}
      </Text>
      <Text>{state.detail}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  round: { gap: space[3] },
  panel: { borderWidth: 1.5, borderRadius: radius.md, padding: space[4], gap: space[1.5] },
  panelHead: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space[2],
  },
  progress: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: space[2],
  },
});
