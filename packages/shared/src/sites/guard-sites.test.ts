import { GUARD_SITES_LOOKBACK_DAYS, guardSiteSchema, guardSitesSchema } from './guard-sites';

const site = {
  id: 'predio-1',
  name: 'Depósito Norte',
  address: 'Ruta 9 km 12',
  latitude: -31.42,
  longitude: -64.18,
  accessInstructions: null,
  supervisors: ['Ana Paz'],
  rounds: [{ name: 'Nocturna', checkpoints: 6, versionId: null }],
  nextShiftAt: null,
};

describe('predios del vigilador', () => {
  it('muestra los predios de los últimos 90 días, con su próxima ronda', () => {
    expect(GUARD_SITES_LOOKBACK_DAYS).toBe(90);
    expect(guardSitesSchema.safeParse([site]).success).toBe(true);
    expect(
      guardSiteSchema.safeParse({
        ...site,
        nextShiftAt: '2026-12-02T23:00:00.000Z',
        rounds: [{ ...site.rounds[0], versionId: 'v3' }],
      }).success,
    ).toBe(true);
  });

  it('rechaza una cantidad de puntos que no es entera o un turno con fecha inválida', () => {
    expect(
      guardSiteSchema.safeParse({
        ...site,
        rounds: [{ name: 'Nocturna', checkpoints: 6.5, versionId: null }],
      }).success,
    ).toBe(false);
    expect(guardSiteSchema.safeParse({ ...site, nextShiftAt: 'mañana' }).success).toBe(false);
    expect(guardSitesSchema.safeParse([{ ...site, supervisors: 'Ana' }]).success).toBe(false);
  });
});
