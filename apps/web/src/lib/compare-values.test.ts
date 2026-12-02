import { compareValues, isEmpty } from './compare-values';

describe('compareValues', () => {
  it('ordena textos en español, con números naturales y sin distinguir mayúsculas', () => {
    expect(compareValues('Predio 2', 'Predio 10')).toBeLessThan(0);
    expect(compareValues('a', 'B')).toBeLessThan(0);
    expect(compareValues('Ana', 'ana')).toBe(0);
  });

  it('ordena números y fechas por valor y no por texto', () => {
    expect(compareValues('10', '9', 'number')).toBeGreaterThan(0);
    expect(compareValues(2, 10, 'number')).toBeLessThan(0);
    expect(compareValues('2026-11-02', '2026-10-31', 'date')).toBeGreaterThan(0);
    expect(compareValues(new Date('2026-01-01'), '2026-01-02', 'date')).toBeLessThan(0);
  });

  it('manda los vacíos y los valores inválidos al final, sin importar el orden', () => {
    expect(compareValues(null, 'a')).toBeGreaterThan(0);
    expect(compareValues('a', undefined)).toBeLessThan(0);
    expect(compareValues('', null)).toBe(0);
    expect(compareValues('abc', 5, 'number')).toBeGreaterThan(0);
    expect(compareValues('no es fecha', '2026-01-01', 'date')).toBeGreaterThan(0);
  });
});

describe('isEmpty', () => {
  it('considera vacío lo nulo, lo indefinido, el texto vacío y lo que no se puede leer', () => {
    expect(isEmpty(null)).toBe(true);
    expect(isEmpty(undefined)).toBe(true);
    expect(isEmpty('')).toBe(true);
    expect(isEmpty('abc', 'number')).toBe(true);
    expect(isEmpty('31/12', 'date')).toBe(true);
    expect(isEmpty('0', 'number')).toBe(false);
    expect(isEmpty('Ana')).toBe(false);
  });
});
