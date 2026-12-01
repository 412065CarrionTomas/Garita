// Los mismos tamaños que acepta la API: si difieren, la lista respondería 400.
import { DEFAULT_PAGE_SIZE, PAGE_SIZES, type PageSize } from '@garita/shared';
export { DEFAULT_PAGE_SIZE, PAGE_SIZES, type PageSize };

/** Tamaño pedido en la URL; uno que la API no acepta vuelve al de siempre. */
export const parsePageSize = (raw: string | null): PageSize =>
  PAGE_SIZES.find((size) => String(size) === raw) ?? DEFAULT_PAGE_SIZE;

/** Última página que existe (al menos la 1, aunque no haya nada). */
export const lastPage = (total: number, pageSize: number) =>
  Math.max(1, Math.ceil(total / pageSize));

/**
 * Páginas a mostrar: primera … anterior, actual, siguiente … última. Solo aparece lo que existe y
 * "…" solo si se saltea alguna página (en la 1: 1, 2 … última; en la 3: 1, 2, 3, 4 … última).
 */
export function pageItems(page: number, total: number): (number | 'gap')[] {
  const current = Math.min(Math.max(1, page), Math.max(1, total));
  const items: (number | 'gap')[] = [];
  if (current > 2) items.push(1);
  if (current > 3) items.push('gap');
  if (current > 1) items.push(current - 1);
  items.push(current);
  if (current < total) items.push(current + 1);
  if (current < total - 2) items.push('gap');
  if (current < total - 1) items.push(total);
  return items;
}
