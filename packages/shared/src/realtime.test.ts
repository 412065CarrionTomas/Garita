import {
  incidentNewEventSchema,
  noticeNewEventSchema,
  noticeUpdatedEventSchema,
  panicUpdatedEventSchema,
  recordNewEventSchema,
  REALTIME_EVENTS,
  SOCKET_NAMESPACE,
  shiftUpdatedEventSchema,
} from './realtime';

describe('canal y nombres de eventos', () => {
  it('conecta al namespace de tiempo real y publica el nombre de cada evento', () => {
    expect(SOCKET_NAMESPACE).toBe('/tiempo-real');
    expect(REALTIME_EVENTS).toEqual({
      shiftUpdated: 'turno.actualizado',
      recordNew: 'registro.nuevo',
      incidentNew: 'incidente.nuevo',
      noticeNew: 'aviso.nuevo',
      noticeUpdated: 'aviso.actualizado',
      panicUpdated: 'panico.actualizado',
    });
  });
});

describe('payloads de eventos (solo identificadores)', () => {
  it('acepta el turno actualizado con su predio y rechaza uno sin turno', () => {
    expect(shiftUpdatedEventSchema.safeParse({ shiftId: 't1', siteId: 's1' }).success).toBe(true);
    expect(shiftUpdatedEventSchema.safeParse({ siteId: 's1' }).success).toBe(false);
  });

  it('acepta un registro nuevo con turno, punto y registro, y exige cada uno', () => {
    const record = { shiftId: 't1', siteId: 's1', checkpointId: 'p1', recordId: 'r1' };
    expect(recordNewEventSchema.safeParse(record).success).toBe(true);
    expect(recordNewEventSchema.safeParse({ ...record, checkpointId: undefined }).success).toBe(
      false,
    );
    expect(recordNewEventSchema.safeParse({ ...record, recordId: 7 }).success).toBe(false);
  });

  it('acepta un incidente nuevo con su id y predio', () => {
    expect(incidentNewEventSchema.safeParse({ incidentId: 'i1', siteId: 's1' }).success).toBe(true);
    expect(incidentNewEventSchema.safeParse({ incidentId: 'i1' }).success).toBe(false);
  });

  it('acepta un aviso nuevo con un tipo de notificación conocido y turno opcional', () => {
    expect(noticeNewEventSchema.safeParse({ kind: 'round_missed', siteId: 's1' }).success).toBe(
      true,
    );
    expect(
      noticeNewEventSchema.safeParse({ kind: 'shift_not_started', siteId: 's1', shiftId: 't1' })
        .success,
    ).toBe(true);
    expect(noticeNewEventSchema.safeParse({ kind: 'tipo_inventado', siteId: 's1' }).success).toBe(
      false,
    );
  });

  it('acepta un aviso actualizado y una alerta de pánico con su predio', () => {
    expect(noticeUpdatedEventSchema.safeParse({ noticeId: 'n1', siteId: 's1' }).success).toBe(true);
    expect(noticeUpdatedEventSchema.safeParse({ noticeId: 'n1' }).success).toBe(false);
    expect(panicUpdatedEventSchema.safeParse({ alertId: 'a1', siteId: 's1' }).success).toBe(true);
    expect(panicUpdatedEventSchema.safeParse({ siteId: 's1' }).success).toBe(false);
  });
});
