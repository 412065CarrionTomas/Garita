import { CircleHelp } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';

/** Qué hace cada control del editor que no se explica solo con su nombre. */
const HELP: { title: string; items: [string, string][] }[] = [
  {
    title: 'Horario',
    items: [
      ['Franja', 'Horas del día en que la ronda está vigente.'],
      ['Frecuencia', 'Cada cuántos minutos empieza una vuelta nueva dentro de la franja.'],
      [
        'Ventana',
        'Cada período de la frecuencia. En cada ventana hay que pasar por todos los puntos.',
      ],
      [
        'Gracia',
        'Minutos después del fin de una ventana en que un registro todavía cuenta para ella, marcado como tarde.',
      ],
    ],
  },
  {
    title: 'Orden',
    items: [
      ['Compartido', 'El punto también forma parte de otra ronda del predio.'],
      ['Fuera de la ronda', 'Puntos del predio que esta ronda no incluye.'],
    ],
  },
  {
    title: 'Recorrido',
    items: [
      ['Tramo', 'El camino de un punto de control al siguiente.'],
      ['Parte', 'Un pedazo del tramo con un solo modo: por calles o trazo libre.'],
      [
        'Punto de guía',
        'Da forma a la línea de su parte. Por calles, la ruta pasa por ahí; en trazo libre, la línea dobla ahí. No se escanea.',
      ],
      ['Cambio de modo', 'Punto donde termina una parte y empieza otra con el otro modo.'],
      ['Por calles', 'La línea sigue las calles; se calcula con «Calcular por calles».'],
      ['Trazo libre', 'Rectas entre sus puntos. No se calcula.'],
    ],
  },
  {
    title: 'Herramientas del mapa',
    items: [
      [
        'Seleccionar',
        'Tocá una línea para elegir su parte; sobre la parte elegida, un clic suma un punto de guía. Los puntos se arrastran y el clic derecho los elimina.',
      ],
      [
        'Sumar puntos de control',
        'Tocá los puntos del predio en el orden en que se recorren: se suman al final. Tocar el último lo saca.',
      ],
      ['Volver al inicio', 'Agrega un último tramo del último punto al primero.'],
      [
        'Calcular por calles',
        'Pide al servicio de rutas solo las partes por calles sin calcular. Hasta calcularlas se ven como línea de puntos recta.',
      ],
    ],
  },
];

const SHIFT_RULES = [
  'La frecuencia divide la franja en vueltas iguales: ninguna queda más corta.',
  'Cada turno empieza y termina en el borde de una vuelta; si no, no se puede guardar.',
  'Cada vuelta le toca al turno en el que termina.',
];

/** Dos turnos de 8 horas y una ronda horaria de 06:00 a 22:00: cada vuelta cae en un solo turno. */
function ShiftSplitDrawing() {
  const hours = Array.from({ length: 16 }, (_, index) => 6 + index);
  return (
    <div
      role="img"
      aria-label="Ronda cada 60 minutos de 06:00 a 22:00 y dos turnos de 8 horas, de 06:00 a 14:00 y de 14:00 a 22:00. Las ocho primeras vueltas son del primer turno y las ocho siguientes del segundo."
      className="mt-2 grid gap-1 text-xs"
    >
      <div className="grid grid-cols-2 gap-px">
        <span className="rounded-sm bg-primary px-2 py-1 text-primary-foreground">
          Turno 1 · 06:00–14:00
        </span>
        <span className="rounded-sm bg-muted px-2 py-1 font-semibold">Turno 2 · 14:00–22:00</span>
      </div>
      <div className="grid grid-cols-16 gap-px" aria-hidden="true">
        {hours.map((hour) => (
          <span
            key={hour}
            className={`h-3 rounded-sm ${hour < 14 ? 'bg-primary/60' : 'bg-muted-foreground/40'}`}
          />
        ))}
      </div>
      <div className="flex justify-between text-muted-foreground tabular-nums" aria-hidden="true">
        <span>06:00</span>
        <span>14:00</span>
        <span>22:00</span>
      </div>
    </div>
  );
}

export function EditorHelp() {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="self-center text-muted-foreground"
          aria-label="Ayuda del editor de rondas"
          title="Ayuda"
        >
          <CircleHelp aria-hidden="true" />
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85dvh] overflow-y-auto">
        <DialogTitle className="text-lg font-semibold">Cómo se arma una ronda</DialogTitle>
        <DialogDescription className="sr-only">Qué hace cada control del editor.</DialogDescription>
        {HELP.map((group) => (
          <section key={group.title} className="mt-4">
            <h4 className="t-label">{group.title}</h4>
            <dl className="mt-1 grid gap-x-4 gap-y-1.5 text-sm sm:grid-cols-[11rem_1fr]">
              {group.items.map(([term, text]) => (
                <div key={term} className="contents">
                  <dt className="font-semibold">{term}</dt>
                  <dd className="text-muted-foreground">{text}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
        <section className="mt-4">
          <h4 className="t-label">Cómo se reparten las vueltas entre turnos</h4>
          <ShiftSplitDrawing />
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
            {SHIFT_RULES.map((rule) => (
              <li key={rule}>{rule}</li>
            ))}
          </ol>
        </section>
      </DialogContent>
    </Dialog>
  );
}
