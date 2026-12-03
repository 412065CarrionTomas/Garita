import { elapsed, flagLabel, flagSeverity, gap } from './review-contracts';

describe('elapsed', () => {
  const now = Date.parse('2026-12-03T12:00:00Z');

  it('muestra minutos hasta una hora, horas hasta dos días y días después', () => {
    expect(elapsed(new Date(now - 12 * 60_000), now)).toBe('12 min');
    expect(elapsed(new Date(now - 3 * 3_600_000), now)).toBe('3 h');
    expect(elapsed(new Date(now - 50 * 3_600_000), now)).toBe('2 d');
  });

  it('un instante posterior a ahora cuenta como cero minutos', () => {
    expect(elapsed(new Date(now + 60_000), now)).toBe('0 min');
  });
});

describe('gap', () => {
  it('muestra segundos, minutos con segundos, horas con minutos y días con horas', () => {
    expect(gap(45)).toBe('45 s');
    expect(gap(260)).toBe('4 min 20 s');
    expect(gap(3600)).toBe('1 h');
    expect(gap(3900)).toBe('1 h 5 min');
    expect(gap(90_000)).toBe('1 d 1 h');
    expect(gap(172_800)).toBe('2 d');
  });
});

describe('flagSeverity y flagLabel', () => {
  it('una marca de tipo conocido usa su gravedad y su nombre', () => {
    expect(flagSeverity('simulated_location')).toBe('grave');
    expect(flagLabel('simulated_location')).toMatchObject({ label: 'Ubicación simulada' });
  });

  it('un tipo nuevo de la API se muestra tal cual, como leve', () => {
    expect(flagSeverity('tipo_nuevo')).toBe('leve');
    expect(flagLabel('tipo_nuevo')).toEqual({ label: 'tipo_nuevo', meaning: '' });
  });

  it('una causa concreta tiene su propio rótulo; las demás usan el general', () => {
    expect(flagLabel('location_unverifiable', 'no_gps_fix')).toMatchObject({
      label: 'Sin señal GPS',
    });
    expect(flagLabel('location_unverifiable', 'otra_causa')).toMatchObject({
      label: 'Ubicación sin verificar',
    });
    expect(flagLabel('out_of_range', null)).toMatchObject({ label: 'Fuera del radio' });
  });
});
