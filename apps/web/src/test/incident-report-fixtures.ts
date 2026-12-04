import { computeIncidentReport, type IncidentReportData } from '@garita/shared';

export const incidentPeriod = { desde: '2026-10-01', hasta: '2026-11-01', timezone: 'UTC' };

/** Respuesta de /reportes/incidentes con el cálculo real y, por defecto, sin seguimientos abiertos. */
export function incidentReportData(
  rows: Parameters<typeof computeIncidentReport>[0],
  now: Date,
  overrides: Partial<IncidentReportData> = {},
): IncidentReportData {
  return {
    ...incidentPeriod,
    ...computeIncidentReport(rows, 'UTC', now),
    previous: { desde: '2026-08-31', hasta: '2026-10-01', total: 0, highSeverity: 0 },
    openFollowUpsTotal: 0,
    openFollowUpsByAge: { week: 0, month: 0, older: 0 },
    openFollowUps: [],
    filters: { sites: [], clients: [] },
    ...overrides,
  };
}
