import {
  checkpointArrangementInputSchema,
  checkpointInputSchema,
  checkpointListQuerySchema,
  checkpointResponseSchema,
  checkpointsResponseSchema,
} from './checkpoints';

it('devuelve las coordenadas como número aunque la API las mande como texto', () => {
  const [point] = checkpointsResponseSchema.parse([
    {
      id: 'a',
      siteId: 's',
      name: 'Alfa',
      latitude: '-31.3504',
      longitude: '-64.287',
      toleranceRadiusMeters: 30,
      stickerLocation: null,
      isIndoor: false,
      qrVersion: 1,
      status: 'active',
    },
  ]);
  // Rondas suma coordenadas de esta caché: con texto, el punto medio daba NaN.
  expect(point?.latitude).toBe(-31.3504);
  expect(point?.longitude).toBe(-64.287);
});

describe('alta de un punto', () => {
  const base = { name: '  Alfa  ', latitude: -31.4, longitude: -64.1 };

  it('usa 30 m de tolerancia, interior en falso y sin dirección si no se mandan', () => {
    const parsed = checkpointInputSchema.parse(base);
    expect(parsed).toMatchObject({ name: 'Alfa', toleranceRadiusMeters: 30, isIndoor: false });
    expect(parsed.address).toBeUndefined();
  });

  it('guarda la dirección recortada y convierte la vacía en null', () => {
    expect(checkpointInputSchema.parse({ ...base, address: '  Calle 1 N° 200  ' }).address).toBe(
      'Calle 1 N° 200',
    );
    expect(checkpointInputSchema.parse({ ...base, address: '   ' }).address).toBeNull();
    expect(checkpointInputSchema.parse({ ...base, address: null }).address).toBeNull();
  });

  it('rechaza nombre vacío, tolerancia fuera de 10 a 200 m y coordenadas fuera de rango', () => {
    expect(checkpointInputSchema.safeParse({ ...base, name: '   ' }).success).toBe(false);
    expect(checkpointInputSchema.safeParse({ ...base, toleranceRadiusMeters: 9 }).success).toBe(
      false,
    );
    expect(checkpointInputSchema.safeParse({ ...base, toleranceRadiusMeters: 201 }).success).toBe(
      false,
    );
    expect(checkpointInputSchema.safeParse({ ...base, toleranceRadiusMeters: 12.5 }).success).toBe(
      false,
    );
    expect(checkpointInputSchema.safeParse({ ...base, latitude: 91 }).success).toBe(false);
    expect(checkpointInputSchema.safeParse({ ...base, longitude: -181 }).success).toBe(false);
  });

  it('rechaza una dirección de más de 300 caracteres', () => {
    expect(checkpointInputSchema.safeParse({ ...base, address: 'x'.repeat(301) }).success).toBe(
      false,
    );
  });
});

describe('nuevo orden de los puntos', () => {
  const point = { id: 'p1', latitude: -31.4, longitude: -64.1 };

  it('acepta el orden con la dirección opcional y la confirmación de lejanía', () => {
    const parsed = checkpointArrangementInputSchema.parse({
      puntos: [point, { ...point, id: 'p2', address: '' }],
      confirmFarLocation: true,
    });
    expect(parsed.puntos[1]?.address).toBeNull();
    expect(parsed.confirmFarLocation).toBe(true);
  });

  it('exige al menos un punto, como mucho 500 y un id', () => {
    expect(checkpointArrangementInputSchema.safeParse({ puntos: [] }).success).toBe(false);
    expect(
      checkpointArrangementInputSchema.safeParse({
        puntos: Array.from({ length: 501 }, (_, i) => ({ ...point, id: `p${String(i)}` })),
      }).success,
    ).toBe(false);
    expect(
      checkpointArrangementInputSchema.safeParse({ puntos: [{ ...point, id: '' }] }).success,
    ).toBe(false);
    expect(
      checkpointArrangementInputSchema.safeParse({ puntos: [{ id: 'p1', latitude: 1 }] }).success,
    ).toBe(false);
  });
});

describe('punto en la respuesta y consulta de puntos', () => {
  const point = {
    id: 'a',
    siteId: 's',
    name: 'Alfa',
    latitude: '-31.5',
    longitude: '-64.2',
    toleranceRadiusMeters: 30,
    stickerLocation: null,
    isIndoor: false,
    qrVersion: 1,
    status: 'active',
  };

  it('convierte las coordenadas en número y tolera campos extra del backend', () => {
    const parsed = checkpointResponseSchema.parse({ ...point, tagType: 'nfc_secure', extra: true });
    expect(parsed.latitude).toBe(-31.5);
    expect(parsed.longitude).toBe(-64.2);
    expect(parsed.tagType).toBe('nfc_secure');
    expect(parsed).toMatchObject({ extra: true });
  });

  it('rechaza un tipo de marca desconocido, un estado inválido o una versión QR no entera', () => {
    expect(checkpointResponseSchema.safeParse({ ...point, tagType: 'barcode' }).success).toBe(
      false,
    );
    expect(checkpointResponseSchema.safeParse({ ...point, status: 'pausado' }).success).toBe(false);
    expect(checkpointResponseSchema.safeParse({ ...point, qrVersion: 1.5 }).success).toBe(false);
    expect(checkpointsResponseSchema.safeParse([point, { id: 'x' }]).success).toBe(false);
  });

  it('lee la lista de puntos desde la URL separada por comas', () => {
    expect(checkpointListQuerySchema.parse({ puntos: 'a,,b' }).puntos).toEqual(['a', 'b']);
    expect(checkpointListQuerySchema.parse({ puntos: '' }).puntos).toEqual([]);
    expect(checkpointListQuerySchema.parse({ puntos: ['a'] }).puntos).toEqual(['a']);
    expect(checkpointListQuerySchema.parse({}).puntos).toBeUndefined();
  });
});
