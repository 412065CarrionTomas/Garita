import { NotFoundException } from '@nestjs/common';
import { ReportsService } from './reports.service';
import { ReportScopeService } from './incident-reports-scope.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { TenantResourceService } from '../auth/tenant-resource.service';

describe('ReportsService.points', () => {
  const user = { userId: 'u1', companyId: 'c1', role: 'admin' as const, status: 'active' as const };
  it.each([
    [7, 'concentrated'],
    [6, 'distributed'],
  ] as const)(
    'clasifica %i de diez registros marcados, contando una vez cada registro',
    async (sameGuard, distribution) => {
      // Dos turnos del mismo vigilador se suman; los registros no se traen, se cuentan en la base.
      const groupBy = jest.fn(({ by }: { by: string[] }) =>
        Promise.resolve(
          by.includes('assignmentId')
            ? [
                { checkpointId: 'p1', assignmentId: 'a1', _count: { _all: 4 } },
                { checkpointId: 'p1', assignmentId: 'a2', _count: { _all: sameGuard - 4 } },
                { checkpointId: 'p1', assignmentId: 'a3', _count: { _all: 10 - sameGuard } },
                // Con menos de tres marcados no entra.
                { checkpointId: 'p2', assignmentId: 'a3', _count: { _all: 2 } },
              ]
            : [
                { checkpointId: 'p1', _count: { _all: 40_000 } },
                { checkpointId: 'p2', _count: { _all: 2 } },
              ],
        ),
      );
      const prisma = {
        tenantPrisma: {
          company: { findUniqueOrThrow: jest.fn().mockResolvedValue({ timezone: 'UTC' }) },
          site: {
            findMany: jest.fn().mockResolvedValue([
              {
                id: 's1',
                name: 'Depósito',
                clientId: 'cl1',
                client: { id: 'cl1', name: 'Cliente' },
              },
            ]),
          },
          checkpointRecord: { groupBy },
          checkpoint: {
            findMany: jest
              .fn()
              .mockResolvedValue([
                { id: 'p1', name: 'Galpón 3', site: { id: 's1', name: 'Depósito' } },
              ]),
          },
          shiftAssignment: {
            findMany: jest.fn().mockResolvedValue([
              { id: 'a1', guardId: 'g1' },
              { id: 'a2', guardId: 'g1' },
              { id: 'a3', guardId: 'g2' },
            ]),
          },
        },
      };
      const service = new ReportsService(
        prisma as unknown as PrismaService,
        new ReportScopeService(
          prisma as unknown as PrismaService,
          { findOwnedOrThrow: jest.fn() } as unknown as TenantResourceService,
          { now: () => new Date('2026-11-01T00:00:00Z') },
        ),
        { now: () => new Date('2026-11-01T00:00:00Z') },
      );
      expect(
        (await service.points({ desde: '2026-10-01', hasta: '2026-11-01' }, user)).items,
      ).toEqual([
        {
          id: 'p1',
          name: 'Galpón 3',
          site: { id: 's1', name: 'Depósito' },
          validRecords: 40_000,
          markedRecords: 10,
          proportion: 10 / 40_000,
          guardCount: 2,
          distribution,
        },
      ]);
      expect(groupBy).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            invalidatedAt: null,
            countsForCompliance: true,
            shift: {
              siteId: { in: ['s1'] },
              status: { notIn: ['cancelled', 'cancelled_by_suspension'] },
            },
            OR: [
              {
                trustedAt: {
                  gte: new Date('2026-10-01T00:00:00Z'),
                  lt: new Date('2026-11-01T00:00:00Z'),
                },
              },
              {
                trustedAt: null,
                occurredAtDevice: {
                  gte: new Date('2026-10-01T00:00:00Z'),
                  lt: new Date('2026-11-01T00:00:00Z'),
                },
              },
            ],
          },
        }),
      );
    },
  );
});

it('paginates recent not-done windows before slicing, including after the first 100', async () => {
  const rows = Array.from({ length: 105 }, (_, index) => ({
    id: String(index),
    shiftId: 'shift',
    round: { name: 'Ronda' },
    status: 'not_done',
    startsAt: new Date(Date.UTC(2026, 9, 1, index)),
    endsAt: new Date(Date.UTC(2026, 9, 1, index + 1)),
    severityLevel: null,
  }));
  const db = {
    company: { findUniqueOrThrow: jest.fn().mockResolvedValue({ timezone: 'UTC' }) },
    site: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ id: 'site', clientId: 'client', client: { id: 'client' } }]),
    },
    roundWindowState: { findMany: jest.fn().mockResolvedValue(rows) },
    shift: {
      findMany: jest
        .fn()
        .mockResolvedValue([
          { id: 'shift', status: 'closed', site: { id: 'site', name: 'Predio' }, assignments: [] },
        ]),
    },
  };
  const service = new ReportsService(
    { tenantPrisma: db } as unknown as PrismaService,
    new ReportScopeService(
      { tenantPrisma: db } as unknown as PrismaService,
      { findOwnedOrThrow: jest.fn() } as unknown as TenantResourceService,
      { now: () => new Date('2026-11-01T00:00:00Z') },
    ),
    { now: () => new Date('2026-11-01T00:00:00Z') },
  );
  const { reportDetailQuerySchema } = await import('@garita/shared');
  const input = reportDetailQuerySchema.parse({
    desde: '2026-10-01',
    hasta: '2026-11-01',
    estado: 'not_done',
    pageSize: 8,
    orden: 'desc',
  });
  const result = await service.detail(input, {
    userId: 'u1',
    companyId: 'c1',
    role: 'admin',
    status: 'active',
  });
  expect(result.items.map(({ id }) => id)).toEqual([
    '104',
    '103',
    '102',
    '101',
    '100',
    '99',
    '98',
    '97',
  ]);
  expect(result.total).toBe(105);
});

describe('ReportsService.siteDayGrid', () => {
  it('arma los casilleros de los predios del alcance con las ventanas del período', async () => {
    const user = {
      userId: 'u1',
      companyId: 'c1',
      role: 'admin' as const,
      status: 'active' as const,
    };
    const sites = [
      { id: 's1', name: 'Depósito', clientId: 'cl1', client: { id: 'cl1', name: 'Cliente' } },
      { id: 's2', name: 'Barrio', clientId: 'cl1', client: { id: 'cl1', name: 'Cliente' } },
    ];
    const windowRow = (id: string, day: string, status: string) => ({
      id,
      shiftId: 'sh1',
      status,
      severityLevel: null,
      startsAt: new Date(`${day}T12:00:00Z`),
      endsAt: new Date(`${day}T14:00:00Z`),
      round: { name: 'Perimetral' },
    });
    const roundWindowFind = jest
      .fn()
      .mockResolvedValue([
        windowRow('w1', '2026-11-10', 'complete'),
        windowRow('w2', '2026-11-11', 'not_done'),
      ]);
    const prisma = {
      tenantPrisma: {
        company: { findUniqueOrThrow: jest.fn().mockResolvedValue({ timezone: 'UTC' }) },
        site: { findMany: jest.fn().mockResolvedValue(sites) },
        roundWindowState: { findMany: roundWindowFind },
        shift: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'sh1',
              status: 'closed',
              site: { id: 's1', name: 'Depósito' },
              assignments: [],
            },
          ]),
        },
      },
    };
    const clock = { now: () => new Date('2026-11-13T00:00:00Z') };
    const service = new ReportsService(
      prisma as unknown as PrismaService,
      new ReportScopeService(
        prisma as unknown as PrismaService,
        { findOwnedOrThrow: jest.fn() } as unknown as TenantResourceService,
        clock,
      ),
      clock,
    );
    const grid = await service.siteDayGrid(
      { desde: '2026-11-10', hasta: '2026-11-13', predio: 's1' },
      user,
    );
    expect(grid).toMatchObject({ desde: '2026-11-10', hasta: '2026-11-13', timezone: 'UTC' });
    expect(grid.days).toEqual(['2026-11-10', '2026-11-11', '2026-11-12']);
    expect(grid.sites).toEqual([
      {
        id: 's1',
        name: 'Depósito',
        cells: [
          { day: '2026-11-10', status: 'ok', evaluated: 1, percentage: 100 },
          { day: '2026-11-11', status: 'failed', evaluated: 1, percentage: 0 },
          { day: '2026-11-12', status: 'none', evaluated: 0, percentage: null },
        ],
      },
    ]);
    // Solo se leen ventanas de los predios del alcance (el predio pedido), sin turnos cancelados.
    expect(roundWindowFind).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          shift: {
            siteId: { in: ['s1'] },
            status: { notIn: ['cancelled', 'cancelled_by_suspension'] },
          },
        }) as unknown,
      }),
    );
  });
});

describe('ReportsService rondas, detalle y pendientes', () => {
  const user = { userId: 'u1', companyId: 'c1', role: 'admin' as const, status: 'active' as const };
  const at = (iso: string) => new Date(iso);
  const sites = [
    { id: 's1', name: 'Depósito', clientId: 'cl1', client: { id: 'cl1', name: 'Cliente' } },
  ];
  const guard = (id: string, firstName: string, lastName: string, status = 'active') => ({
    id,
    firstName,
    lastName,
    status,
  });
  const shifts = [
    {
      id: 'sh1',
      status: 'closed',
      site: { id: 's1', name: 'Depósito' },
      assignments: [
        {
          id: 'a1',
          startsAt: at('2026-10-01T06:00:00Z'),
          result: 'started',
          guard: guard('g1', 'Ana', 'Gómez'),
        },
        // Reemplazada: no es dueña de la ventana aunque empiece después.
        {
          id: 'a9',
          startsAt: at('2026-10-03T06:00:00Z'),
          result: 'replaced',
          guard: guard('g9', 'Carla', 'Díaz'),
        },
      ],
    },
    {
      id: 'sh2',
      status: 'closed',
      site: { id: 's1', name: 'Depósito' },
      assignments: [
        { id: 'a3', startsAt: at('2026-10-02T06:00:00Z'), result: 'started', guard: null },
      ],
    },
    {
      id: 'sh3',
      status: 'closed',
      site: { id: 's1', name: 'Depósito' },
      assignments: [
        {
          id: 'a4',
          startsAt: at('2026-10-04T06:00:00Z'),
          result: 'started',
          guard: guard('g2', 'Bruno', 'Paz', 'deactivated'),
        },
      ],
    },
  ];
  const window = (
    id: string,
    shiftId: string,
    status: string,
    severityLevel: string | null,
    day: string,
  ) => ({
    id,
    shiftId,
    status,
    severityLevel,
    startsAt: at(`2026-10-${day}T08:00:00Z`),
    endsAt: at(`2026-10-${day}T09:00:00Z`),
    round: { name: 'Perimetral' },
  });
  const windows = [
    window('w1', 'sh1', 'complete', 'grave', '05'),
    window('w2', 'sh2', 'not_done', null, '06'),
    window('w3', 'sh3', 'late', null, '07'),
    window('w4', 'sh1', 'complete', 'leve', '08'),
    window('w6', 'sh3', 'complete', null, '09'),
  ];

  function build(overrides: { windows?: unknown[]; shifts?: unknown[] } = {}) {
    const db = {
      company: { findUniqueOrThrow: jest.fn().mockResolvedValue({ timezone: 'UTC' }) },
      site: { findMany: jest.fn().mockResolvedValue(sites) },
      roundWindowState: {
        findMany: jest.fn().mockResolvedValue(overrides.windows ?? windows),
        aggregate: jest.fn(),
      },
      shift: {
        findMany: jest.fn().mockResolvedValue(overrides.shifts ?? shifts),
        aggregate: jest.fn(),
      },
      incident: { aggregate: jest.fn() },
      notice: { aggregate: jest.fn() },
    };
    const prisma = { tenantPrisma: db };
    const service = new ReportsService(
      prisma as unknown as PrismaService,
      new ReportScopeService(
        prisma as unknown as PrismaService,
        { findOwnedOrThrow: jest.fn() } as unknown as TenantResourceService,
        { now: () => new Date('2026-11-01T00:00:00Z') },
      ),
      { now: () => new Date('2026-11-01T00:00:00Z') },
    );
    return { service, db };
  }

  const period = { desde: '2026-10-01', hasta: '2026-11-01' };

  it('el reporte lista los vigiladores del período, marcando los desactivados', async () => {
    const { service } = build();

    const report = await service.report(period, user);

    expect(report.filters.guards).toEqual([
      { id: 'g1', name: 'Ana Gómez' },
      { id: 'g2', name: 'Bruno Paz (desactivado)' },
      { id: 'g9', name: 'Carla Díaz' },
    ]);
    expect(report.filters.sites).toEqual([{ id: 's1', name: 'Depósito' }]);
  });

  it('el reporte filtrado por vigilador cuenta solo sus ventanas', async () => {
    const { service } = build();

    const report = await service.report({ ...period, vigilador: 'g1' }, user);

    expect(report.timezone).toBe('UTC');
    // Ana tiene w1 (grave) y w4 (leve), ambas completas; el resto del período no entra.
    expect(report.totals).toMatchObject({
      complete: 2,
      validated: 1,
      leve: 1,
      evaluated: 2,
      percentage: 100,
    });
    expect(report.byGuard.map((guard) => guard.id)).toEqual(['g1']);
  });

  it('el reporte filtrado por sin asignar cuenta solo las ventanas sin vigilador', async () => {
    const { service } = build();

    const report = await service.report({ ...period, vigilador: 'unassigned' }, user);

    // w2 quedó sin hacer y no tenía vigilador.
    expect(report.totals).toMatchObject({ not_done: 1, evaluated: 1, percentage: 0 });
    expect(report.byGuard).toEqual([expect.objectContaining({ id: null, name: 'Sin vigilador' })]);
  });

  it('una ventana de un turno que no se encuentra corta el reporte con 404', async () => {
    const { service } = build({ windows: [window('x', 'no-existe', 'complete', null, '05')] });

    await expect(service.report(period, user)).rejects.toThrow(NotFoundException);
  });

  it('el detalle excluye ventanas en curso y pagina en el orden pedido', async () => {
    const { service } = build();

    const detail = await service.detail({ ...period, page: 1, pageSize: 10 }, user);

    expect(detail.total).toBe(4);
    expect(detail.items.map((item) => item.id)).toEqual(['w1', 'w2', 'w4', 'w6']);
    expect(detail.items[1]?.guard).toBeNull();
    expect(detail.items[3]?.guard).toEqual({ id: 'g2', name: 'Bruno Paz', deactivated: true });

    const desc = await service.detail({ ...period, page: 1, pageSize: 2, orden: 'desc' }, user);
    expect(desc.items.map((item) => item.id)).toEqual(['w6', 'w4']);
    const page2 = await service.detail({ ...period, page: 2, pageSize: 2 }, user);
    expect(page2.items.map((item) => item.id)).toEqual(['w4', 'w6']);
  });

  it('el detalle filtra por estado, día y vigilador', async () => {
    const { service } = build();

    const complete = await service.detail(
      { ...period, page: 1, pageSize: 10, estado: 'complete' },
      user,
    );
    expect(complete.items.map((item) => item.id)).toEqual(['w1', 'w4', 'w6']);

    const oneDay = await service.detail(
      { ...period, page: 1, pageSize: 10, dia: '2026-10-05' },
      user,
    );
    expect(oneDay.items.map((item) => item.id)).toEqual(['w1']);

    const byGuard = await service.detail(
      { ...period, page: 1, pageSize: 10, vigilador: 'g1' },
      user,
    );
    expect(byGuard.items.map((item) => item.id)).toEqual(['w1', 'w4']);

    const unassigned = await service.detail(
      { ...period, page: 1, pageSize: 10, vigilador: 'unassigned' },
      user,
    );
    expect(unassigned.items.map((item) => item.id)).toEqual(['w2']);
  });

  it('pendientes informa conteos y las fechas más antiguas, o null cuando no hay', async () => {
    const { service, db } = build();
    db.roundWindowState.aggregate.mockResolvedValue({
      _count: 2,
      _min: { inReviewSince: at('2026-10-20T10:00:00Z') },
    });
    db.incident.aggregate.mockResolvedValue({ _count: 0, _min: { createdAt: null } });
    db.notice.aggregate.mockResolvedValue({
      _count: 1,
      _min: { createdAt: at('2026-10-15T09:00:00Z') },
    });
    db.shift.aggregate.mockResolvedValue({
      _count: 3,
      _min: { startsAt: at('2026-11-05T08:00:00Z') },
    });

    const pending = await service.pending({ predio: 's1' }, user);

    expect(pending.inReview).toEqual({ count: 2, oldestAt: '2026-10-20T10:00:00.000Z' });
    expect(pending.incidents).toEqual({ count: 0, oldestAt: null });
    expect(pending.unsynced).toEqual({ count: 1, oldestAt: '2026-10-15T09:00:00.000Z' });
    expect(pending.unassigned).toEqual({ count: 3, nextAt: '2026-11-05T08:00:00.000Z' });
    expect(db.notice.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { siteId: { in: ['s1'] }, kind: 'shift_unsynced', status: 'open' },
      }),
    );
    expect(db.roundWindowState.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: 'in_review',
          shift: {
            siteId: { in: ['s1'] },
            status: { notIn: ['cancelled', 'cancelled_by_suspension'] },
          },
        },
      }),
    );
    expect(db.shift.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          siteId: { in: ['s1'] },
          status: 'unassigned',
          startsAt: { gt: new Date('2026-11-01T00:00:00Z') },
        },
      }),
    );
  });
});

describe('ReportsService.points, desempates y descartes', () => {
  const user = { userId: 'u1', companyId: 'c1', role: 'admin' as const, status: 'active' as const };

  function pointsWith(
    valid: { checkpointId: string; _count: { _all: number } }[],
    marked: { checkpointId: string; assignmentId: string; _count: { _all: number } }[],
    checkpoints: { id: string; name: string; site: { id: string; name: string } }[],
  ) {
    const groupBy = jest.fn(({ by }: { by: string[] }) =>
      Promise.resolve(by.includes('assignmentId') ? marked : valid),
    );
    const checkpointFind = jest.fn().mockResolvedValue(checkpoints);
    const prisma = {
      tenantPrisma: {
        company: { findUniqueOrThrow: jest.fn().mockResolvedValue({ timezone: 'UTC' }) },
        site: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 's1',
              name: 'Depósito',
              clientId: 'cl1',
              client: { id: 'cl1', name: 'Cliente' },
            },
          ]),
        },
        checkpointRecord: { groupBy },
        checkpoint: { findMany: checkpointFind },
        shiftAssignment: { findMany: jest.fn().mockResolvedValue([{ id: 'a1', guardId: 'g1' }]) },
      },
    };
    const service = new ReportsService(
      prisma as unknown as PrismaService,
      new ReportScopeService(
        prisma as unknown as PrismaService,
        { findOwnedOrThrow: jest.fn() } as unknown as TenantResourceService,
        { now: () => new Date('2026-11-01T00:00:00Z') },
      ),
      { now: () => new Date('2026-11-01T00:00:00Z') },
    );
    return { service, checkpointFind };
  }

  it('ordena por proporción, luego por marcados e id, y descarta puntos sin checkpoint', async () => {
    const { service } = pointsWith(
      [
        { checkpointId: 'p2', _count: { _all: 6 } },
        { checkpointId: 'p1', _count: { _all: 6 } },
        { checkpointId: 'p3', _count: { _all: 8 } },
        { checkpointId: 'p4', _count: { _all: 6 } },
      ],
      [
        { checkpointId: 'p2', assignmentId: 'a1', _count: { _all: 3 } },
        { checkpointId: 'p1', assignmentId: 'a1', _count: { _all: 3 } },
        { checkpointId: 'p3', assignmentId: 'a1', _count: { _all: 4 } },
        { checkpointId: 'p4', assignmentId: 'a1', _count: { _all: 3 } },
        // Sin registros válidos en la primera consulta: el denominador es lo marcado.
        { checkpointId: 'p5', assignmentId: 'a1', _count: { _all: 3 } },
      ],
      ['p1', 'p2', 'p3', 'p5'].map((id) => ({
        id,
        name: `Punto ${id}`,
        site: { id: 's1', name: 'Depósito' },
      })),
    );

    const result = await service.points({ desde: '2026-10-01', hasta: '2026-11-01' }, user);

    expect(result.items.map((item) => item.id)).toEqual(['p5', 'p3', 'p1', 'p2']);
    expect(result.items[0]).toMatchObject({ validRecords: 3, markedRecords: 3, proportion: 1 });
  });

  it('sin puntos con tres o más marcados no consulta los checkpoints', async () => {
    const { service, checkpointFind } = pointsWith(
      [],
      [{ checkpointId: 'p1', assignmentId: 'a1', _count: { _all: 2 } }],
      [],
    );

    await expect(
      service.points({ desde: '2026-10-01', hasta: '2026-11-01' }, user),
    ).resolves.toEqual({
      items: [],
    });
    expect(checkpointFind).not.toHaveBeenCalled();
  });
});
