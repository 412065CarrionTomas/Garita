import {
  clockTime,
  durationText,
  fullDate,
  fullDateTime,
  isCalendarDate,
  shortDateTime,
  shortRange,
} from './format-date';
import { formatPhone } from './format-phone';

const TZ = 'America/Argentina/Buenos_Aires';

it('escribe fechas en 24 h y sin segundos', () => {
  const thisYear = new Date().getFullYear();
  expect(shortDateTime(`${String(thisYear)}-06-10T20:05:40Z`, TZ)).toMatch(/^10\/0?6, 17:05$/);
  expect(shortDateTime('2020-06-10T20:05:40Z', TZ)).toBe('10/06/2020, 17:05');
  expect(shortDateTime('no es fecha', TZ)).toBe('—');
  expect(fullDateTime('2020-06-10T20:05:40Z', TZ)).toBe('10/06/2020, 17:05');
});

it('acorta el rango que empieza y termina el mismo día', () => {
  expect(shortRange('2020-06-10T11:00:00Z', '2020-06-10T19:00:00Z', TZ)).toBe(
    '10/06/2020, 08:00–16:00',
  );
  expect(shortRange('2020-06-11T01:00:00Z', '2020-06-11T09:00:00Z', TZ)).toBe(
    '10/06/2020, 22:00 – 11/06/2020, 06:00',
  );
});

it('no muestra "Invalid Date" con una fecha que no se entiende', () => {
  expect(fullDateTime('no es fecha', TZ)).toBe('—');
  expect(fullDate('no es fecha', TZ)).toBe('—');
  expect(clockTime('no es fecha', TZ)).toBe('—');
  expect(shortRange('no es fecha', 'no es fecha', TZ)).toBe('—');
  expect(shortRange('2020-06-10T11:00:00Z', 'no es fecha', TZ)).toBe('—');
});

it('escribe demoras legibles', () => {
  expect(durationText(45_000)).toBe('45 s');
  expect(durationText(200_000)).toBe('3 min 20 s');
  expect(durationText(7_500_000)).toBe('2 h 05 min');
  expect(durationText(76 * 3_600_000)).toBe('3 d 4 h');
  expect(durationText(Number.NaN)).toBe('—');
});

it('reconoce solo fechas que existen', () => {
  expect(isCalendarDate('2026-02-28')).toBe(true);
  expect(isCalendarDate('2026-02-31')).toBe(false);
  expect(isCalendarDate('')).toBe(false);
});

it('unifica los teléfonos argentinos y deja igual lo que no reconoce', () => {
  expect(formatPhone('+5493515300101')).toBe('+54 9 351 5300101');
  expect(formatPhone('+54 9 351 5300101')).toBe('+54 9 351 5300101');
  expect(formatPhone('03517529494')).toBe('0351 7529494');
  expect(formatPhone('+5491155554444')).toBe('+54 9 11 55554444');
  expect(formatPhone('+5493541123456')).toBe('+54 9 3541 123456');
  expect(formatPhone('interno 12')).toBe('interno 12');
});
