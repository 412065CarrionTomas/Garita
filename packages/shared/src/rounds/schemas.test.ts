import {
  previewRoundSchema,
  roundInputSchema,
  shiftsMisalignedErrorSchema,
  shiftsWithoutWindowsErrorSchema,
} from './schemas';

const round = {
  name: 'Nocturna',
  checkpointIds: ['p1', 'p2'],
  frequencyMinutes: 120,
  windowStartLocal: '22:00',
  windowEndLocal: '06:00',
  graceMinutes: 15,
};

describe('alta de ronda', () => {
  it('acepta la ronda con puntos distintos y ventana alineada a la frecuencia', () => {
    expect(roundInputSchema.safeParse(round).success).toBe(true);
  });

  it('no repite puntos dentro de una misma ronda', () => {
    const repeated = roundInputSchema.safeParse({ ...round, checkpointIds: ['p1', 'p1'] });
    expect(repeated.success).toBe(false);
    expect(repeated.error?.issues.map((issue) => issue.message)).toContain(
      'No se pueden repetir puntos.',
    );
    expect(repeated.error?.issues.find((issue) => issue.message.includes('repetir'))?.path).toEqual(
      ['checkpointIds'],
    );
  });

  it('señala la frecuencia y la gracia fuera de rango con su campo', () => {
    const badFrequency = roundInputSchema.safeParse({ ...round, frequencyMinutes: 10 });
    expect(badFrequency.error?.issues[0]?.path).toEqual(['frequencyMinutes']);
    const badGrace = roundInputSchema.safeParse({ ...round, graceMinutes: 90 });
    expect(badGrace.success).toBe(false);
    expect(badGrace.error?.issues[0]?.path).toEqual(['graceMinutes']);
  });

  it('exige el perfil personalizado con velocidad y una ronda sin nombre no se guarda', () => {
    expect(roundInputSchema.safeParse({ ...round, name: '  ' }).success).toBe(false);
    expect(
      roundInputSchema.safeParse({ ...round, speedProfile: 'custom', maxSpeedKmh: null }).success,
    ).toBe(false);
  });
});

describe('vista previa de la franja', () => {
  it('acepta una franja válida', () => {
    expect(previewRoundSchema.safeParse(round).success).toBe(true);
  });

  it('avisa si la hora no tiene formato HH:mm', () => {
    const parsed = previewRoundSchema.safeParse({ ...round, windowStartLocal: '25:00' });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.path).toEqual(['windowStartLocal']);
  });

  it('no deja una gracia mayor a la mitad de la frecuencia', () => {
    const parsed = previewRoundSchema.safeParse({
      ...round,
      frequencyMinutes: 60,
      graceMinutes: 40,
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.message).toContain('la mitad de la frecuencia');
  });
});

describe('errores de turnos al editar la franja', () => {
  const shifts = [{ startsAt: '2026-11-01T08:00:00.000Z', endsAt: '2026-11-01T16:00:00.000Z' }];

  it('pide confirmar los turnos sin ventana con el total y los primeros', () => {
    const body = {
      code: 'SHIFTS_WITHOUT_WINDOWS',
      message: 'Hay turnos sin ventana',
      timezone: 'America/Argentina/Cordoba',
      total: 3,
      shifts,
    };
    expect(shiftsWithoutWindowsErrorSchema.safeParse(body).success).toBe(true);
    expect(shiftsWithoutWindowsErrorSchema.safeParse({ ...body, total: 0 }).success).toBe(false);
  });

  it('distingue el 422 de turnos desalineados del de turnos sin ventana', () => {
    const body = {
      code: 'SHIFTS_MISALIGNED',
      message: 'Los turnos cortan una ventana',
      timezone: 'America/Argentina/Cordoba',
      total: 1,
      shifts,
    };
    expect(shiftsMisalignedErrorSchema.safeParse(body).success).toBe(true);
    expect(
      shiftsMisalignedErrorSchema.safeParse({ ...body, code: 'SHIFTS_WITHOUT_WINDOWS' }).success,
    ).toBe(false);
  });
});
