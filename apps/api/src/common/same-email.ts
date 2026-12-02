/**
 * Filtro por correo sin distinguir mayúsculas. Con `in` y no `equals`, que Prisma traduce a ILIKE
 * y toma el `_` del correo como comodín.
 */
export function sameEmail(email: string) {
  return { in: [email], mode: 'insensitive' as const };
}
