import { z } from 'zod';

/** Tamaños de página que ofrecen los listados paginados en el backend. */
export const PAGE_SIZES = [3, 5, 10, 20, 50] as const;
export type PageSize = (typeof PAGE_SIZES)[number];
/** Con cuántas filas abre todo listado del panel. */
export const DEFAULT_PAGE_SIZE: PageSize = 10;
/** Tamaño pedido, sin valor por defecto: para listados que también se piden sin paginar. */
export const pageSizeValueSchema = z.coerce
  .number()
  .pipe(z.union(PAGE_SIZES.map((size) => z.literal(size))));
export const pageSizeSchema = pageSizeValueSchema.default(DEFAULT_PAGE_SIZE);

/** Página pedida; el tope evita que el desplazamiento desborde y la API responda 500. */
export const pageNumberSchema = z.coerce.number().int().min(1).max(100000).default(1);

/** Hasta 8 palabras de búsqueda: cada una suma un filtro por campo a la consulta. */
export const searchTerms = (buscar?: string) =>
  (buscar ?? '').split(/\s+/).filter(Boolean).slice(0, 8);

/** Sentido del orden elegido en el encabezado de una columna. */
export const sortDirectionSchema = z.enum(['asc', 'desc']).default('asc');
