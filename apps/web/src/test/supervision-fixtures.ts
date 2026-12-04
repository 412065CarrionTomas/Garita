import type { z } from 'zod';
import { shiftDetailSchema, type ShiftDetail } from '@/features/supervision/contracts';

export const SCHEDULED = { startsAt: '2030-01-01T20:00:00Z', endsAt: '2030-01-02T08:00:00Z' };

/** Detalle válido según el contrato de la API; lo que no se pasa queda vacío. */
export function detailWith(overrides: Partial<z.input<typeof shiftDetailSchema>>): ShiftDetail {
  return shiftDetailSchema.parse({
    id: 's1',
    site: {
      id: 'p1',
      name: 'Depósito Ruta 9',
      connectivityType: 'with_signal',
      minutesToSignal: null,
    },
    status: 'in_progress',
    scheduled: SCHEDULED,
    actual: {
      startedAt: SCHEDULED.startsAt,
      closedAt: null,
      closedEarly: false,
      closeReason: null,
      closedBy: null,
    },
    syncStatus: null,
    phoneWithoutNfc: false,
    assignments: [],
    rounds: [],
    windows: [],
    points: [],
    route: [],
    records: [],
    rejectedAttempts: [],
    canCover: false,
    ...overrides,
  });
}

/** Turno tal como lo devuelve la lista (sin parsear: la lista usa su propio contrato). */
export const row = {
  id: 's1',
  site: { id: 'p1', name: 'Depósito Ruta 9' },
  startsAt: '2030-01-01T20:00:00Z',
  endsAt: '2030-01-02T08:00:00Z',
  status: 'in_progress',
  syncStatus: { status: 'sin_contacto' as const, since: '2030-01-01T22:05:00Z', pendingCount: 2 },
  assignment: { guard: { firstName: 'Pedro', lastName: 'Díaz' } },
  windows: {},
};

// Vigente: empezó hace una hora y termina en siete.
export const liveRow = {
  ...row,
  startsAt: new Date(Date.now() - 3_600_000).toISOString(),
  endsAt: new Date(Date.now() + 7 * 3_600_000).toISOString(),
  assignment: { guardId: 'g1', guard: { firstName: 'Pedro', lastName: 'Díaz' } },
};

export const detail = detailWith({
  site: { ...row.site, connectivityType: 'without_signal', minutesToSignal: 200 },
  status: 'uncovered',
  scheduled: { startsAt: row.startsAt, endsAt: row.endsAt },
  actual: {
    startedAt: row.startsAt,
    closedAt: '2030-01-02T01:30:00Z',
    closedEarly: true,
    closeReason: 'Me descompuse',
    closedBy: null,
  },
  syncStatus: row.syncStatus,
  phoneWithoutNfc: true,
  assignments: [
    {
      id: 'a1',
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      isCurrent: true,
      result: 'closed_early',
      reassignedAt: null,
      guard: row.assignment.guard,
      assignedBy: { firstName: 'Ana', lastName: 'López' },
    },
  ],
  rounds: [{ id: 'r1', name: 'Perimetral' }],
  windows: [
    {
      id: 'w1',
      roundId: 'r1',
      windowIndex: 0,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      status: 'pending_sync',
      severityLevel: null,
      recordedCount: 1,
      expectedCount: 2,
    },
  ],
  points: [
    { id: 'c1', name: 'Portón', latitude: -34, longitude: -58, registered: true },
    { id: 'c2', name: 'Patio', latitude: -34, longitude: -58, registered: false },
  ],
  route: [{ checkpointId: 'c1', latitude: -34, longitude: -58, occurredAtDevice: row.startsAt }],
  records: [
    {
      id: 'record1',
      checkpointId: 'c1',
      occurredAtDevice: row.startsAt,
      flags: [{ id: 'f1', reason: 'Fuera de rango', severity: 'media' }],
    },
    {
      id: 'record2',
      checkpointId: 'c1',
      occurredAtDevice: row.startsAt,
      flags: [{ id: 'f2', reason: 'Ubicación simulada', severity: 'grave' }],
    },
  ],
  rejectedAttempts: [
    {
      id: 'i1',
      method: 'qr',
      reason: 'Código regenerado',
      occurredAtDevice: row.startsAt,
      highlighted: true,
    },
  ],
  canCover: true,
});

/** GET /turnos/s1: el diálogo de reasignación mira las rondas del turno. */
export const shiftRow = (rounds: unknown[] = []) => ({
  id: 's1',
  siteId: 'p1',
  startsAt: row.startsAt,
  endsAt: row.endsAt,
  serviceDate: '2030-01-01',
  status: 'scheduled',
  site: { name: 'Depósito Ruta 9', company: { timezone: 'America/Argentina/Buenos_Aires' } },
  assignments: [],
  rounds,
});

/** Predio tal como lo devuelve GET /predios (el esquema pide todos estos campos). */
export const predio = (id: string, latitude: string, longitude: string) => ({
  id,
  clientId: 'c1',
  name: id,
  address: 'Ruta 9 km 40',
  latitude,
  longitude,
  status: 'active' as const,
});

/** Aviso abierto de un turno, con la forma que devuelve GET /avisos. */
export const shiftNotice = (shiftId: string) => ({
  id: `aviso-${shiftId}`,
  companyId: 'c1',
  siteId: 'p1',
  shiftId,
  kind: 'shift_unsynced',
  subjectId: shiftId,
  key: `shift_unsynced:${shiftId}`,
  status: 'open',
  resolution: null,
  details: null,
  createdAt: row.startsAt,
  resolvedAt: null,
  seenAt: null,
  site: { name: 'Depósito Ruta 9' },
  shift: { startsAt: row.startsAt, endsAt: row.endsAt },
});

/**
 * Respuesta por defecto de las consultas de supervisión: cada test cambia solo lo que necesita.
 * Una ruta sin respuesta de prueba falla en lugar de devolver cualquier cosa.
 */
export function defaultSupervisionApi(path: string): unknown {
  if (path === '/supervision/turnos') return [liveRow];
  if (path === '/predios') return [];
  if (path.includes('/detalle')) return detail;
  if (path.includes('/reemplazos')) return [{ id: 'u2', firstName: 'Juan', lastName: 'Pérez' }];
  if (path === '/turnos/s1') return shiftRow();
  if (path.startsWith('/avisos')) return { items: [], openCount: 0, unseenOpenCount: 0 };
  throw new Error(`Consulta de supervisión sin respuesta de prueba: ${path}`);
}
