import {
  DEFAULT_SPEED_KMH,
  DEFAULT_SPEED_PROFILE,
  DEFAULT_SPEEDS_KMH,
  FLAG_SEVERITY,
  flagResponseSchema,
  MAX_SPEED_KMH,
  MIN_SPEED_KMH,
  RECORD_FLAG_LABELS,
  RECORD_FLAG_SEVERITIES,
  RECORD_FLAG_TYPES,
  recordFlagSeveritySchema,
  recordFlagTypeSchema,
  SPEED_PROFILES,
  speedKmhSchema,
  speedProfileSchema,
  shiftRecordsResponseSchema,
  updateSiteSpeedSchema,
} from './types';

describe('marcas de registros', () => {
  it('clasifica cada marca con una gravedad del catálogo y con su etiqueta para el panel', () => {
    expect(RECORD_FLAG_SEVERITIES).toEqual(['grave', 'media', 'leve']);
    for (const type of RECORD_FLAG_TYPES) {
      expect(RECORD_FLAG_SEVERITIES).toContain(FLAG_SEVERITY[type]);
      expect(RECORD_FLAG_LABELS[type].label).not.toBe('');
      expect(RECORD_FLAG_LABELS[type].meaning).not.toBe('');
    }
    expect(FLAG_SEVERITY.replayed_read).toBe('grave');
    expect(FLAG_SEVERITY.location_unverifiable).toBe('leve');
    expect(RECORD_FLAG_LABELS.replayed_read.label).toBe('Lectura repetida');
  });

  it('acepta solo marcas y gravedades conocidas', () => {
    expect(recordFlagTypeSchema.safeParse('simulated_location').success).toBe(true);
    expect(recordFlagTypeSchema.safeParse('gps_falso').success).toBe(false);
    expect(recordFlagSeveritySchema.safeParse('media').success).toBe(true);
    expect(recordFlagSeveritySchema.safeParse('critica').success).toBe(false);
  });

  const flag = {
    id: 'f1',
    type: 'out_of_range',
    severity: 'media',
    createdAt: '2026-11-01T10:00:00.000Z',
  };

  it('acepta una marca con motivo o detalle opcionales y rechaza un tipo desconocido', () => {
    expect(flagResponseSchema.safeParse(flag).success).toBe(true);
    expect(
      flagResponseSchema.safeParse({ ...flag, reason: null, details: { metros: 340 } }).success,
    ).toBe(true);
    expect(flagResponseSchema.safeParse({ ...flag, type: 'otro' }).success).toBe(false);
  });

  it('lista los registros del turno con su ubicación y sus marcas', () => {
    const record = {
      id: 'reg-1',
      recordId: 'rec-1',
      shiftId: 't1',
      checkpointId: 'p1',
      method: 'nfc',
      occurredAtDevice: '2026-11-01T10:00:00.000Z',
      receivedAt: '2026-11-01T10:00:05.000Z',
      locationStatus: 'ok',
      latitude: -31.4,
      longitude: -64.1,
      accuracyMeters: 8,
      simulation: 'not_simulated',
      phoneNfc: 'on',
      outOfWindow: false,
      countsForCompliance: true,
      flags: [flag],
    };
    const response = { shiftId: 't1', phoneWithoutNfc: false, records: [record] };
    expect(shiftRecordsResponseSchema.safeParse(response).success).toBe(true);
    expect(
      shiftRecordsResponseSchema.safeParse({
        ...response,
        records: [{ ...record, locationStatus: 'lost', flags: [] }],
      }).success,
    ).toBe(false);
  });
});

describe('velocidad de la ronda y del predio', () => {
  it('publica los perfiles, sus velocidades por defecto y los límites', () => {
    expect(SPEED_PROFILES).toEqual(['walking', 'bicycle', 'vehicle', 'custom']);
    expect(DEFAULT_SPEED_PROFILE).toBe('walking');
    expect(DEFAULT_SPEED_KMH).toBe(10);
    expect(DEFAULT_SPEEDS_KMH).toEqual({ walking: 10, bicycle: 25, vehicle: 60 });
    expect(MIN_SPEED_KMH).toBe(5);
    expect(MAX_SPEED_KMH).toBe(120);
    expect(speedProfileSchema.safeParse('moto').success).toBe(false);
  });

  it('convierte la velocidad desde texto y la acota con mensaje', () => {
    expect(speedKmhSchema.parse('30')).toBe(30);
    const tooSlow = speedKmhSchema.safeParse(4);
    expect(tooSlow.success).toBe(false);
    expect(tooSlow.error?.issues[0]?.message).toBe('La velocidad mínima permitida es 5 km/h');
    const tooFast = speedKmhSchema.safeParse(121);
    expect(tooFast.error?.issues[0]?.message).toBe('La velocidad máxima permitida es 120 km/h');
    expect(speedKmhSchema.safeParse(12.5).success).toBe(false);
  });

  it('exige velocidad en km/h solo con el perfil personalizado', () => {
    expect(updateSiteSpeedSchema.safeParse({ maxSpeedProfile: 'vehicle' }).success).toBe(true);
    expect(
      updateSiteSpeedSchema.safeParse({ maxSpeedProfile: 'custom', maxSpeedKmh: 40 }).success,
    ).toBe(true);
    const missing = updateSiteSpeedSchema.safeParse({ maxSpeedProfile: 'custom' });
    expect(missing.success).toBe(false);
    expect(missing.error?.issues[0]?.path).toEqual(['maxSpeedKmh']);
    expect(missing.error?.issues[0]?.message).toBe(
      'El perfil personalizado requiere indicar la velocidad en km/h',
    );
    expect(
      updateSiteSpeedSchema.safeParse({ maxSpeedProfile: 'bicycle', maxSpeedKmh: 3 }).success,
    ).toBe(false);
  });
});
