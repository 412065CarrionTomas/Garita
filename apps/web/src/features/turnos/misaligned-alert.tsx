import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import type { Misalignment } from './misalignment';

/**
 * Error (no aviso): con un borde dentro de una vuelta no se puede guardar. Cada hora sugerida es
 * un botón que corrige el campo.
 */
export function MisalignedAlert({
  items,
  onPick,
}: {
  items: readonly Misalignment[];
  onPick: (border: 'start' | 'end', value: { date: string; time: string }) => void;
}) {
  if (!items.length) return null;
  return (
    <Alert variant="destructive" className="space-y-2">
      {items.map((item) => (
        <div key={`${item.roundName}-${item.border}`} className="space-y-1">
          <p>
            <b>
              El turno corta la vuelta {item.label} de la ronda {item.roundName}.
            </b>{' '}
            {item.detail ?? 'Cada vuelta le toca al turno en el que termina.'}
          </p>
          <p className="flex flex-wrap items-center gap-2">
            {item.border === 'start' ? 'Empezá' : 'Terminá'} el turno a las
            <PickButton item={item} value={item.previous} onPick={onPick} />o a las
            <PickButton item={item} value={item.next} onPick={onPick} />
          </p>
        </div>
      ))}
    </Alert>
  );
}

function PickButton({
  item,
  value,
  onPick,
}: {
  item: Misalignment;
  value: { date: string; time: string };
  onPick: (border: 'start' | 'end', value: { date: string; time: string }) => void;
}) {
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      className="tabular-nums"
      // Con dos rondas cortadas en el mismo borde, la ronda distingue botones con la misma hora.
      aria-label={`${item.border === 'start' ? 'Empezar' : 'Terminar'} el turno a las ${value.time} (ronda ${item.roundName})`}
      onClick={() => {
        onPick(item.border, value);
      }}
    >
      {value.time}
    </Button>
  );
}
