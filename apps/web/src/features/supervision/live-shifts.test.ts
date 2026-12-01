import type { ShiftRow } from './contracts';
import {
  compareByUrgency,
  isCritical,
  isOff,
  liveBadge,
  liveStage,
  matchesFilter,
} from './live-shifts';

const now = Date.parse('2030-01-01T12:00:00Z');
const row = (change: Partial<ShiftRow>): ShiftRow => ({
  id: 's',
  site: { id: 'p', name: 'Predio' },
  startsAt: '2030-01-01T08:00:00Z',
  endsAt: '2030-01-01T16:00:00Z',
  status: 'in_progress',
  syncStatus: null,
  assignment: null,
  windows: {},
  ...change,
});

it('separa lo vigente de lo próximo y lo terminado', () => {
  expect(liveStage(row({}), now)).toBe('live');
  expect(liveStage(row({ endsAt: '2030-01-01T11:00:00Z' }), now)).toBe('live');
  expect(liveStage(row({ status: 'scheduled' }), now)).toBe('live');
  expect(liveStage(row({ status: 'unassigned', startsAt: '2030-01-01T14:00:00Z' }), now)).toBe(
    'upcoming',
  );
  expect(liveStage(row({ status: 'auto_closed' }), now)).toBe('finished');
  expect(liveStage(row({ status: 'without_guard', endsAt: '2030-01-01T11:00:00Z' }), now)).toBe(
    'finished',
  );
});

it('junta los problemas, vigentes o no', () => {
  expect(matchesFilter(row({ status: 'uncovered' }), 'problems', now)).toBe(true);
  expect(matchesFilter(row({ windows: { late: 1 } }), 'problems', now)).toBe(true);
  expect(matchesFilter(row({ status: 'no_show' }), 'problems', now)).toBe(true);
  expect(matchesFilter(row({}), 'problems', now)).toBe(false);
  expect(matchesFilter(row({ status: 'auto_closed' }), 'problems', now)).toBe(false);
});

it('un predio sin señal que espera sincronizar es lo esperable, no un problema', () => {
  const waiting = row({
    syncStatus: { status: 'esperando_hasta', deadline: '2030-01-01T18:00:00Z' },
  });
  const lost = row({
    syncStatus: { status: 'sin_contacto', since: '2030-01-01T11:00:00Z', pendingCount: 0 },
  });
  expect(matchesFilter(waiting, 'problems', now)).toBe(false);
  expect(liveBadge(waiting, now).label).toBe('Sin señal');
  expect(matchesFilter(lost, 'problems', now)).toBe(true);
  expect(liveBadge(lost, now).label).toBe('Sin contacto');
  // Solo lo que deja el predio sin nadie pinta la fila.
  expect(isCritical(lost, now)).toBe(false);
  expect(isCritical(row({ status: 'uncovered' }), now)).toBe(true);
});

it('ordena por urgencia y después por lo que termina antes', () => {
  const rows = [
    row({ id: 'normal-tarde' }),
    row({ id: 'normal-antes', endsAt: '2030-01-01T13:00:00Z' }),
    row({ id: 'tardia', windows: { late: 1 } }),
    row({ id: 'sin-cobertura', status: 'uncovered' }),
    row({ id: 'sin-iniciar', status: 'scheduled' }),
  ];
  expect(rows.sort((a, b) => compareByUrgency(a, b, now)).map(({ id }) => id)).toEqual([
    'sin-cobertura',
    'sin-iniciar',
    'tardia',
    'normal-antes',
    'normal-tarde',
  ]);
});

it('un turno que todavía no empezó no figura como no iniciado', () => {
  expect(liveBadge(row({ status: 'scheduled', startsAt: '2030-01-01T14:00:00Z' }), now).label).toBe(
    'Programado',
  );
  expect(liveBadge(row({ status: 'scheduled' }), now).label).toBe('No iniciado');
});

it('un programado que ya pasó su horario es no presentado, como tras recargar', () => {
  const missed = row({
    status: 'scheduled',
    startsAt: '2030-01-01T06:00:00Z',
    endsAt: '2030-01-01T11:00:00Z',
  });
  expect(matchesFilter(missed, 'problems', now)).toBe(true);
  expect(liveBadge(missed, now).label).toBe('No presentado');
});

it('una cobertura perdida que ya terminó figura cerrada, como tras recargar', () => {
  const ended = row({ status: 'uncovered', endsAt: '2030-01-01T11:00:00Z' });
  expect(liveStage(ended, now)).toBe('finished');
  expect(matchesFilter(ended, 'problems', now)).toBe(false);
  expect(liveBadge(ended, now).label).toBe('Cerrado');
});

it('un turno en curso que nunca sincronizó figura como sin sincronizar', () => {
  const unsynced = row({ syncStatus: { status: 'sin_sincronizar' } });
  expect(matchesFilter(unsynced, 'problems', now)).toBe(true);
  expect(liveBadge(unsynced, now).label).toBe('Sin sincronizar');
  expect(isOff(unsynced)).toBe(true);
  // Un turno ya cerrado automáticamente queda en Terminados con su estado.
  const autoClosed = row({ status: 'auto_closed', syncStatus: { status: 'sin_sincronizar' } });
  expect(matchesFilter(autoClosed, 'problems', now)).toBe(false);
  expect(liveBadge(autoClosed, now).label).toBe('Cierre automático');
});
