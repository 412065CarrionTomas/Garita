import {
  SHIFT_LIST_ORDERS,
  SHIFT_LIST_STATES,
  shiftInputSchema,
  shiftListQuerySchema,
  shiftMisalignedErrorSchema,
  shiftOutputSchema,
} from './schemas';

const shift = {
  siteId: 'predio-1',
  guardId: null,
  startsAt: '2026-11-01T08:00:00-03:00',
  endsAt: '2026-11-01T16:00:00-03:00',
  roundIds: ['ronda-1'],
};

describe('alta de turno', () => {
  it('acepta un turno sin vigilador asignado de 8 horas con una ronda', () => {
    expect(shiftInputSchema.safeParse(shift).success).toBe(true);
    expect(shiftInputSchema.safeParse({ ...shift, guardId: 'vigilador-1' }).success).toBe(true);
  });

  it('exige entre 1 y 24 horas de duración', () => {
    const tooShort = shiftInputSchema.safeParse({ ...shift, endsAt: '2026-11-01T08:30:00-03:00' });
    expect(tooShort.success).toBe(false);
    expect(tooShort.error?.issues[0]?.path).toEqual(['endsAt']);
    expect(tooShort.error?.issues[0]?.message).toBe('El turno debe durar de 1 a 24 horas.');
    const tooLong = shiftInputSchema.safeParse({ ...shift, endsAt: '2026-11-02T09:00:00-03:00' });
    expect(tooLong.success).toBe(false);
    expect(tooLong.error?.issues[0]?.message).toBe('El turno debe durar de 1 a 24 horas.');
  });

  it('no repite una ronda ni deja el turno sin rondas', () => {
    const repeated = shiftInputSchema.safeParse({ ...shift, roundIds: ['ronda-1', 'ronda-1'] });
    expect(repeated.success).toBe(false);
    expect(repeated.error?.issues[0]?.path).toEqual(['roundIds']);
    expect(repeated.error?.issues[0]?.message).toBe('No se pueden repetir rondas.');
    expect(shiftInputSchema.safeParse({ ...shift, roundIds: [] }).success).toBe(false);
  });

  it('rechaza un vigilador con id vacío o una fecha sin zona horaria', () => {
    expect(shiftInputSchema.safeParse({ ...shift, guardId: '' }).success).toBe(false);
    expect(shiftInputSchema.safeParse({ ...shift, startsAt: '2026-11-01T08:00:00' }).success).toBe(
      false,
    );
  });
});

describe('turnos en el listado', () => {
  it('agrupa los estados para el filtro y publica el orden', () => {
    expect(Object.keys(SHIFT_LIST_STATES)).toEqual([
      'programado',
      'en_curso',
      'finalizado',
      'problema',
      'cancelado',
    ]);
    expect(SHIFT_LIST_ORDERS).toEqual(['inicio:asc', 'inicio:desc', 'predio:asc', 'predio:desc']);
  });

  it('lista por defecto los más recientes primero, 10 por página', () => {
    expect(shiftListQuerySchema.parse({})).toMatchObject({
      orden: 'inicio:desc',
      pagina: 1,
      porPagina: 10,
    });
    expect(shiftListQuerySchema.safeParse({ estado: 'finalizado' }).success).toBe(true);
    expect(shiftListQuerySchema.safeParse({ estado: 'closed' }).success).toBe(false);
    expect(shiftListQuerySchema.safeParse({ orden: 'vigilador:asc' }).success).toBe(false);
  });
});

describe('respuestas del turno', () => {
  it('describe el turno creado con su fecha de servicio y estado', () => {
    const output = {
      id: 't1',
      siteId: 'predio-1',
      companyId: 'empresa-1',
      startsAt: '2026-11-01T08:00:00-03:00',
      endsAt: '2026-11-01T16:00:00-03:00',
      serviceDate: '2026-11-01',
      status: 'cancelled_by_suspension',
    };
    expect(shiftOutputSchema.safeParse(output).success).toBe(true);
    expect(shiftOutputSchema.safeParse({ ...output, status: 'closed' }).success).toBe(false);
    expect(shiftOutputSchema.safeParse({ ...output, serviceDate: '01/11/2026' }).success).toBe(
      false,
    );
  });

  it('explica el 400 con los bordes del turno que caen dentro de una ventana', () => {
    const body = {
      code: 'SHIFT_MISALIGNED_WITH_ROUND',
      message: 'El turno corta una ventana',
      misaligned: [
        {
          roundId: 'ronda-1',
          roundName: 'Nocturna',
          border: 'start',
          label: 'Inicio 08:00',
          previousBorderUtc: '2026-11-01T10:00:00.000Z',
          nextBorderUtc: '2026-11-01T11:00:00.000Z',
        },
      ],
    };
    expect(shiftMisalignedErrorSchema.safeParse(body).success).toBe(true);
    expect(
      shiftMisalignedErrorSchema.safeParse({
        ...body,
        misaligned: [{ ...body.misaligned[0], border: 'middle' }],
      }).success,
    ).toBe(false);
    expect(shiftMisalignedErrorSchema.safeParse({ ...body, code: 'OTRO' }).success).toBe(false);
  });
});
