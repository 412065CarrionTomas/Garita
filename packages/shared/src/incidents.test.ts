import { incidentListQuerySchema, incidentSortSchema } from './incidents';
import { shiftListQuerySchema } from './shifts/schemas';

describe('incidentListQuerySchema', () => {
  it('acota la página al mismo tope que el resto de los listados', () => {
    expect(incidentListQuerySchema.safeParse({ pagina: '100000' }).success).toBe(true);
    expect(incidentListQuerySchema.safeParse({ pagina: '100001' }).success).toBe(false);
  });

  it('acepta solo un orden de la lista', () => {
    expect(incidentSortSchema.safeParse('fecha:asc').success).toBe(true);
    expect(incidentSortSchema.safeParse('invalido').success).toBe(false);
    expect(incidentSortSchema.safeParse('fecha:desc ').success).toBe(false);
  });
});

describe('shiftListQuerySchema', () => {
  it('acota la página al tope de la API', () => {
    expect(shiftListQuerySchema.safeParse({ pagina: '100000' }).success).toBe(true);
    expect(shiftListQuerySchema.safeParse({ pagina: '999999999' }).success).toBe(false);
  });
});
