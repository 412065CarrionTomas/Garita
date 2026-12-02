import { isReportExportPeriodAllowed } from '@garita/shared';

/** Día de calendario corrido `days` días. */
export function shiftDay(day: string, days: number) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return Number.isNaN(date.getTime()) ? day : date.toISOString().slice(0, 10);
}

/**
 * Atajos de período (las dos fechas incluidas), calculados sobre el día de hoy del predio. "3 meses"
 * es el período más largo que todavía se puede exportar: 90 días fijos no entran entre febrero y
 * abril de un año no bisiesto (89 días).
 */
export function periodPresets(today: string) {
  const firstOfMonth = `${today.slice(0, 8)}01`;
  const endOfPrevious = shiftDay(firstOfMonth, -1);
  // La exportación toma el fin excluido; tres meses son a lo sumo 92 días.
  const end = shiftDay(today, 1);
  let desde = shiftDay(today, -92);
  // `desde < end` asegura que termine aunque llegue una fecha inválida (shiftDay no avanza).
  while (desde < end && !isReportExportPeriodAllowed(desde, end)) desde = shiftDay(desde, 1);
  return {
    mes: { desde: firstOfMonth, hasta: today },
    anterior: { desde: `${endOfPrevious.slice(0, 8)}01`, hasta: endOfPrevious },
    trimestre: { desde, hasta: today },
  };
}
export const PRESET_LABELS = {
  mes: 'Este mes',
  anterior: 'Mes anterior',
  trimestre: '3 meses',
} as const;
export type Preset = keyof typeof PRESET_LABELS;
