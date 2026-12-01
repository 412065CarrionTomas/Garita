import { IncidentReportsService } from './incident-reports.service';
import { ReportScopeService } from './incident-reports-scope.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { TenantResourceService } from '../auth/tenant-resource.service';

describe('IncidentReportsService.incidents, seguimientos abiertos', () => {
  const user = { userId: 'u1', companyId: 'c1', role: 'admin' as const, status: 'active' as const };
  function setup(openRows: unknown[]) {
    const detailWheres: Record<string, unknown>[] = [];
    const findMany = jest.fn((args: { where: Record<string, unknown> }) => {
      // El reporte del período tiene OR; el detalle se pide por id; el listado de abiertos no.
      if ('OR' in args.where) return Promise.resolve([]);
      if ('id' in args.where) {
        detailWheres.push(args.where);
        return Promise.resolve([]);
      }
      return Promise.resolve(openRows);
    });
    const prisma = {
      tenantPrisma: {
        company: {
          findUniqueOrThrow: jest.fn().mockResolvedValue({ timezone: 'UTC' }),
        },
        site: { findMany: jest.fn().mockResolvedValue([]) },
        incident: { findMany },
      },
    };
    const service = new IncidentReportsService(
      prisma as unknown as PrismaService,
      new ReportScopeService(
        prisma as unknown as PrismaService,
        { findOwnedOrThrow: jest.fn() } as unknown as TenantResourceService,
        { now: () => new Date('2026-11-01T00:00:00Z') },
      ),
      { now: () => new Date('2026-11-01T00:00:00Z') },
    );
    return { service, detailWheres };
  }

  it('no pide el detalle cuando no hay seguimientos abiertos', async () => {
    const { service, detailWheres } = setup([]);
    const report = await service.incidents({ desde: '2026-10-01', hasta: '2026-11-01' }, user);
    expect(report.openFollowUps).toEqual([]);
    expect(detailWheres).toEqual([]);
  });

  it('pide el detalle solo de los seguimientos que siguen abiertos', async () => {
    const { service, detailWheres } = setup([
      { id: 'i1', createdAt: new Date('2026-10-20T00:00:00Z'), classifications: [] },
    ]);
    await service.incidents({ desde: '2026-10-01', hasta: '2026-11-01' }, user);
    expect(detailWheres).toEqual([{ id: { in: ['i1'] }, followUpStatus: 'open' }]);
  });
});
