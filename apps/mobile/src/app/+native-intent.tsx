/**
 * Una etiqueta leída con la app fuera del lector llega como enlace `garita:nfc?…`. No es una
 * pantalla: se va al inicio (con un turno en curso, la Ronda), donde sí se registra.
 */
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  return /^(?:garita:)?\/*nfc\?/.test(path) ? '/' : path;
}
