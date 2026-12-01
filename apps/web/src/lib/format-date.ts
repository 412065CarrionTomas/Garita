type DateInput = Date | string;

const toDate = (value: DateInput) => (typeof value === 'string' ? new Date(value) : value);
const yearIn = (value: Date, timeZone?: string) =>
  new Intl.DateTimeFormat('en', { timeZone, year: 'numeric' }).format(value);
/** Una fecha que no se entiende se muestra como guion, nunca como "Invalid Date". */
const formatOrDash = (value: DateInput, format: (date: Date) => string) => {
  const date = toDate(value);
  return Number.isNaN(date.getTime()) ? '—' : format(date);
};

/** "24/11, 08:06"; con año solo si no es el actual (en la zona dada, o la del navegador). */
export const shortDateTime = (value: DateInput, timeZone?: string) =>
  formatOrDash(value, (date) => {
    const sameYear = yearIn(date, timeZone) === yearIn(new Date(), timeZone);
    return date.toLocaleString('es-AR', {
      timeZone,
      day: '2-digit',
      month: '2-digit',
      ...(sameYear ? {} : { year: 'numeric' }),
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
  });

/** "24/11/2026, 08:06": la fecha completa, en 24 h y sin segundos. */
export const fullDateTime = (value: DateInput, timeZone?: string) =>
  formatOrDash(value, (date) =>
    date.toLocaleString('es-AR', {
      timeZone,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }),
  );

/** "24/11/2026". */
export const fullDate = (value: DateInput, timeZone?: string) =>
  formatOrDash(value, (date) =>
    date.toLocaleDateString('es-AR', {
      timeZone,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    }),
  );

/** "08:06". */
export const clockTime = (value: DateInput, timeZone?: string) =>
  formatOrDash(value, (date) =>
    date.toLocaleTimeString('es-AR', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }),
  );

/** "25/11, 08:00–16:00" si termina el mismo día; si no, "25/11, 22:00 – 26/11, 06:00". */
export function shortRange(startsAt: DateInput, endsAt: DateInput, timeZone?: string) {
  if ([startsAt, endsAt].some((value) => Number.isNaN(toDate(value).getTime()))) return '—';
  return fullDate(startsAt, timeZone) === fullDate(endsAt, timeZone)
    ? `${shortDateTime(startsAt, timeZone)}–${clockTime(endsAt, timeZone)}`
    : `${shortDateTime(startsAt, timeZone)} – ${shortDateTime(endsAt, timeZone)}`;
}

/** Demora legible: "45 s", "3 min 20 s", "2 h 05 min", "3 d 4 h". */
export function durationText(ms: number) {
  if (!Number.isFinite(ms)) return '—';
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${String(seconds)} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${String(minutes)} min ${String(seconds % 60)} s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${String(hours)} h ${String(minutes % 60).padStart(2, '0')} min`;
  return `${String(Math.floor(hours / 24))} d ${String(hours % 24)} h`;
}

/**
 * Fecha de calendario YYYY-MM-DD que existe (para no confiar en lo que trae la URL). Se compara
 * ida y vuelta: `Date` acepta el 31 de febrero y lo corre al 3 de marzo.
 */
export function isCalendarDate(value: string): boolean {
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
