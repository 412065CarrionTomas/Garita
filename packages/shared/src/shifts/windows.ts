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
