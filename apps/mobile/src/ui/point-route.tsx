import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { radius, space } from '@garita/tokens';

import { Badge } from './badge';
import { Button } from './button';
import { Icon } from './icon';
import { Text } from './text';
import { useTheme } from './theme';

export type PointStatus = 'done' | 'late' | 'missed' | 'current' | 'pending';

export interface PointItem {
  id: string;
  /** Número del punto en la ronda (1, 2, …). */
  number: number;
  name: string;
  status: PointStatus;
  /** Hora registrada (done/late) o prevista (pending), ya formateada. */
  time?: string;
}

const NODE = 36;
/** Una ronda larga muestra el tramo en curso (el punto anterior y los que siguen). */
const COLLAPSED = 6;
const COLLAPSE_FROM = 9;

function stampFor(item: PointItem) {
  switch (item.status) {
    case 'done':
      return { tone: 'neutral', label: item.time ?? 'Registrado', variant: 'solid' } as const;
    case 'late':
      return {
        tone: 'warning',
        label: item.time ? `${item.time} tarde` : 'Tarde',
        variant: 'solid',
      } as const;
    case 'missed':
      return { tone: 'danger', label: 'Sin registro', variant: 'solid' } as const;
    case 'current':
      return { tone: 'neutral', label: 'Ahora', variant: 'now' } as const;
    case 'pending':
      return { tone: 'neutral', label: item.time ?? 'Pendiente', variant: 'dashed' } as const;
  }
}

const isRegistered = (item?: PointItem) => item?.status === 'done' || item?.status === 'late';

/**
 * La ronda como recorrido: una parada por punto, unidas por una línea que se entinta a medida que
 * se registran. No se desplaza por su cuenta: va dentro del scroll de la pantalla.
 */
export function PointRoute({ points }: { points: PointItem[] }) {
  const { colors } = useTheme();
  const [expanded, setExpanded] = useState(false);
  const collapsible = points.length >= COLLAPSE_FROM;
  const collapsed = collapsible && !expanded;
  const currentIndex = points.findIndex((item) => item.status === 'current');
  const start = collapsed ? Math.min(Math.max(0, currentIndex - 1), points.length - COLLAPSED) : 0;
  const shown = collapsed ? points.slice(start, start + COLLAPSED) : points;
  const nodeColor = {
    done: colors.foreground,
    late: colors.warning,
    missed: colors.danger,
    current: colors.foreground,
    pending: colors.input,
  };
  const line = (visible: boolean, inked: boolean) => (
    <View
      style={[
        styles.line,
        visible && { backgroundColor: inked ? colors.foreground : colors.input },
      ]}
    />
  );
  return (
    <View>
      <View accessibilityRole="list" accessibilityLabel="Recorrido de la ronda">
        {shown.map((item, offset) => {
          const index = start + offset;
          const stamp = stampFor(item);
          const current = item.status === 'current';
          const registered = isRegistered(item);
          const color = nodeColor[item.status];
          return (
            <View
              key={item.id}
              accessible
              accessibilityLabel={`Punto ${item.number}, ${item.name}, ${stamp.label}`}
              style={styles.row}
            >
              <View style={styles.rail}>
                {line(index > 0, isRegistered(points[index - 1]))}
                <View
                  style={[
                    styles.node,
                    { borderColor: color, backgroundColor: registered ? color : colors.card },
                    current && styles.currentNode,
                  ]}
                >
                  {registered ? (
                    <Icon name="check" size={20} color="primaryForeground" />
                  ) : item.status === 'missed' ? (
                    <Icon name="cross" size={18} color="danger" />
                  ) : (
                    <Text variant="numeral" color={current ? 'foreground' : 'mutedForeground'}>
                      {item.number}
                    </Text>
                  )}
                </View>
                {line(index < points.length - 1, registered)}
              </View>
              <Text
                variant={current ? 'subheading' : 'body'}
                accessibilityRole="none"
                style={styles.name}
              >
                {item.name}
              </Text>
              <View style={styles.stamp}>
                <Badge {...stamp} />
              </View>
            </View>
          );
        })}
      </View>
      {collapsible && (
        <Button
          variant="ghost"
          label={expanded ? 'Ver menos puntos' : `Ver los ${points.length} puntos`}
          onPress={() => setExpanded((value) => !value)}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'stretch', gap: space[3], minHeight: space[16] },
  rail: { width: NODE, alignItems: 'center' },
  line: { flex: 1, width: 2 },
  node: {
    width: NODE,
    height: NODE,
    borderWidth: 1.5,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  currentNode: { borderWidth: 3 },
  name: { flex: 1, alignSelf: 'center' },
  stamp: { alignSelf: 'center' },
});
