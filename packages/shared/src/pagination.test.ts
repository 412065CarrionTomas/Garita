import {
  DEFAULT_PAGE_SIZE,
  PAGE_SIZES,
  pageNumberSchema,
  pageSizeSchema,
  pageSizeValueSchema,
  searchTerms,
  sortDirectionSchema,
} from './pagination';

describe('tamaños de página', () => {
  it('ofrece 10, 20 y 50 filas y abre con 10', () => {
    expect(PAGE_SIZES).toEqual([10, 20, 50]);
    expect(DEFAULT_PAGE_SIZE).toBe(10);
  });

  it('acepta solo los tamaños ofrecidos, aun llegando como texto', () => {
    expect(pageSizeValueSchema.parse('20')).toBe(20);
    expect(pageSizeValueSchema.safeParse(15).success).toBe(false);
    expect(pageSizeValueSchema.safeParse(undefined).success).toBe(false);
  });

  it('usa el tamaño por defecto cuando no llega ninguno', () => {
    expect(pageSizeSchema.parse(undefined)).toBe(10);
    expect(pageSizeSchema.parse('50')).toBe(50);
  });
});

describe('número de página', () => {
  it('convierte el texto y usa la página 1 por defecto', () => {
    expect(pageNumberSchema.parse(undefined)).toBe(1);
    expect(pageNumberSchema.parse('3')).toBe(3);
  });

  it('rechaza páginas fuera de rango o no enteras', () => {
    expect(pageNumberSchema.safeParse(0).success).toBe(false);
    expect(pageNumberSchema.safeParse(100001).success).toBe(false);
    expect(pageNumberSchema.safeParse(1.5).success).toBe(false);
  });
});

describe('búsqueda y orden', () => {
  it('separa la búsqueda en palabras y descarta los espacios sobrantes', () => {
    expect(searchTerms('  juan   perez ')).toEqual(['juan', 'perez']);
    expect(searchTerms(undefined)).toEqual([]);
    expect(searchTerms('   ')).toEqual([]);
  });

  it('toma como máximo 8 palabras de búsqueda', () => {
    const nine = 'a b c d e f g h i';
    expect(searchTerms(nine)).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
  });

  it('ordena ascendente por defecto y acepta solo asc o desc', () => {
    expect(sortDirectionSchema.parse(undefined)).toBe('asc');
    expect(sortDirectionSchema.parse('desc')).toBe('desc');
    expect(sortDirectionSchema.safeParse('up').success).toBe(false);
  });
});
