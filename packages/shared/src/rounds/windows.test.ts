import {
  computeRoundWindows,
  defaultGraceMinutes,
  formatDuration,
  localDateTimeToUtc,
  previewWindows,
  suggestedFrequencies,
  validateWindowConfig,
  windowSpanMinutes,
  windowsForShift,
} from './windows';

describe('round windows', () => {
  it('converts local shift selector dates and times to UTC', () => {
    expect(
      localDateTimeToUtc('2026-10-13', 22 * 60, 'America/Argentina/Buenos_Aires').toISOString(),
    ).toBe('2026-10-14T01:00:00.000Z');
    expect(
      localDateTimeToUtc('2026-10-14', 1 * 60, 'America/Argentina/Buenos_Aires').toISOString(),
    ).toBe('2026-10-14T04:00:00.000Z');
  });
  it('calculates overnight and clipped windows', () => {
    expect(
      previewWindows({ windowStartLocal: '22:00', windowEndLocal: '06:00', frequencyMinutes: 120 }),
    ).toEqual(['22:00–00:00', '00:00–02:00', '02:00–04:00', '04:00–06:00']);
    expect(
      previewWindows({ windowStartLocal: '20:00', windowEndLocal: '01:00', frequencyMinutes: 120 }),
    ).toEqual(['20:00–22:00', '22:00–00:00', '00:00–01:00']);
    expect(
      previewWindows({ windowStartLocal: '06:00', windowEndLocal: '06:00', frequencyMinutes: 120 }),
    ).toHaveLength(12);
  });
  it('does not loop on a non-positive frequency', () => {
    for (const frequencyMinutes of [0, -5, Number.NaN])
      expect(
        previewWindows({ windowStartLocal: '22:00', windowEndLocal: '06:00', frequencyMinutes }),
      ).toEqual([]);
  });
  it('converts local windows to UTC and filters a partial shift', () => {
    const windows = computeRoundWindows('2026-10-13', {
      windowStartLocal: '22:00',
      windowEndLocal: '06:00',
      frequencyMinutes: 120,
      timezone: 'America/Argentina/Buenos_Aires',
    });
    expect(windows).toHaveLength(4);
    expect(windows[0]?.startUtc).toBe('2026-10-14T01:00:00.000Z');
    expect(
      windowsForShift(windows, {
        shiftStartUtc: '2026-10-14T02:00:00.000Z',
        shiftEndUtc: '2026-10-14T07:00:00.000Z',
      }).completeWindows,
    ).toHaveLength(2);
  });
  it('sets the default grace', () => {
    expect(defaultGraceMinutes(120)).toBe(15);
    expect(defaultGraceMinutes(20)).toBe(10);
    // Entera: la gracia se guarda en minutos enteros.
    expect(defaultGraceMinutes(15)).toBe(7);
  });
  it('associates window validation messages with their input fields', () => {
    expect(
      validateWindowConfig({
        frequencyMinutes: 10,
        windowStartLocal: 'bad',
        windowEndLocal: 'also bad',
        graceMinutes: 10,
      }),
    ).toEqual([
      {
        field: 'frequencyMinutes',
        message: 'La frecuencia debe estar entre 15 minutos y 24 horas.',
      },
      {
        field: 'graceMinutes',
        message: 'La gracia puede ser, como máximo, 5 minutos: la mitad de la frecuencia.',
      },
      { field: 'windowStartLocal', message: 'La hora debe tener formato HH:mm.' },
      { field: 'windowEndLocal', message: 'La hora debe tener formato HH:mm.' },
    ]);
  });

  describe('franja divisible por la frecuencia', () => {
    const config = (windowStartLocal: string, windowEndLocal: string, frequencyMinutes: number) =>
      validateWindowConfig({ windowStartLocal, windowEndLocal, frequencyMinutes, graceMinutes: 0 });

    it('acepta franjas que la frecuencia divide en partes iguales', () => {
      expect(config('06:00', '14:00', 60)).toEqual([]);
      expect(config('22:00', '06:00', 120)).toEqual([]);
      expect(config('00:00', '00:00', 90)).toEqual([]);
    });

    it('rechaza la frecuencia que deja una última vuelta más corta y sugiere frecuencias válidas', () => {
      expect(config('06:00', '14:00', 90)).toEqual([
        {
          field: 'frequencyMinutes',
          message:
            'La franja dura 8 horas: la frecuencia tiene que dividirla en partes iguales (por ejemplo, 240, 120, 60, 30 minutos).',
        },
      ]);
      expect(config('00:00', '00:00', 100)).toHaveLength(1);
    });

    it('no suma el error de la franja si una hora o la frecuencia ya son inválidas', () => {
      expect(config('6:00', '14:00', 90)).toEqual([
        { field: 'windowStartLocal', message: 'La hora debe tener formato HH:mm.' },
      ]);
      expect(config('06:00', '14:00', 10)).toEqual([
        {
          field: 'frequencyMinutes',
          message: 'La frecuencia debe estar entre 15 minutos y 24 horas.',
        },
      ]);
    });

    it('calcula la franja cruzando la medianoche y sugiere múltiplos de 15', () => {
      expect(windowSpanMinutes('22:00', '06:00')).toBe(480);
      expect(windowSpanMinutes('06:00', '06:00')).toBe(1440);
      expect(suggestedFrequencies(90)).toEqual([90, 45, 30, 15]);
      expect(formatDuration(60)).toBe('1 hora');
      expect(formatDuration(90)).toBe('1 h 30 min');
      expect(formatDuration(45)).toBe('45 minutos');
    });
  });
});
