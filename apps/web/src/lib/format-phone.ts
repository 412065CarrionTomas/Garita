/** Características argentinas de tres cifras; las demás tienen cuatro, salvo el 11. */
const THREE_DIGIT_AREAS = new Set(
  (
    '220 221 223 230 236 237 249 260 261 263 264 266 280 291 294 297 298 299 336 341 342 343 ' +
    '345 348 351 353 358 362 364 370 376 379 380 381 383 385 387 388'
  ).split(' '),
);

/**
 * Un mismo formato para los teléfonos argentinos, se hayan cargado como se hayan cargado:
 * "+54 9 351 5300101" o "0351 7529494". Lo que no se reconoce se muestra tal cual.
 */
export function formatPhone(phone: string): string {
  const match = /^(54)?(9)?(0)?(\d{10})$/.exec(phone.replace(/\D/g, ''));
  if (!match) return phone;
  const [, country, mobile, trunk, number = ''] = match;
  const length = number.startsWith('11') ? 2 : THREE_DIGIT_AREAS.has(number.slice(0, 3)) ? 3 : 4;
  return [
    country ? '+54' : '',
    mobile ? '9' : '',
    `${trunk && !country ? '0' : ''}${number.slice(0, length)}`,
    number.slice(length),
  ]
    .filter(Boolean)
    .join(' ');
}
