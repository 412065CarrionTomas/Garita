import {
  fetchSiteAddress,
  fetchStreetAddress,
  parsePhoton,
  parseSiteAddress,
  parseStreetAddress,
} from './photon';

const LAT = -31.4;
const LNG = -64.2;

/** Un feature de Photon. Las coordenadas van en [lng, lat], como manda Photon. */
function feature(lat: number, lng: number, properties: Record<string, string | undefined>) {
  return { geometry: { coordinates: [lng, lat] }, properties };
}

function photonBody(...features: ReturnType<typeof feature>[]) {
  return { features };
}

// Un grado de latitud son unos 111 km: 0.0001 grados rondan los 11 m.
const near = (metres: number) => LAT + metres / 111_000;

const mockFetch = jest.mocked(fetch);
function respond(ok: boolean, body: unknown) {
  mockFetch.mockResolvedValueOnce({ ok, json: () => Promise.resolve(body) } as Response);
}

/** URL del último pedido a Photon: falla si no hubo pedido o si no se armó como URL. */
function requestedUrl(): string {
  const [call] = mockFetch.mock.calls;
  const [input] = call ?? [];
  if (!(input instanceof URL)) throw new Error('Photon no recibió una URL');
  return input.href;
}

beforeEach(() => {
  mockFetch.mockReset();
});

describe('parsePhoton, nombres', () => {
  it('no repite partes y usa un texto de respaldo cuando el lugar no tiene nombre', () => {
    const [sin, repetido] = parsePhoton(
      photonBody(feature(LAT, LNG, {}), feature(LAT, LNG, { name: 'Córdoba', city: 'Córdoba' })),
    );
    expect(sin?.label).toBe('Ubicación sin nombre');
    expect(repetido?.label).toBe('Córdoba');
  });
});

describe('parseStreetAddress', () => {
  it('devuelve la calle y número más cercana dentro del radio', () => {
    const body = photonBody(
      feature(near(5), LNG, { street: 'Av. Colón', housenumber: '1200' }),
      feature(near(2), LNG, { street: 'Rivera Indarte', housenumber: '40' }),
      feature(LAT, LNG, { street: 'Sin número' }),
    );
    expect(parseStreetAddress(body, LAT, LNG, 30)).toBe('Rivera Indarte 40');
  });

  it('descarta un domicilio fuera del radio, una respuesta inválida o sin domicilios', () => {
    expect(
      parseStreetAddress(
        photonBody(feature(near(500), LNG, { street: 'Lejos', housenumber: '1' })),
        LAT,
        LNG,
        30,
      ),
    ).toBeNull();
    expect(parseStreetAddress({ features: 'roto' }, LAT, LNG, 30)).toBeNull();
    expect(parseStreetAddress(photonBody(feature(LAT, LNG, {})), LAT, LNG, 30)).toBeNull();
  });
});

describe('parseSiteAddress', () => {
  it('toma el domicilio con altura más cercano y la línea completa con ciudad y provincia', () => {
    const address = parseSiteAddress(
      photonBody(
        feature(near(20), LNG, {
          street: 'Av. Colón',
          housenumber: '1200',
          city: 'Córdoba',
          state: 'Córdoba',
        }),
      ),
      LAT,
      LNG,
    );
    expect(address).toEqual({
      street: 'Av. Colón',
      hasNumber: true,
      label: 'Av. Colón 1200, Córdoba, Córdoba',
    });
  });

  it('sin altura cerca, da la calle más cercana sin número', () => {
    const address = parseSiteAddress(
      photonBody(
        feature(near(80), LNG, { type: 'street', name: 'Belgrano', housenumber: '300' }),
        feature(near(120), LNG, { street: 'Lejana', housenumber: '9', city: 'Córdoba' }),
      ),
      LAT,
      LNG,
    );
    expect(address).toEqual({ street: 'Belgrano', hasNumber: false, label: 'Belgrano' });
  });

  it('con una altura lejana y una calle cercana, usa la calle cercana', () => {
    const address = parseSiteAddress(
      photonBody(
        feature(near(120), LNG, { street: 'Lejos', housenumber: '5' }),
        feature(near(10), LNG, { street: 'Cerca', city: 'Córdoba' }),
      ),
      LAT,
      LNG,
    );
    expect(address).toEqual({ street: 'Cerca', hasNumber: false, label: 'Cerca, Córdoba' });
  });

  it('sin calles o con una respuesta inválida, no hay domicilio', () => {
    expect(parseSiteAddress(photonBody(feature(LAT, LNG, { name: 'Plaza' })), LAT, LNG)).toBeNull();
    expect(parseSiteAddress(42, LAT, LNG)).toBeNull();
  });
});

describe('búsquedas a Photon', () => {
  it('fetchStreetAddress consulta la búsqueda inversa y lee la calle más cercana', async () => {
    respond(true, photonBody(feature(LAT, LNG, { street: 'Duarte Quirós', housenumber: '50' })));
    await expect(fetchStreetAddress(LAT, LNG)).resolves.toBe('Duarte Quirós 50');
    const url = requestedUrl();
    expect(url.startsWith('https://photon.komoot.io/reverse?')).toBe(true);
    expect(url).toContain(`lat=${String(LAT)}`);
    expect(url).toContain('radius=0.03');
  });

  it('fetchStreetAddress no arma el pedido si el plazo ya venció', async () => {
    const expired = AbortSignal.abort();
    await expect(fetchStreetAddress(LAT, LNG, expired)).resolves.toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('si Photon responde con error o no responde, no hay dirección', async () => {
    respond(false, {});
    await expect(fetchStreetAddress(LAT, LNG)).resolves.toBeNull();
    mockFetch.mockRejectedValueOnce(new TypeError('sin red'));
    await expect(fetchStreetAddress(LAT, LNG)).resolves.toBeNull();
  });

  it('fetchSiteAddress lee el domicilio del predio', async () => {
    respond(true, photonBody(feature(LAT, LNG, { street: 'Obispo Trejo', housenumber: '10' })));
    await expect(fetchSiteAddress(LAT, LNG, new AbortController().signal)).resolves.toEqual({
      street: 'Obispo Trejo',
      hasNumber: true,
      label: 'Obispo Trejo 10',
    });
    expect(requestedUrl()).toContain('radius=0.15');
  });

  it('fetchSiteAddress descarta la respuesta si el plazo venció mientras tanto', async () => {
    const controller = new AbortController();
    mockFetch.mockImplementationOnce(() => {
      controller.abort();
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve(photonBody(feature(LAT, LNG, { street: 'Tarde' }))),
      } as Response);
    });
    await expect(fetchSiteAddress(LAT, LNG, controller.signal)).resolves.toBeNull();
  });
});
