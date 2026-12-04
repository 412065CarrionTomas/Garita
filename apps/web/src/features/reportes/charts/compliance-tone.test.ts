import { COMPLIANCE_THRESHOLD, niceMax, percentageTone, toneFill } from './compliance-tone';
import { failureFill } from './chart-theme';

it('redondea el tope del eje a cuatro tramos que cubren el máximo', () => {
  expect(niceMax(1214)).toBe(1600);
  expect(niceMax(42)).toBe(44);
  expect(niceMax(100)).toBe(120);
  expect(niceMax(0)).toBe(4);
  expect(niceMax(1)).toBe(4);
  expect(niceMax(4)).toBe(4);
  expect(niceMax(5)).toBe(8);
  expect(niceMax(13)).toBe(16);
});

it('marca como falla solo los cumplimientos por debajo del umbral', () => {
  expect(percentageTone(null)).toBe('ink');
  expect(percentageTone(COMPLIANCE_THRESHOLD - 0.1)).toBe('failure');
  expect(percentageTone(COMPLIANCE_THRESHOLD)).toBe('ink');
  expect(percentageTone(100)).toBe('ink');
});

it('asigna la trama de falla a las fallas y tinta a lo normal', () => {
  expect(toneFill.failure).toBe(failureFill);
  expect(toneFill.ink).toBe('var(--foreground)');
  expect(toneFill.delay).toBe('var(--warning)');
  expect(toneFill.muted).toBe('var(--muted-foreground)');
});
