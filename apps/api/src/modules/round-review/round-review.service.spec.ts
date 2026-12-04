import { RoundReviewService } from './round-review.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { TenantResourceService } from '../auth/tenant-resource.service';
import type { RoundWindowStateService } from '../supervision/round-window-state.service';

const user = {
  userId: 'admin',
  companyId: 'company',
  role: 'admin' as const,
  status: 'active' as const,
};
const startsAt = new Date('2026-11-01T10:00:00Z');
const endsAt = new Date('2026-11-01T11:00:00Z');
const graceEndsAt = new Date('2026-11-01T11:15:00Z');
function setup(now = graceEndsAt, shiftOverrides: Record<string, unknown> = {}) {
  const assignments = [{ id: 'owner', startsAt, result: 'started', guardId: 'guard' }];
  const window = {
    id: 'window',
    shiftId: 'shift',
    roundId: 'round',
    windowIndex: 0,
    startsAt,
    endsAt,
    graceEndsAt,
    expectedCount: 1,
    status: 'in_review',
    inReviewSince: endsAt,
    shift: {
      siteId: 'site',
      status: 'in_progress',
      closeReason: null,
      closedAt: null,
      closedWithoutDataAt: null,
      assignments,
      events: [{ assignmentId: 'owner', type: 'start', occurredAt: startsAt }],
      syncState: { syncedUntil: graceEndsAt },
      ...shiftOverrides,
    },
  };
  const record = {
    id: 'record',
    shiftId: 'shift',
    assignmentId: 'owner',
    checkpointId: 'point',
    countedFor: [{ roundId: 'round', windowIndex: 0, late: true }],
    invalidatedAt: null as Date | null,
    flags: [] as { type: 'time_altered' }[],
    shift: window.shift,
  };
  const db = {
    roundWindowState: {
      findFirst: jest.fn().mockResolvedValue(window),
      findMany: jest.fn().mockResolvedValue([window]),
      findUnique: jest.fn().mockResolvedValue({ status: 'complete_late' }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn(),
      count: jest.fn().mockResolvedValue(1),
    },
    company: { findUniqueOrThrow: jest.fn().mockResolvedValue({ timezone: 'UTC' }) },
    recordFlag: { count: jest.fn().mockResolvedValue(0) },
    checkpointRecord: {
      findFirst: jest.fn().mockResolvedValue(record),
      findMany: jest.fn().mockImplementation(() => Promise.resolve([record])),
      updateMany: jest.fn().mockImplementation(() => {
        record.invalidatedAt = now;
        return Promise.resolve({ count: 1 });
      }),
      count: jest.fn().mockResolvedValue(0),
    },
    roundReviewDecision: { create: jest.fn(), groupBy: jest.fn().mockResolvedValue([]) },
  };
  const transaction = (fn: (tx: typeof db) => Promise<unknown>) => fn(db);
  const notifications = { notifySiteStaff: jest.fn(), notifyUsers: jest.fn() };
  const service = new RoundReviewService(
    {
      tenantPrisma: { ...db, $transaction: transaction },
      systemPrisma: { ...db, $transaction: transaction },
    } as unknown as PrismaService,
    { findOwnedOrThrow: jest.fn() } as unknown as TenantResourceService,
    {} as RoundWindowStateService,
    { now: () => now },
    { emitToSite: jest.fn() },
    notifications,
    { recalculate: jest.fn() },
  );
  const detailSpy = jest.spyOn(service, 'detail').mockResolvedValue({} as never);
  return { service, db, record, window, notifications, detailSpy };
}

it('validates a late window without losing its lateness', async () => {
  const { service, db } = setup();
  await service.validate('window', user, 'Validación justificada');
  expect(db.roundWindowState.updateMany).toHaveBeenCalledWith(
    expect.objectContaining({ data: { status: 'complete_late', inReviewSince: null } }),
  );
});

it('ignores records belonging to another assignment when reviewing a window', async () => {
  const { service, db, record, notifications } = setup();
  db.checkpointRecord.findMany.mockImplementation(() =>
    Promise.resolve([record, { ...record, assignmentId: 'other', invalidatedAt: null }]),
  );
  await service.recordDecision('record', 'invalidate', user, 'Registro inválido');
  expect(db.roundWindowState.update).toHaveBeenCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({ status: 'not_done', recordedCount: 0 }) as unknown,
    }),
  );
  expect(notifications.notifySiteStaff).not.toHaveBeenCalled();
});

it.each([
  ['2026-11-01T10:30:00Z', 'in_progress'],
  ['2026-11-01T11:05:00Z', 'late'],
] as const)('does not finalize a window before grace at %s', async (instant, status) => {
  const { service, db } = setup(new Date(instant));
  await service.recordDecision('record', 'invalidate', user, 'Registro inválido');
  expect(db.roundWindowState.update).toHaveBeenCalledWith(
    expect.objectContaining({ data: expect.objectContaining({ status }) as unknown }),
  );
});

it('preserves complete_late when restoring a late valid record', async () => {
  const { service, db, record } = setup();
  record.invalidatedAt = endsAt;
  db.checkpointRecord.updateMany.mockImplementation(() => {
    record.invalidatedAt = null;
    return Promise.resolve({ count: 1 });
  });
  await service.recordDecision('record', 'restore', user, 'Registro válido');
  expect(db.roundWindowState.update).toHaveBeenCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({ status: 'complete_late' }) as unknown,
    }),
  );
});

it.each([
  ['sin sincronizar la gracia', { syncState: { syncedUntil: endsAt } }, 'pending_sync'],
  ['turno cancelado', { status: 'cancelled' }, 'pending'],
] as const)('evaluates the window like the recalculation (%s)', async (_case, shift, status) => {
  const { service, db } = setup(graceEndsAt, shift);
  await service.recordDecision('record', 'invalidate', user, 'Registro inválido');
  expect(db.roundWindowState.update).toHaveBeenCalledWith(
    expect.objectContaining({ data: expect.objectContaining({ status }) as unknown }),
  );
});

it('lists the queue with guard, live flags and counters', async () => {
  const { service, db, window } = setup();
  const owner = {
    id: 'owner',
    startsAt,
    result: 'started',
    guard: { firstName: 'Ana', lastName: 'Paz' },
  };
  const item = {
    ...window,
    shift: { id: 'shift', site: { id: 'site', name: 'Norte' }, assignments: [owner] },
    round: { name: 'Perimetral' },
    decisions: [],
  };
  db.roundWindowState.findMany.mockResolvedValue([item]);
  db.checkpointRecord.findMany.mockResolvedValue([
    {
      shiftId: 'shift',
      assignmentId: 'owner',
      countedFor: [{ roundId: 'round', windowIndex: 0 }],
      flags: [
        { type: 'simulated_location', severity: 'grave' },
        { type: 'out_of_range', severity: 'media' },
      ],
    },
    // Otra ventana del mismo turno: no suma.
    {
      shiftId: 'shift',
      assignmentId: 'owner',
      countedFor: [{ roundId: 'round', windowIndex: 1 }],
      flags: [{ type: 'time_altered', severity: 'grave' }],
    },
    // Una asignación anterior del turno: no cuenta para la ventana.
    {
      shiftId: 'shift',
      assignmentId: 'previous',
      countedFor: [{ roundId: 'round', windowIndex: 0 }],
      flags: [{ type: 'replayed_read', severity: 'grave' }],
    },
  ]);
  const queue = await service.queue(user, { estado: 'pendientes', pagina: 1, porPagina: 10 });
  expect(db.checkpointRecord.findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({ flags: { some: {} } }) as unknown,
    }),
  );
  expect(queue).toMatchObject({ timezone: 'UTC', count: 1, overdue: 1, total: 1 });
  expect(queue.items[0]).toMatchObject({
    guardName: 'Ana Paz',
    flags: { grave: 1, media: 1, leve: 0, types: ['simulated_location', 'out_of_range'] },
    resolution: null,
  });
});

it('filters the queue by the round dates in the company timezone, end day included', async () => {
  const { service, db } = setup();
  db.roundWindowState.findMany.mockResolvedValue([]);
  await service.queue(user, {
    estado: 'resueltas',
    desde: '2026-11-20',
    hasta: '2026-11-22',
    pagina: 1,
    porPagina: 10,
  });
  expect(db.roundWindowState.count).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({
        status: { not: 'in_review' },
        startsAt: { gte: new Date('2026-11-20T00:00:00Z'), lt: new Date('2026-11-23T00:00:00Z') },
      }) as unknown,
    }),
  );
});

it('pages the resolved windows by their last decision', async () => {
  const { service, db, window } = setup();
  const item = {
    ...window,
    status: 'complete',
    shift: { id: 'shift', site: { id: 'site', name: 'Norte' }, assignments: [] },
    round: { name: 'Perimetral' },
    decisions: [],
  };
  db.roundReviewDecision.groupBy.mockResolvedValue([
    { windowStateId: 'w2' },
    { windowStateId: 'w1' },
  ]);
  // La base no respeta el orden de los ids pedidos.
  db.roundWindowState.findMany.mockResolvedValue([
    { ...item, id: 'w1' },
    { ...item, id: 'w2' },
  ]);
  const queue = await service.queue(user, { estado: 'resueltas', pagina: 3, porPagina: 10 });
  expect(db.roundReviewDecision.groupBy).toHaveBeenCalledWith(
    expect.objectContaining({ skip: 20, take: 10 }),
  );
  expect(queue.items.map((row) => row.id)).toEqual(['w2', 'w1']);
});

it('no busca ventanas resueltas cuando la página no tiene decisiones', async () => {
  const { service, db } = setup();
  db.roundReviewDecision.groupBy.mockResolvedValue([]);
  const queue = await service.queue(user, { estado: 'resueltas', pagina: 5, porPagina: 10 });
  expect(queue.items).toEqual([]);
  expect(db.roundWindowState.findMany).not.toHaveBeenCalledWith(
    expect.objectContaining({ where: { id: { in: [] } } }),
  );
});

it('searches round, site and guard, and filters by severity', async () => {
  const { service, db } = setup();
  db.roundWindowState.findMany.mockResolvedValue([]);
  await service.queue(user, {
    estado: 'pendientes',
    q: 'ana norte',
    gravedad: 'grave',
    pagina: 1,
    porPagina: 10,
  });
  expect(db.roundWindowState.findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      take: 10,
      where: expect.objectContaining({
        severityLevel: 'grave',
        AND: [
          expect.objectContaining({ OR: expect.any(Array) as unknown }),
          expect.objectContaining({ OR: expect.any(Array) as unknown }),
        ],
      }) as unknown,
    }),
  );
});

it('shows only the window owner readings, with flag details and the guard history', async () => {
  const { service, db, window, detailSpy } = setup();
  detailSpy.mockRestore(); // setup() espía detail(); acá se prueba el real.
  db.roundWindowState.findFirst.mockResolvedValue({
    ...window,
    shift: {
      id: 'shift',
      siteId: 'site',
      site: { name: 'Norte' },
      assignments: [{ id: 'owner', startsAt, result: 'started', guardId: 'guard', guard: null }],
    },
    round: { name: 'Perimetral' },
    decisions: [],
  });
  const reading = {
    id: 'r1',
    countedFor: [{ roundId: 'round', windowIndex: 0 }],
    occurredAtDevice: startsAt,
    invalidatedAt: null,
    method: 'qr',
    latitude: -31.4,
    longitude: -64.18,
    accuracyMeters: 10,
    checkpoint: { name: 'Portón', latitude: -31.4, longitude: -64.18, toleranceRadiusMeters: 30 },
    flags: [
      {
        type: 'impossible_time',
        severity: 'grave',
        reason: 'speed_exceeded',
        details: { timeDeltaSeconds: 20, distanceMeters: 400 },
      },
    ],
  };
  db.checkpointRecord.findMany.mockResolvedValue([
    reading,
    { ...reading, id: 'other-window', countedFor: [{ roundId: 'round', windowIndex: 1 }] },
  ]);
  db.checkpointRecord.count.mockResolvedValueOnce(50).mockResolvedValueOnce(2);
  db.recordFlag.count.mockResolvedValue(3);
  const detail = await service.detail('window', user);
  // Solo las lecturas de la asignación dueña, y solo las de esta ventana.
  expect(db.checkpointRecord.findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { shiftId: 'shift', assignmentId: 'owner', countsForCompliance: true },
    }),
  );
  expect(detail.records.map((r) => r.id)).toEqual(['r1']);
  expect(detail.records[0]).toMatchObject({ distanceMeters: 0, radiusMeters: 30 });
  expect(detail.records[0]?.flags[0]?.details).toEqual({
    timeDeltaSeconds: 20,
    distanceMeters: 400,
  });
  expect(detail.records[0]).not.toHaveProperty('location');
  // Antecedentes por hora del servidor, no del celular.
  expect(db.checkpointRecord.count).toHaveBeenCalledWith({
    where: expect.objectContaining({ receivedAt: { gte: expect.any(Date) as unknown } }) as unknown,
  });
  expect(detail.guardHistory).toEqual({
    days: 30,
    records: 50,
    graveFlags: 3,
    invalidatedRecords: 2,
  });
});

describe('revisión de rondas: ramas de cola, detalle y decisiones', () => {
  // La ventana de la fixture trae el predio, la ronda y las decisiones que el servicio lee.
  function enrich(window: ReturnType<typeof setup>['window']) {
    Object.assign(window, {
      round: { name: 'Perimetral' },
      decisions: [],
    });
    Object.assign(window.shift, { site: { id: 'site', name: 'Norte' } });
    return window;
  }

  it('una ventana inexistente no tiene detalle', async () => {
    const { service, db, detailSpy } = setup();
    detailSpy.mockRestore();
    db.roundWindowState.findFirst.mockResolvedValueOnce(null);

    await expect(service.detail('missing', user)).rejects.toThrow('Ventana no encontrada');
  });

  it('sin vigilador dueño de la ventana el detalle no busca antecedentes', async () => {
    const { service, db, window, detailSpy } = setup();
    detailSpy.mockRestore();
    enrich(window);
    window.shift.assignments = [];

    const detail = await service.detail('window', user);

    expect(db.checkpointRecord.findMany).not.toHaveBeenCalled();
    expect(db.checkpointRecord.count).not.toHaveBeenCalled();
    expect(db.recordFlag.count).not.toHaveBeenCalled();
    expect(detail.guardHistory).toBeNull();
  });

  it('la cola filtra por predio cuando se pide uno', async () => {
    const { service, db, window } = setup();
    enrich(window);

    await service.queue(user, { estado: 'pendientes', predio: 'site', pagina: 1, porPagina: 10 });

    expect(db.roundWindowState.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ shift: { siteId: 'site' } }) as unknown,
      }),
    );
  });

  it('una ventana sin registros marcados en la cola muestra cero marcas', async () => {
    const { service, db, window } = setup();
    enrich(window);
    db.checkpointRecord.findMany.mockResolvedValueOnce([]);

    const result = await service.queue(user, { estado: 'pendientes', pagina: 1, porPagina: 10 });

    expect(result.items[0]?.flags).toEqual({ grave: 0, media: 0, leve: 0, types: [] });
  });

  it('una ventana resuelta muestra quién, cuándo y qué decidió', async () => {
    const { service, db, window } = setup();
    enrich(window);
    window.status = 'complete';
    Object.assign(window, {
      decisions: [
        {
          kind: 'validate',
          decidedAt: new Date('2026-11-01T12:00:00Z'),
          decidedBy: { firstName: 'Ana', lastName: 'Ruiz' },
          comment: 'Revisado',
        },
      ],
    });
    db.roundReviewDecision.groupBy.mockResolvedValueOnce([{ windowStateId: 'window' }]);

    const result = await service.queue(user, { estado: 'resueltas', pagina: 1, porPagina: 10 });

    expect(result.items[0]?.resolution).toEqual({
      kind: 'validate',
      decidedAt: new Date('2026-11-01T12:00:00Z'),
      decidedBy: 'Ana Ruiz',
      comment: 'Revisado',
    });
  });

  it('el registro inexistente no se puede invalidar', async () => {
    const { service, db } = setup();
    db.checkpointRecord.findFirst.mockResolvedValueOnce(null);

    await expect(service.recordDecision('record', 'invalidate', user, 'motivo')).rejects.toThrow(
      'Registro no encontrado',
    );
  });

  it('un registro que no cuenta para ninguna ventana no se puede revisar', async () => {
    const { service, db, record } = setup();
    db.checkpointRecord.findFirst.mockResolvedValueOnce({ ...record, countedFor: null });

    await expect(service.recordDecision('record', 'invalidate', user, 'motivo')).rejects.toThrow(
      'El registro no pertenece a una ventana',
    );
  });

  it('un registro cuya ventana ya no existe responde conflicto', async () => {
    const { service, db } = setup();
    db.roundWindowState.findMany.mockResolvedValueOnce([]);

    await expect(service.recordDecision('record', 'invalidate', user, 'motivo')).rejects.toThrow(
      'El registro no pertenece a una ventana',
    );
  });

  it('invalidar un registro ya invalidado informa el conflicto', async () => {
    const { service, db } = setup();
    db.checkpointRecord.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(service.recordDecision('record', 'invalidate', user, 'motivo')).rejects.toThrow(
      'El registro ya está invalidado',
    );
  });

  it('restituir un registro ya vigente informa el conflicto', async () => {
    const { service, db } = setup();
    db.checkpointRecord.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(service.recordDecision('record', 'restore', user, 'motivo')).rejects.toThrow(
      'El registro ya está restituido',
    );
  });

  it('restituir una ventana que vuelve a revisión avisa al personal del predio', async () => {
    const { service, db, notifications, window, record } = setup();
    // Un registro invalidado que se restituye con una marca grave: la ventana vuelve a revisión.
    record.invalidatedAt = endsAt;
    record.flags = [{ type: 'time_altered' }];
    db.checkpointRecord.updateMany.mockImplementation(() => {
      record.invalidatedAt = null;
      return Promise.resolve({ count: 1 });
    });
    window.status = 'complete_late';
    db.roundWindowState.findUnique.mockResolvedValueOnce({ status: 'in_review' });

    await service.recordDecision('record', 'restore', user, 'restituido por error');

    expect(db.roundWindowState.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'in_review' }) as unknown,
      }),
    );
    expect(notifications.notifySiteStaff).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'round_in_review', siteId: 'site' }),
    );
  });

  it('invalidar sin registro de sincronización deja la ventana pendiente de sincronizar', async () => {
    const { service, db } = setup(graceEndsAt, { syncState: null });

    await service.recordDecision('record', 'invalidate', user, 'motivo');

    expect(db.roundWindowState.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'pending_sync' }) as unknown,
      }),
    );
  });
});
