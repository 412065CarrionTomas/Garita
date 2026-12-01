import { computeRoundWindows } from '../rounds/windows';
import { assignWindowsToShifts, findUncoveredWindows, hasWindowInShift } from './windows';

const round = {
  windowStartLocal: '22:00',
  windowEndLocal: '06:00',
  frequencyMinutes: 120,
  timezone: 'America/Argentina/Buenos_Aires',
};

describe('shift window allocation', () => {
  it('HU-43 excludes windows cancelled by suspension', () => {
    const windows = computeRoundWindows('2026-10-12', round);
    const shifts = [
      {
        id: 'suspended',
        startsAt: '2026-10-12T23:00:00.000Z',
        endsAt: '2026-10-13T11:00:00.000Z',
        status: 'cancelled_by_suspension' as const,
        roundIds: ['round'],
      },
    ];
    expect(assignWindowsToShifts(windows, shifts).every((window) => window.notEvaluable)).toBe(
      true,
    );
    expect(
      findUncoveredWindows(
        windows.map((window) => ({ ...window, roundId: 'round' })),
        shifts,
      ),
    ).toEqual([]);
  });
  it('allocates four expected windows to an overnight shift', () => {
    const windows = computeRoundWindows('2026-10-12', round);
    const shift = {
      id: 'night',
      startsAt: '2026-10-12T23:00:00.000Z',
      endsAt: '2026-10-13T11:00:00.000Z',
    };
    const assigned = assignWindowsToShifts(windows, [shift]);
    expect(assigned.filter((item) => item.shiftId === shift.id)).toHaveLength(4);
  });

  it('assigns the midnight-crossing window to the shift active at its end', () => {
    const windows = computeRoundWindows('2026-10-12', round);
    const target = windows.find((window) => window.label === '00:00–02:00');
    if (!target) throw new Error('No se encontró la ventana de medianoche.');
    const assigned = assignWindowsToShifts(windows, [
      { id: 'first', startsAt: '2026-10-12T00:00:00.000Z', endsAt: '2026-10-13T04:00:00.000Z' },
      { id: 'second', startsAt: '2026-10-13T04:00:00.000Z', endsAt: '2026-10-13T12:00:00.000Z' },
    ]);
    expect(assigned.find((item) => item.window === target)?.shiftId).toBe('second');
  });

  it('warns when a window ends after the only shift and clears the warning when covered', () => {
    const window = { ...at(computeRoundWindows('2026-10-12', round), 1), roundId: 'round' };
    const first = {
      id: 'first',
      startsAt: '2026-10-13T00:00:00.000Z',
      endsAt: '2026-10-13T04:00:00.000Z',
      roundIds: ['round'],
    };
    expect(findUncoveredWindows([window], [first])).toHaveLength(1);
    const next = {
      id: 'next',
      startsAt: '2026-10-13T04:00:00.000Z',
      endsAt: '2026-10-13T12:00:00.000Z',
      roundIds: ['round'],
    };
    expect(findUncoveredWindows([window], [first, next])).toHaveLength(0);
  });

  it('keeps a window ending exactly at a shift end assigned to that shift', () => {
    const window = at(computeRoundWindows('2026-10-12', round), 0);
    const shift = { id: 'ends-here', startsAt: window.startUtc, endsAt: window.endUtc };
    expect(assignWindowsToShifts([window], [shift])[0]?.shiftId).toBe(shift.id);
  });

  it('marks windows without an active shift or on cancelled shifts not evaluable', () => {
    const window = at(computeRoundWindows('2026-10-12', round), 0);
    expect(assignWindowsToShifts([window], []).at(0)?.notEvaluable).toBe(true);
    expect(
      assignWindowsToShifts(
        [window],
        [
          {
            id: 'cancelled',
            startsAt: window.startUtc,
            endsAt: window.endUtc,
            status: 'cancelled',
          },
        ],
      ).at(0)?.notEvaluable,
    ).toBe(true);
  });
});

function at<T>(values: readonly T[], index: number): T {
  const value = values[index];
  if (value === undefined) throw new Error(`No existe el elemento ${index}.`);
  return value;
}

it('dice si alguna ventana de la ronda termina dentro del turno, aunque empiece el día anterior', () => {
  const shift = (from: string, to: string) => ({
    startsAt: `2026-10-13T${from}:00.000Z`,
    endsAt: `2026-10-13T${to}:00.000Z`,
  });
  // Hora local = UTC-3: de 05:00 a 13:00 y de 10:00 a 18:00.
  expect(hasWindowInShift(round, shift('08:00', '16:00'))).toBe(true);
  expect(hasWindowInShift(round, shift('13:00', '21:00'))).toBe(false);
});

it('cuenta en un turno nocturno la ronda que empieza después de medianoche', () => {
  const late = { ...round, windowStartLocal: '01:00', windowEndLocal: '05:00' };
  // De 22:00 a 06:00 locales.
  const shift = { startsAt: '2026-10-13T01:00:00.000Z', endsAt: '2026-10-13T09:00:00.000Z' };
  expect(hasWindowInShift(late, shift)).toBe(true);
  expect(hasWindowInShift(late, { ...shift, endsAt: '2026-10-13T05:00:00.000Z' })).toBe(false);
});
