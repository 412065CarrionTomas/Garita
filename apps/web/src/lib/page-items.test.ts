import { DEFAULT_PAGE_SIZE, PAGE_SIZES, lastPage, pageItems, parsePageSize } from './page-items';

describe('parsePageSize', () => {
  it('acepta un tamaño que la API admite y vuelve al de siempre con cualquier otro valor', () => {
    expect(parsePageSize(String(PAGE_SIZES[1]))).toBe(PAGE_SIZES[1]);
    expect(parsePageSize('7')).toBe(DEFAULT_PAGE_SIZE);
    expect(parsePageSize(null)).toBe(DEFAULT_PAGE_SIZE);
  });
});

describe('lastPage', () => {
  it('cuenta las páginas y nunca baja de la 1', () => {
    expect(lastPage(25, 10)).toBe(3);
    expect(lastPage(20, 10)).toBe(2);
    expect(lastPage(0, 10)).toBe(1);
  });
});

describe('pageItems', () => {
  it.each([
    [[1], 1, 1],
    [[1, 2], 1, 2],
    [[1, 2, 3], 2, 3],
    [[1, 2, 'gap', 10], 1, 10],
    [[1, 2, 3, 4, 'gap', 10], 3, 10],
    [[1, 'gap', 4, 5, 6, 'gap', 10], 5, 10],
    [[1, 'gap', 8, 9, 10], 9, 10],
    [[1, 'gap', 9, 10], 10, 10],
  ])('muestra %j para la página %i de %i', (expected, page, total) => {
    expect(pageItems(page, total)).toEqual(expected);
  });

  it('corrige una página fuera de rango a la primera o a la última', () => {
    expect(pageItems(0, 5)).toEqual([1, 2, 'gap', 5]);
    expect(pageItems(99, 5)).toEqual([1, 'gap', 4, 5]);
  });
});
