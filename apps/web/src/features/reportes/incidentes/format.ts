import { durationText } from '@/lib/format-date';

/** Duración en horas, minutos y segundos; sin dato, raya. */
export const duration = (value: number | null) => (value === null ? '—' : durationText(value));
