import type { ComplianceReport } from '@garita/shared';

export interface ComplianceRow {
  id: string;
  name: string;
  totals: ComplianceReport['totals'];
  /** Fecha AAAA-MM-DD, para ordenar los días por fecha y no por texto. */
  day?: string;
}

/** Primero lo que peor anda; sin datos, al final. */
export const worstFirst = (a: ComplianceRow, b: ComplianceRow) =>
  (a.totals.percentage ?? 101) - (b.totals.percentage ?? 101) || a.name.localeCompare(b.name, 'es');
