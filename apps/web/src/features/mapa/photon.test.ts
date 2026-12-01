import { parsePhoton, parseSiteAddress, parseStreetAddress } from './photon';

describe('parsePhoton', () => {
  it('convierte una respuesta válida en sugerencias con [lng, lat] invertido', () => {
    const suggestions = parsePhoton({
      features: [
        {
          geometry: { coordinates: [-64.18, -31.42] },
          properties: {
            street: 'Av. Colón',
            housenumber: '1200',
            city: 'Córdoba',
            state: 'Córdoba',
          },
        },
      ],
    });
    expect(suggestions).toEqual([
      { label: 'Av. Colón 1200, Córdoba', latitude: -31.42, longitude: -64.18 },
    ]);
  });

  it('devuelve una lista vacía si la respuesta no cumple el esquema', () => {
    expect(parsePhoton({ features: [{ geometry: { coordinates: 'roto' } }] })).toEqual([]);
    expect(parsePhoton(null)).toEqual([]);
  });
});

describe('parseStreetAddress', () => {
  const feature = (lng: number, lat: number, properties: Record<string, string>) => ({
    geometry: { coordinates: [lng, lat] },
    properties,
  });
  // 0,0001° de latitud ≈ 11 m.
  it('devuelve calle y número del domicilio más cercano dentro del radio', () => {
    const body = {
      features: [
        feature(-64.18, -31.4202, { street: 'Av. Colón', housenumber: '1250' }),
        feature(-64.18, -31.4201, { street: 'Av. Colón', housenumber: '1200' }),
      ],
    };
    expect(parseStreetAddress(body, -31.42, -64.18, 30)).toBe('Av. Colón 1200');
  });

  it('no usa una calle sin número ni un domicilio fuera del radio', () => {
    const body = {
      features: [
        feature(-64.18, -31.42, { street: 'Ruta 5' }),
        feature(-64.18, -31.421, { street: 'Los Álamos', housenumber: '40' }),
      ],
    };
    expect(parseStreetAddress(body, -31.42, -64.18, 30)).toBeNull();
    expect(parseStreetAddress(null, -31.42, -64.18, 30)).toBeNull();
  });
});

describe('parseSiteAddress', () => {
  const feature = (lat: number, properties: Record<string, string>) => ({
    geometry: { coordinates: [-64.18, lat] },
    properties: { city: 'Córdoba', ...properties },
  });
  const street = feature(-31.42, { type: 'street', name: 'Victorica' });

  it('prefiere el domicilio cercano a la calle sin altura', () => {
    const house = feature(-31.4202, { type: 'house', street: 'Victorica', housenumber: '2689' });
    expect(parseSiteAddress({ features: [street, house] }, -31.42, -64.18)?.label).toBe(
      'Victorica 2689, Córdoba',
    );
  });

  it('sin domicilio a menos de 50 m devuelve la calle sin altura; sin calles, null', () => {
    const far = feature(-31.421, { type: 'house', street: 'Policastro', housenumber: '4071' });
    expect(parseSiteAddress({ features: [far, street] }, -31.42, -64.18)?.label).toBe(
      'Victorica, Córdoba',
    );
    expect(parseSiteAddress({ features: [far] }, -31.42, -64.18)?.label).toBe(
      'Policastro, Córdoba',
    );
    expect(
      parseSiteAddress({ features: [feature(-31.42, { name: 'Plaza' })] }, -31.42, -64.18),
    ).toBeNull();
    expect(parseSiteAddress(null, -31.42, -64.18)).toBeNull();
  });
});
