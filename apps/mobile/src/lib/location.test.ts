import {
  getCurrentLocation,
  getLocationCapabilities,
  LocationError,
  retainLocationUpdates,
  setNativeLocationModuleForTesting,
} from './location';

const sample = (simulation: 'simulated' | 'not_simulated' | 'unavailable') => ({
  latitude: -34,
  longitude: -58,
  accuracyMeters: 4,
  timestamp: '2026-10-13T12:00:00.000Z',
  simulation,
});
describe('getCurrentLocation', () => {
  afterEach(() => setNativeLocationModuleForTesting(undefined));
  it.each(['simulated', 'not_simulated', 'unavailable'] as const)(
    'validates simulation status %s',
    async (simulation) => {
      setNativeLocationModuleForTesting({
        getCurrentLocation: jest.fn().mockResolvedValue(sample(simulation)),
        getCapabilities: jest.fn(),
      });
      await expect(getCurrentLocation()).resolves.toMatchObject({ simulation });
    },
  );
  it('enforces the five second timeout', async () => {
    jest.useFakeTimers();
    setNativeLocationModuleForTesting({
      getCurrentLocation: jest.fn(() => new Promise(() => {})),
      getCapabilities: jest.fn(),
    });
    const pending = getCurrentLocation();
    jest.advanceTimersByTime(5000);
    await expect(pending).rejects.toMatchObject({ code: 'LOCATION_TIMEOUT' });
    jest.useRealTimers();
  });
  it('maps missing permission to a typed error', async () => {
    setNativeLocationModuleForTesting({
      getCurrentLocation: jest.fn().mockRejectedValue({ code: 'PERMISSION_DENIED' }),
      getCapabilities: jest.fn(),
    });
    await expect(getCurrentLocation()).rejects.toBeInstanceOf(LocationError);
  });
});

describe('retainLocationUpdates', () => {
  afterEach(() => setNativeLocationModuleForTesting(undefined));
  const module = () => ({ getCurrentLocation: jest.fn(), getCapabilities: jest.fn() });
  it('empieza con la primera pantalla y termina con la última', () => {
    const startLocationUpdates = jest.fn().mockResolvedValue(undefined);
    const stopLocationUpdates = jest.fn().mockResolvedValue(undefined);
    setNativeLocationModuleForTesting({ ...module(), startLocationUpdates, stopLocationUpdates });
    const first = retainLocationUpdates();
    const second = retainLocationUpdates();
    first();
    first();
    expect(startLocationUpdates).toHaveBeenCalledTimes(1);
    expect(stopLocationUpdates).not.toHaveBeenCalled();
    second();
    expect(stopLocationUpdates).toHaveBeenCalledTimes(1);
  });
  it('no falla con un módulo nativo anterior', () => {
    setNativeLocationModuleForTesting(module());
    expect(() => retainLocationUpdates()()).not.toThrow();
  });
});

describe('capacidades y fallos del módulo nativo', () => {
  afterEach(() => setNativeLocationModuleForTesting(undefined));

  it('devuelve las capacidades que informa el módulo nativo', async () => {
    const capabilities = { hasGps: true, supportsSimulationCheck: false };
    setNativeLocationModuleForTesting({
      getCurrentLocation: jest.fn(),
      getCapabilities: jest.fn().mockResolvedValue(capabilities),
    } as never);
    await expect(getLocationCapabilities()).resolves.toEqual(capabilities);
  });

  it('no se entera si el módulo rechaza al iniciar o al soltar la ubicación', async () => {
    const startLocationUpdates = jest.fn().mockRejectedValue(new Error('sin GPS'));
    const stopLocationUpdates = jest.fn().mockRejectedValue(new Error('ya soltado'));
    setNativeLocationModuleForTesting({
      getCurrentLocation: jest.fn(),
      getCapabilities: jest.fn(),
      startLocationUpdates,
      stopLocationUpdates,
    } as never);
    const release = retainLocationUpdates();
    expect(startLocationUpdates).toHaveBeenCalledTimes(1);
    expect(() => release()).not.toThrow();
    await Promise.resolve();
    expect(stopLocationUpdates).toHaveBeenCalledTimes(1);
  });

  it('si el módulo lanza al iniciar la ubicación, la lectura sigue disponible', () => {
    setNativeLocationModuleForTesting({
      getCurrentLocation: jest.fn(),
      getCapabilities: jest.fn(),
      startLocationUpdates: () => {
        throw new Error('módulo caído');
      },
    } as never);
    expect(() => retainLocationUpdates()()).not.toThrow();
  });

  it('no libera dos veces la misma retención', () => {
    const stopLocationUpdates = jest.fn().mockResolvedValue(undefined);
    setNativeLocationModuleForTesting({
      getCurrentLocation: jest.fn(),
      getCapabilities: jest.fn(),
      startLocationUpdates: jest.fn().mockResolvedValue(undefined),
      stopLocationUpdates,
    } as never);
    const release = retainLocationUpdates();
    release();
    release();
    expect(stopLocationUpdates).toHaveBeenCalledTimes(1);
  });
});
