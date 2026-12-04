import { SupervisionService } from './supervision.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { MarcasService } from '../marcas/marcas.service';

const user = {
  userId: 'admin',
  companyId: 'company',
  role: 'admin' as const,
  status: 'active' as const,
};
const now = new Date('2026-11-01T11:00:00Z');

it('loads only current assignment closures when computing synchronization', async () => {
  const findMany = jest.fn().mockResolvedValue([]);
  const service = new SupervisionService(
    {
      tenantPrisma: {
        company: { findUniqueOrThrow: jest.fn().mockResolvedValue({ timezone: 'UTC' }) },
        shift: { findMany },
      },
    } as unknown as PrismaService,
    {} as MarcasService,
    { now: () => now },
  );
  await service.list({}, user);
  expect(findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      include: expect.objectContaining({
        events: expect.objectContaining({
          where: { type: { in: ['close', 'admin_close'] }, assignment: { isCurrent: true } },
        }) as unknown,
      }) as unknown,
    }),
  );
});

it('lists current round points before start and ignores invalidated/out-of-window records', async () => {
  const checkpoints = ['valid', 'invalidated', 'outside'].map((id) => ({
    checkpoint: { id, name: id, latitude: 0, longitude: 0 },
  }));
  const shift = {
    id: 'shift',
    status: 'scheduled',
    startsAt: now,
    endsAt: now,
    assignments: [],
    rounds: [
      {
        roundId: 'round',
        roundVersion: null,
        round: { name: 'Ronda', currentVersion: { checkpoints } },
      },
    ],
    roundWindowStates: [{ roundId: 'round', windowIndex: 0 }],
    checkpointRecords: checkpoints.map(({ checkpoint }, index) => ({
      checkpointId: checkpoint.id,
      countsForCompliance: true,
      invalidatedAt: index === 1 ? now : null,
      countedFor: index === 2 ? [] : [{ roundId: 'round', windowIndex: 0 }],
    })),
    invalidScanAttempts: [],
  };
  const service = new SupervisionService(
    {
      tenantPrisma: { shift: { findFirst: jest.fn().mockResolvedValue(shift) } },
    } as unknown as PrismaService,
    { getShiftRecords: jest.fn().mockResolvedValue({ records: [] }) } as unknown as MarcasService,
    { now: () => now },
  );
  const detail = await service.detail('shift', user, {});
  expect(detail.points.map(({ id, registered }) => ({ id, registered }))).toEqual([
    { id: 'valid', registered: true },
    { id: 'invalidated', registered: false },
    { id: 'outside', registered: false },
  ]);
});

it('devuelve el recorrido de la versión del turno, no el de la versión actual', async () => {
  const leg = (x: number) => ({
    from: [x, 0] as [number, number],
    to: [x + 1, 0] as [number, number],
    waypoints: [],
    sections: [
      {
        mode: 'streets' as const,
        via: [],
        geometry: [
          [x, 0],
          [x + 1, 0],
        ],
        fallback: false,
      },
    ],
  });
  const shiftRoute = { v: 1, closed: false, legs: [leg(0)] };
  const version = (route: unknown, ids: string[]) => ({
    route,
    checkpoints: ids.map((id) => ({ checkpoint: { id, name: id, latitude: 0, longitude: 0 } })),
  });
  const shift = {
    id: 'shift',
    status: 'scheduled',
    startsAt: now,
    endsAt: now,
    assignments: [],
    rounds: [
      {
        roundId: 'old',
        roundVersion: version(shiftRoute, ['a', 'b']),
        round: { name: 'Vieja', currentVersion: version({ v: 1, closed: true, legs: [] }, ['a']) },
      },
      { roundId: 'legacy', roundVersion: version(null, ['c']), round: { name: 'Previa' } },
      { roundId: 'broken', roundVersion: version({ v: 9 }, ['d']), round: { name: 'Rota' } },
    ],
    roundWindowStates: [],
    checkpointRecords: [],
    invalidScanAttempts: [],
  };
  const service = new SupervisionService(
    {
      tenantPrisma: { shift: { findFirst: jest.fn().mockResolvedValue(shift) } },
    } as unknown as PrismaService,
    { getShiftRecords: jest.fn().mockResolvedValue({ records: [] }) } as unknown as MarcasService,
    { now: () => now },
  );
  const detail = await service.detail('shift', user, {});
  expect(detail.routes).toEqual([
    { roundId: 'old', roundName: 'Vieja', checkpointIds: ['a', 'b'], route: shiftRoute },
    { roundId: 'legacy', roundName: 'Previa', checkpointIds: ['c'], route: null },
    { roundId: 'broken', roundName: 'Rota', checkpointIds: ['d'], route: null },
  ]);
});

it('includes the synchronization status in the detail, ignoring closures of replaced assignments', async () => {
  const lastContactAt = new Date(now.getTime() - 60 * 60_000);
  const shift = {
    id: 'shift',
    status: 'in_progress',
    startsAt: now,
    endsAt: new Date(now.getTime() + 60 * 60_000),
    startedAt: now,
    connectivityType: 'with_signal',
    syncDeadlineAt: null,
    closedWithoutDataAt: null,
    syncState: { lastContactAt, lastPendingCount: 2, syncedUntil: null },
    assignments: [
      { id: 'old', isCurrent: false, guard: null },
      { id: 'current', isCurrent: true, guard: null },
    ],
    events: [{ type: 'close', assignmentId: 'old' }],
    rounds: [],
    roundWindowStates: [],
    checkpointRecords: [],
    invalidScanAttempts: [],
  };
  const service = new SupervisionService(
    {
      tenantPrisma: { shift: { findFirst: jest.fn().mockResolvedValue(shift) } },
    } as unknown as PrismaService,
    { getShiftRecords: jest.fn().mockResolvedValue({ records: [] }) } as unknown as MarcasService,
    { now: () => now },
  );
  const detail = await service.detail('shift', user, {});
  expect(detail.syncStatus).toEqual({
    status: 'sin_contacto',
    since: lastContactAt,
    pendingCount: 2,
  });
});

it('keeps overnight shifts still running or inside their hours in the default today view, but not for an explicit date', async () => {
  const findMany = jest.fn<Promise<unknown[]>, [{ where: unknown }]>().mockResolvedValue([]);
  const whereOf = (call: number) => findMany.mock.calls[call]?.[0].where;
  const service = new SupervisionService(
    {
      tenantPrisma: {
        company: { findUniqueOrThrow: jest.fn().mockResolvedValue({ timezone: 'UTC' }) },
        shift: { findMany },
      },
    } as unknown as PrismaService,
    {} as MarcasService,
    { now: () => now },
  );
  const serviceDate = new Date('2026-11-01T00:00:00.000Z');
  await service.list({}, user);
  expect(whereOf(0)).toMatchObject({
    OR: [
      { serviceDate },
      { status: 'in_progress' },
      { startsAt: { lte: now }, endsAt: { gt: now } },
    ],
  });
  await service.list({ fecha: '2026-11-01' }, user);
  expect(whereOf(1)).toMatchObject({ serviceDate });
  expect(whereOf(1)).not.toHaveProperty('OR');
});

describe('supervisión: estados del turno en la lista', () => {
  const row = (overrides: Record<string, unknown> = {}) => ({
    id: 'shift',
    site: { id: 'site', name: 'Predio', connectivityType: 'with_signal', minutesToSignal: 0 },
    startsAt: new Date('2026-11-01T08:00:00Z'),
    endsAt: new Date('2026-11-01T16:00:00Z'),
    status: 'scheduled',
    closedEarly: false,
    closeReason: null,
    startedAt: null,
    assignments: [
      {
        id: 'assignment',
        guardId: 'guard',
        guard: { id: 'guard', firstName: 'Ana', lastName: 'Ruiz', status: 'active' },
      },
    ],
    events: [],
    syncState: null,
    roundWindowStates: [],
    ...overrides,
  });
  const build = (rows: unknown[]) => {
    const findMany = jest.fn().mockResolvedValue(rows);
    return new SupervisionService(
      {
        tenantPrisma: {
          company: { findUniqueOrThrow: jest.fn().mockResolvedValue({ timezone: 'UTC' }) },
          shift: { findMany },
        },
      } as unknown as PrismaService,
      {} as MarcasService,
      { now: () => now },
    );
  };

  it('un turno sin vigilador asignado figura sin vigilador', async () => {
    const service = build([row({ status: 'unassigned', assignments: [] })]);

    const result = await service.list({}, user);

    expect(result).toEqual([expect.objectContaining({ status: 'without_guard' })]);
  });

  it('un vigilador dado de baja deja el turno sin vigilador', async () => {
    const service = build([
      row({
        assignments: [
          {
            id: 'assignment',
            guardId: 'guard',
            guard: { id: 'guard', firstName: 'Ana', lastName: 'Ruiz', status: 'deactivated' },
          },
        ],
      }),
    ]);

    const result = await service.list({}, user);

    expect(result).toEqual([expect.objectContaining({ status: 'without_guard' })]);
  });

  it('un turno cerrado no figura sin vigilador si después dieron de baja al vigilador', async () => {
    const service = build([
      row({
        status: 'closed',
        assignments: [
          {
            id: 'assignment',
            guardId: 'guard',
            guard: { id: 'guard', firstName: 'Ana', lastName: 'Ruiz', status: 'deactivated' },
          },
        ],
      }),
    ]);

    const result = await service.list({}, user);

    expect(result).toEqual([expect.objectContaining({ status: 'closed' })]);
  });

  it.each([
    { caso: 'auto-cerrado', overrides: { status: 'auto_closed' }, esperado: 'auto_closed' },
    { caso: 'cancelado', overrides: { status: 'cancelled' }, esperado: 'cancelled' },
    {
      caso: 'cancelado por suspensión',
      overrides: { status: 'cancelled_by_suspension' },
      esperado: 'cancelled_by_suspension',
    },
    {
      caso: 'programado ya vencido',
      overrides: { endsAt: new Date('2026-11-01T10:00:00Z') },
      esperado: 'no_show',
    },
    { caso: 'programado futuro', overrides: {}, esperado: 'without_guard' },
    { caso: 'en curso vigente', overrides: { status: 'in_progress' }, esperado: 'without_guard' },
  ])(
    'con el vigilador dado de baja, el turno $caso figura como $esperado',
    async ({ overrides, esperado }) => {
      const service = build([
        row({
          ...overrides,
          assignments: [
            {
              id: 'assignment',
              guardId: 'guard',
              guard: { id: 'guard', firstName: 'Ana', lastName: 'Ruiz', status: 'deactivated' },
            },
          ],
        }),
      ]);

      const result = await service.list({}, user);

      expect(result).toEqual([expect.objectContaining({ status: esperado })]);
    },
  );

  it('un turno cerrado antes de tiempo y que aún no terminó figura como sin cubrir', async () => {
    const service = build([
      row({ status: 'closed', closedEarly: true, closeReason: 'Descompostura' }),
    ]);

    const result = await service.list({}, user);

    expect(result).toEqual([expect.objectContaining({ status: 'uncovered' })]);
  });

  it('un turno programado que ya terminó figura como no presentado', async () => {
    const service = build([row({ endsAt: new Date('2026-11-01T10:00:00Z') })]);

    const result = await service.list({}, user);

    expect(result).toEqual([expect.objectContaining({ status: 'no_show' })]);
  });

  it('el filtro por estado deja solo los turnos del estado pedido', async () => {
    const service = build([row(), row({ id: 'late', endsAt: new Date('2026-11-01T10:00:00Z') })]);

    const result = await service.list({ estado: 'no_show' }, user);

    expect(result.map((item) => item.id)).toEqual(['late']);
  });
});

describe('supervisión: detalle, filtros de marcas y reglas de cobertura', () => {
  const startedAt = new Date('2026-11-01T08:00:00Z');
  const detailShift = (overrides: Record<string, unknown> = {}) => ({
    id: 'shift',
    status: 'in_progress',
    startsAt: startedAt,
    endsAt: new Date('2026-11-01T16:00:00Z'),
    startedAt,
    closedAt: null,
    closedEarly: false,
    closeReason: null,
    closedBy: null,
    connectivityType: 'with_signal',
    syncDeadlineAt: null,
    closedWithoutDataAt: null,
    site: { id: 'site', name: 'Predio', connectivityType: 'with_signal', minutesToSignal: 0 },
    syncState: null,
    assignments: [{ id: 'current', isCurrent: true, guard: null, guardId: null, assignedBy: null }],
    events: [],
    rounds: [],
    roundWindowStates: [],
    checkpointRecords: [],
    invalidScanAttempts: [],
    ...overrides,
  });
  const record = (id: string, flags: { severity: string }[], latitude: number | null = -31.4) => ({
    id,
    checkpointId: `cp-${id}`,
    latitude,
    longitude: latitude === null ? null : -64.2,
    occurredAtDevice: startedAt,
    flags,
  });
  const buildDetail = (shift: unknown, records: unknown[] = []) => {
    const getShiftRecords = jest.fn().mockResolvedValue({ records, phoneWithoutNfc: false });
    return new SupervisionService(
      {
        tenantPrisma: { shift: { findFirst: jest.fn().mockResolvedValue(shift) } },
      } as unknown as PrismaService,
      { getShiftRecords } as unknown as MarcasService,
      { now: () => now },
    );
  };

  it('filtra las marcas con o sin observaciones y por gravedad, y arma el recorrido con coordenadas', async () => {
    const records = [
      record('limpia', []),
      record('grave', [{ severity: 'grave' }]),
      record('leve', [{ severity: 'leve' }], null),
    ];
    const service = buildDetail(detailShift(), records);

    const sinMarcas = await service.detail('shift', user, { marcados: false });
    expect(sinMarcas.records.map((r) => r.id)).toEqual(['limpia']);

    const conMarcas = await service.detail('shift', user, { marcados: true });
    expect(conMarcas.records.map((r) => r.id)).toEqual(['grave', 'leve']);
    // El registro "leve" no tiene coordenadas y no entra al recorrido.
    expect(conMarcas.route.map((point) => point.checkpointId)).toEqual(['cp-grave']);

    const grave = await service.detail('shift', user, { gravedad: 'grave' });
    expect(grave.records.map((r) => r.id)).toEqual(['grave']);
    expect(grave.route.map((point) => point.checkpointId)).toEqual(['cp-grave']);
  });

  it('una ronda sin versión vigente deja su recorrido vacío', async () => {
    const service = buildDetail(
      detailShift({
        rounds: [
          {
            roundId: 'r1',
            roundVersion: null,
            round: { name: 'Perimetral', currentVersion: null },
          },
        ],
      }),
    );

    const detail = await service.detail('shift', user, {});

    expect(detail.routes).toEqual([
      { roundId: 'r1', roundName: 'Perimetral', checkpointIds: [], route: null },
    ]);
  });

  it('un turno cerrado por baja del predio no se puede cubrir aunque sea antes de tiempo', async () => {
    const service = buildDetail(
      detailShift({ status: 'closed', closedEarly: true, closeReason: 'baja del predio' }),
    );

    const detail = await service.detail('shift', user, {});

    expect(detail.canCover).toBe(false);
  });

  it('el detalle de un turno cerrado no figura sin vigilador si después dieron de baja al vigilador', async () => {
    const service = buildDetail(
      detailShift({
        status: 'closed',
        assignments: [
          {
            id: 'current',
            isCurrent: true,
            guardId: 'guard',
            assignedBy: null,
            guard: { id: 'guard', firstName: 'Ana', lastName: 'Ruiz', status: 'deactivated' },
          },
        ],
      }),
    );

    const detail = await service.detail('shift', user, {});

    expect(detail.status).toBe('closed');
  });

  it.each([
    { caso: 'auto-cerrado', overrides: { status: 'auto_closed' }, esperado: 'auto_closed' },
    { caso: 'cancelado', overrides: { status: 'cancelled' }, esperado: 'cancelled' },
    {
      caso: 'cancelado por suspensión',
      overrides: { status: 'cancelled_by_suspension' },
      esperado: 'cancelled_by_suspension',
    },
    {
      caso: 'programado ya vencido',
      overrides: { status: 'scheduled', startedAt: null, endsAt: new Date('2026-11-01T10:00:00Z') },
      esperado: 'no_show',
    },
    {
      caso: 'programado futuro',
      overrides: { status: 'scheduled', startedAt: null },
      esperado: 'without_guard',
    },
    { caso: 'en curso vigente', overrides: { status: 'in_progress' }, esperado: 'without_guard' },
  ])(
    'con el vigilador dado de baja, el detalle de un turno $caso figura como $esperado',
    async ({ overrides, esperado }) => {
      const service = buildDetail(
        detailShift({
          ...overrides,
          assignments: [
            {
              id: 'current',
              isCurrent: true,
              guardId: 'guard',
              assignedBy: null,
              guard: { id: 'guard', firstName: 'Ana', lastName: 'Ruiz', status: 'deactivated' },
            },
          ],
        }),
      );

      const detail = await service.detail('shift', user, {});

      expect(detail.status).toBe(esperado);
    },
  );

  it('un turno cerrado antes de tiempo por otro motivo sí se puede cubrir', async () => {
    const service = buildDetail(
      detailShift({ status: 'closed', closedEarly: true, closeReason: 'Descompostura' }),
    );

    const detail = await service.detail('shift', user, {});

    expect(detail.canCover).toBe(true);
  });

  it('un cierre administrativo de la asignación vigente cuenta para el estado de sincronización', async () => {
    const service = buildDetail(
      detailShift({
        events: [{ type: 'admin_close', assignmentId: 'current', occurredAt: startedAt }],
      }),
    );

    const detail = await service.detail('shift', user, {});

    expect(detail.syncStatus).toEqual({ status: 'completo' });
  });
});
