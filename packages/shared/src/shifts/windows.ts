import {
  computeRoundWindows,
  windowsForShift,
  type RoundWindow,
  type RoundWindowConfig,
} from '../rounds/windows';
import { scheduleDateOffset } from './schedules';

export interface ShiftWindowSource {
  id: string;
  startsAt: string;
  endsAt: string;
  status?: 'scheduled' | 'unassigned' | 'cancelled' | 'cancelled_by_suspension';
  roundIds?: readonly string[];
}

export interface AssignedRoundWindow {
  window: RoundWindow;
  shiftId: string | null;
  notEvaluable: boolean;
}

/** Ventanas de la ronda que pueden tocar el turno, en orden. */
export function roundWindowsAroundShift(
  config: RoundWindowConfig,
  shift: { startsAt: string; endsAt: string },
): RoundWindow[] {
  const day = (instant: string) =>
    new Date(instant).toLocaleDateString('en-CA', { timeZone: config.timezone });
  const windows: RoundWindow[] = [];
  // Desde el día anterior (una ronda nocturna puede terminar en un turno de mañana) hasta el de
  // fin (en un turno nocturno, la ronda puede empezar después de medianoche).
  const last = day(shift.endsAt);
  for (
    let date = scheduleDateOffset(day(shift.startsAt), -1);
    date <= last;
    date = scheduleDateOffset(date, 1)
  )
    windows.push(...computeRoundWindows(date, config));
  return windows;
}

/** Si alguna ventana de la ronda termina dentro del turno. */
export function hasWindowInShift(
  config: RoundWindowConfig,
  shift: { startsAt: string; endsAt: string },
): boolean {
  return (
    windowsForShift(roundWindowsAroundShift(config, shift), {
      shiftStartUtc: shift.startsAt,
      shiftEndUtc: shift.endsAt,
    }).endingInShift.length > 0
  );
}

export interface MisalignedBorder {
  border: 'start' | 'end';
  /** La ventana que el borde deja partida. */
  window: RoundWindow;
  /** Bordes de la ventana: las dos horas a las que se puede mover el borde del turno. */
  previousBorderUtc: string;
  nextBorderUtc: string;
}

/** Bordes del turno que caen estrictamente dentro de una ventana de la ronda (como mucho uno por borde). */
export function misalignedBorders(
  config: RoundWindowConfig,
  shift: { startsAt: string; endsAt: string },
): MisalignedBorder[] {
  const windows = roundWindowsAroundShift(config, shift);
  const result: MisalignedBorder[] = [];
  for (const border of ['start', 'end'] as const) {
    const instant = Date.parse(border === 'start' ? shift.startsAt : shift.endsAt);
    const window = windows.find(
      (candidate) =>
        Date.parse(candidate.startUtc) < instant && instant < Date.parse(candidate.endUtc),
    );
    if (window)
      result.push({
        border,
        window,
        previousBorderUtc: window.startUtc,
        nextBorderUtc: window.endUtc,
      });
  }
  return result;
}

/** Assigns a window to the shift active at its end; an exact shift end is included. */
export function assignWindowsToShifts(
  windows: readonly RoundWindow[],
  shifts: readonly ShiftWindowSource[],
): AssignedRoundWindow[] {
  return windows.map((window) => {
    const end = Date.parse(window.endUtc);
    const shift = shifts
      .filter((candidate) => {
        const start = Date.parse(candidate.startsAt);
        const finish = Date.parse(candidate.endsAt);
        return (
          candidate.status !== 'cancelled' &&
          candidate.status !== 'cancelled_by_suspension' &&
          start <= end &&
          end <= finish
        );
      })
      .sort((a, b) => {
        const aEndsHere = Date.parse(a.endsAt) === end ? 1 : 0;
        const bEndsHere = Date.parse(b.endsAt) === end ? 1 : 0;
        return bEndsHere - aEndsHere || Date.parse(b.startsAt) - Date.parse(a.startsAt);
      })[0];
    return { window, shiftId: shift?.id ?? null, notEvaluable: !shift };
  });
}

/**
 * R4: la vuelta que el reemplazo encuentra empezada al entrar (la que menos tiempo le deja si hay
 * varias rondas). Solo cuentan las vueltas que terminan dentro del turno, porque las otras no le tocan.
 */
export function replacementMidWindow(
  rounds: readonly { name: string; config: RoundWindowConfig }[],
  shift: { startsAt: string; endsAt: string },
): { roundName: string; label: string; minutesLeft: number } | undefined {
  // Al minuto: entrar a las 10:00:15 no es entrar a mitad de la vuelta de las 10:00.
  const start = Math.floor(Date.parse(shift.startsAt) / 60_000) * 60_000;
  const end = Date.parse(shift.endsAt);
  let found: { roundName: string; label: string; minutesLeft: number } | undefined;
  for (const { name, config } of rounds)
    for (const item of misalignedBorders(config, {
      startsAt: new Date(start).toISOString(),
      endsAt: shift.endsAt,
    })) {
      const windowEnd = Date.parse(item.nextBorderUtc);
      if (item.border !== 'start' || windowEnd > end) continue;
      const minutesLeft = (windowEnd - start) / 60_000;
      if (!found || minutesLeft < found.minutesLeft)
        found = { roundName: name, label: item.window.label, minutesLeft };
    }
  return found;
}

/**
 * Ventanas de las rondas que empiezan en esas fechas, todavía no terminadas, que no terminan en
 * ningún turno vigente con la ronda asignada: horas de ronda que nadie va a hacer. Los turnos
 * tienen que incluir los de la fecha anterior y la siguiente, que cubren las vueltas de los bordes.
 * Un turno cerrado antes de hora sigue cubriendo hasta su fin: eso ya lo cuenta "Para cubrir ahora".
 */
export function countWindowsWithoutShift(
  rounds: readonly { id: string; config: RoundWindowConfig }[],
  shifts: readonly ShiftWindowSource[],
  dates: readonly string[],
  now: Date,
): number {
  const nowMs = now.getTime();
  // Las vueltas de una fecha terminan, como mucho, dos días locales después; tres en UTC alcanzan.
  const pending = dates.filter(
    (date) => Date.parse(`${scheduleDateOffset(date, 3)}T00:00:00Z`) > nowMs,
  );
  if (!pending.length) return 0;
  let count = 0;
  for (const round of rounds) {
    const own = shifts
      .filter(
        (shift) =>
          shift.status !== 'cancelled' &&
          shift.status !== 'cancelled_by_suspension' &&
          (shift.roundIds ?? []).includes(round.id),
      )
      .map((shift) => [Date.parse(shift.startsAt), Date.parse(shift.endsAt)] as const);
    for (const date of pending)
      for (const window of computeRoundWindows(date, round.config)) {
        const end = Date.parse(window.endUtc);
        if (end > nowMs && !own.some(([start, finish]) => start < end && end <= finish)) count += 1;
      }
  }
  return count;
}
/** Finds windows that start during a shift but whose end is not covered by a same-round shift. */
export function findUncoveredWindows(
  windows: readonly (RoundWindow & { roundId: string })[],
  shifts: readonly ShiftWindowSource[],
): (RoundWindow & { roundId: string })[] {
  return windows.filter((window) => {
    const start = Date.parse(window.startUtc);
    const end = Date.parse(window.endUtc);
    const beginsDuringShift = shifts.some(
      (shift) =>
        shift.status !== 'cancelled' &&
        shift.status !== 'cancelled_by_suspension' &&
        Date.parse(shift.startsAt) <= start &&
        start < Date.parse(shift.endsAt) &&
        (shift.roundIds ?? []).includes(window.roundId),
    );
    if (!beginsDuringShift) return false;
    return !shifts.some(
      (shift) =>
        shift.status !== 'cancelled' &&
        shift.status !== 'cancelled_by_suspension' &&
        (shift.roundIds ?? []).includes(window.roundId) &&
        Date.parse(shift.startsAt) < end &&
        end <= Date.parse(shift.endsAt),
    );
  });
}
