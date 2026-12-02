import { computeRoundWindows } from '../rounds/windows';
import {
  assignWindowsToShifts,
  countWindowsWithoutShift,
  findUncoveredWindows,
  hasWindowInShift,
  misalignedBorders,
  replacementMidWindow,
} from './windows';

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

describe('bordes del turno que parten una ventana', () => {
  const tz = 'America/Argentina/Buenos_Aires';
  const hourly = {
    windowStartLocal: '06:00',
    windowEndLocal: '14:00',
    frequencyMinutes: 60,
    timezone: tz,
  };
  // Hora local = UTC-3.
  const local = (date: string, time: string) => new Date(`${date}T${time}:00-03:00`).toISOString();
  const shift = (from: string, to: string, toDate = '2026-10-13') => ({
    startsAt: local('2026-10-13', from),
    endsAt: local(toDate, to),
  });
  const summary = (config: typeof hourly, value: { startsAt: string; endsAt: string }) =>
    misalignedBorders(config, value).map((item) => `${item.border} ${item.window.label}`);

  it('acepta bordes que coinciden con los de una ventana o caen fuera de la franja', () => {
    expect(summary(hourly, shift('06:00', '14:00'))).toEqual([]);
    expect(summary(hourly, shift('05:00', '15:00'))).toEqual([]);
  });

  it('marca el inicio o el fin que caen dentro de una ventana, con las horas para corregirlo', () => {
    const [start] = misalignedBorders(hourly, shift('06:30', '14:00'));
    expect(start).toMatchObject({
      border: 'start',
      previousBorderUtc: local('2026-10-13', '06:00'),
      nextBorderUtc: local('2026-10-13', '07:00'),
    });
    expect(start?.window.label).toBe('06:00–07:00');
    expect(summary(hourly, shift('06:00', '13:30'))).toEqual(['end 13:00–14:00']);
  });

  it('detecta la ronda nocturna que contiene el inicio del turno', () => {
    const night = { ...round, timezone: tz };
    expect(summary(night, shift('23:00', '07:00', '2026-10-14'))).toEqual(['start 22:00–00:00']);
    expect(
      summary(night, {
        startsAt: local('2026-10-14', '00:00'),
        endsAt: local('2026-10-14', '08:00'),
      }),
    ).toEqual([]);
  });

  it('en una ronda de 24 horas marca los dos bordes', () => {
    const allDay = { ...hourly, windowStartLocal: '00:00', windowEndLocal: '00:00' };
    expect(summary(allDay, shift('06:00', '14:00'))).toEqual([]);
    expect(summary(allDay, shift('06:15', '14:15'))).toEqual([
      'start 06:00–07:00',
      'end 14:00–15:00',
    ]);
  });
});

it('cuenta las vueltas pendientes que no terminan en ningún turno con la ronda', () => {
  const hourly = {
    windowStartLocal: '06:00',
    windowEndLocal: '22:00',
    frequencyMinutes: 60,
    timezone: 'America/Argentina/Buenos_Aires',
  };
  // Turno de 06:00 a 14:00 locales: cubre 8 de las 16 vueltas del día.
  const morning = {
    id: 'm',
    startsAt: '2026-10-13T09:00:00.000Z',
    endsAt: '2026-10-13T17:00:00.000Z',
    roundIds: ['r'],
  };
  const rounds = [{ id: 'r', config: hourly }];
  const before = new Date('2026-10-13T00:00:00.000Z');
  expect(countWindowsWithoutShift(rounds, [morning], ['2026-10-13'], before)).toBe(8);
  // Otra ronda no cubre, un turno cancelado tampoco, y las vueltas ya terminadas no cuentan.
  expect(
    countWindowsWithoutShift(rounds, [{ ...morning, roundIds: ['otra'] }], ['2026-10-13'], before),
  ).toBe(16);
  expect(
    countWindowsWithoutShift(rounds, [{ ...morning, status: 'cancelled' }], ['2026-10-13'], before),
  ).toBe(16);
  expect(
    countWindowsWithoutShift(
      rounds,
      [morning],
      ['2026-10-13'],
      new Date('2026-10-13T21:00:00.000Z'),
    ),
  ).toBe(4);
});

it('no cuenta las fechas cuyas vueltas ya terminaron todas', () => {
  const config = {
    windowStartLocal: '00:00',
    windowEndLocal: '00:00',
    frequencyMinutes: 60,
    timezone: 'America/Argentina/Buenos_Aires',
  };
  const later = new Date('2026-10-20T00:00:00.000Z');
  expect(countWindowsWithoutShift([{ id: 'r', config }], [], ['2026-10-13'], later)).toBe(0);
});

describe('vuelta empezada al entrar el reemplazo', () => {
  const rounds = [
    {
      name: 'Perímetro',
      config: {
        windowStartLocal: '00:00',
        windowEndLocal: '00:00',
        frequencyMinutes: 60,
        timezone: 'America/Argentina/Buenos_Aires',
      },
    },
  ];
  // Turno hasta las 14:00 locales.
  const endsAt = '2026-10-13T17:00:00.000Z';

  it('da los minutos enteros que le quedan, sin contar los segundos', () => {
    expect(replacementMidWindow(rounds, { startsAt: '2026-10-13T13:20:45.000Z', endsAt })).toEqual({
      roundName: 'Perímetro',
      label: '10:00–11:00',
      minutesLeft: 40,
    });
    // 10:00:15 es, al minuto, el borde de la vuelta: no la parte.
    expect(
      replacementMidWindow(rounds, { startsAt: '2026-10-13T13:00:15.000Z', endsAt }),
    ).toBeUndefined();
  });

  it('ignora la vuelta que termina después del turno', () => {
    expect(
      replacementMidWindow(rounds, {
        startsAt: '2026-10-13T13:10:00.000Z',
        endsAt: '2026-10-13T13:30:00.000Z',
      }),
    ).toBeUndefined();
  });
});

it('cuenta en un turno nocturno la ronda que empieza después de medianoche', () => {
  const late = { ...round, windowStartLocal: '01:00', windowEndLocal: '05:00' };
  // De 22:00 a 06:00 locales.
  const shift = { startsAt: '2026-10-13T01:00:00.000Z', endsAt: '2026-10-13T09:00:00.000Z' };
  expect(hasWindowInShift(late, shift)).toBe(true);
  expect(hasWindowInShift(late, { ...shift, endsAt: '2026-10-13T05:00:00.000Z' })).toBe(false);
});
