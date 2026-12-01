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
            shift: { siteId: { in: ['s1'] }, status: { not: 'cancelled' } },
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
    // Solo se leen ventanas de los predios del alcance (el predio pedido).
    expect(roundWindowFind).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          shift: expect.objectContaining({ siteId: { in: ['s1'] } }) as unknown,
        }) as unknown,
      }),
    );
  });
});
