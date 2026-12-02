import { misalignedBorders, shiftMisalignedErrorSchema } from '@garita/shared';
import { ApiError } from '@/lib/api-client';
import { formatDateTime } from './shift-utils';

/** Un borde del turno que parte una vuelta, con las dos horas (locales) a las que se puede mover. */
export interface Misalignment {
  roundName: string;
  border: 'start' | 'end';
  label: string;
  previous: { date: string; time: string };
  next: { date: string; time: string };
  /** Qué pierde el vigilador; sin él (respuesta de la API) se explica solo la regla. */
  detail?: string;
}

/** Calcula en el cliente, con la versión vigente de cada ronda, lo mismo que rechaza la API. */
export function findMisalignments(
  rounds: readonly {
    name: string;
    version: { windowStartLocal: string; windowEndLocal: string; frequencyMinutes: number } | null;
  }[],
  shift: { startsAt: string; endsAt: string },
  timezone: string,
): Misalignment[] {
  return rounds.flatMap(({ name, version }) =>
    version
      ? misalignedBorders({ ...version, timezone }, shift).map((item) => {
          const minutes =
            item.border === 'start'
              ? (Date.parse(item.nextBorderUtc) - Date.parse(shift.startsAt)) / 60_000
              : (Date.parse(shift.endsAt) - Date.parse(item.previousBorderUtc)) / 60_000;
          // La de la vuelta, no la frecuencia: en rondas anteriores a R1 la última sale recortada.
          const length = Math.round(
            (Date.parse(item.nextBorderUtc) - Date.parse(item.previousBorderUtc)) / 60_000,
          );
          return {
            roundName: name,
            border: item.border,
            label: item.window.label,
            previous: formatDateTime(item.previousBorderUtc, timezone),
            next: formatDateTime(item.nextBorderUtc, timezone),
            detail:
              item.border === 'start'
                ? `El vigilador tendría solo ${String(minutes)} minutos para una vuelta de ${String(length)}.`
                : `Lo que haga en sus últimos ${String(minutes)} minutos no cuenta: esa vuelta le toca al turno siguiente.`,
          };
        })
      : [],
  );
}

/** El 400 SHIFT_MISALIGNED_WITH_ROUND, por si la ronda cambió entre la carga y el guardado. */
export function misalignmentsFromError(error: unknown, timezone: string): Misalignment[] | null {
  if (!(error instanceof ApiError)) return null;
  const parsed = shiftMisalignedErrorSchema.safeParse(error.body);
  if (!parsed.success) return null;
  return parsed.data.misaligned.map((item) => ({
    roundName: item.roundName,
    border: item.border,
    label: item.label,
    previous: formatDateTime(item.previousBorderUtc, timezone),
    next: formatDateTime(item.nextBorderUtc, timezone),
  }));
}

/** Aclaración permanente bajo las vueltas esperadas. */
export const ALIGNMENT_HINT =
  'Cada vuelta le toca al turno en el que termina. Por eso el turno tiene que empezar y terminar en el borde de una vuelta.';
