export function formatTime(value: string, timezone?: string): string {
  const options = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } as const;
  const date = new Date(value);
  try {
    return new Intl.DateTimeFormat('es-AR', {
      ...options,
      ...(timezone ? { timeZone: timezone } : {}),
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat('es-AR', options).format(date);
  }
}

/** "5 min", "2 h" o "2 h 5 min"; nunca menos de un minuto. */
export function formatDuration(milliseconds: number): string {
  const total = Math.max(1, Math.ceil(milliseconds / 60_000));
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return [hours && `${hours} h`, minutes && `${minutes} min`].filter(Boolean).join(' ');
}
