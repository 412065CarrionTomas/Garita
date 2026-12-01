/**
 * Eventos ya guardados a los que todavía les falta la ubicación. Vive solo en memoria: si la app se
 * cierra antes, el evento se envía igual, sin ubicación.
 */
const held = new Set<string>();

export function holdEvent(id: string): void {
  held.add(id);
}

export function releaseEvent(id: string): void {
  held.delete(id);
}

/** Los anteriores al primero retenido, para no enviar un cierre o una lectura antes que ese. */
export function sendableEvents<T extends { id: string }>(events: T[]): T[] {
  const index = events.findIndex((event) => held.has(event.id));
  return index === -1 ? events : events.slice(0, index);
}
