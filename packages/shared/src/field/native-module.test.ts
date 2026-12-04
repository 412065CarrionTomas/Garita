import { monotonicClockSchema as reexported, nativeLocationSchema } from './native-module';
import { monotonicClockSchema } from './trusted-time';

const location = {
  latitude: -31.42,
  longitude: -64.18,
  accuracyMeters: 6,
  timestamp: '2026-11-01T10:00:00-03:00',
  simulation: 'not_simulated',
};

describe('ubicación que entrega el módulo nativo', () => {
  it('acepta una lectura con precisión y marca de tiempo con zona', () => {
    expect(nativeLocationSchema.safeParse(location).success).toBe(true);
    expect(nativeLocationSchema.safeParse({ ...location, simulation: 'unavailable' }).success).toBe(
      true,
    );
  });

  it('rechaza coordenadas fuera de rango, precisión negativa o marca de tiempo sin zona', () => {
    expect(nativeLocationSchema.safeParse({ ...location, latitude: -90.5 }).success).toBe(false);
    expect(nativeLocationSchema.safeParse({ ...location, longitude: 181 }).success).toBe(false);
    expect(nativeLocationSchema.safeParse({ ...location, accuracyMeters: -1 }).success).toBe(false);
    expect(
      nativeLocationSchema.safeParse({ ...location, timestamp: '2026-11-01T10:00:00' }).success,
    ).toBe(false);
    expect(nativeLocationSchema.safeParse({ ...location, simulation: 'falso' }).success).toBe(
      false,
    );
  });

  it('reexporta el reloj monotónico del módulo de tiempo confiable', () => {
    expect(reexported).toBe(monotonicClockSchema);
  });
});
