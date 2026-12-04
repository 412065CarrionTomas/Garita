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

  it('ordena seguimientos con la misma antigüedad por identificador', async () => {
    const sameDay = new Date('2026-10-20T00:00:00Z');
    const { service, detailWheres } = setup([
      { id: 'i2', createdAt: sameDay, classifications: [] },
      { id: 'i1', createdAt: sameDay, classifications: [] },
    ]);
    await service.incidents({ desde: '2026-10-01', hasta: '2026-11-01' }, user);
    expect(detailWheres).toEqual([{ id: { in: ['i1', 'i2'] }, followUpStatus: 'open' }]);
  });

  it('pide el detalle solo de los seguimientos que siguen abiertos', async () => {
    const { service, detailWheres } = setup([
      { id: 'i1', createdAt: new Date('2026-10-20T00:00:00Z'), classifications: [] },
    ]);
    await service.incidents({ desde: '2026-10-01', hasta: '2026-11-01' }, user);
    expect(detailWheres).toEqual([{ id: { in: ['i1'] }, followUpStatus: 'open' }]);
  });
});

describe('IncidentReportsService.incidentDetail, filtros de franja, día y clasificación', () => {
  const user = { userId: 'u1', companyId: 'c1', role: 'admin' as const, status: 'active' as const };
  const lastWhere = (findMany: jest.Mock) =>
    (findMany.mock.calls.at(-1) as [{ where: Record<string, unknown> }])[0].where;

  it('la franja de 8 a 10 cubre cada día del período en la hora local de la empresa', async () => {
    // Buenos Aires está en UTC-3: 8 a 10 locales son 11 a 13 UTC.
    const { service, findMany } = setupDetail('America/Argentina/Buenos_Aires');

    await service.incidentDetail(
      { desde: '2026-10-01', hasta: '2026-11-01', franja: 8, page: 1, pageSize: 10 },
      user,
    );

    // Un rango por cada día de octubre, con trustedAt y con occurredAtDevice: 31 × 2 cláusulas.
    const or = lastWhere(findMany).OR as unknown[];
    expect(or).toHaveLength(62);
    expect(or).toEqual(
      expect.arrayContaining([
        {
          trustedAt: {
            gte: new Date('2026-10-01T11:00:00Z'),
            lt: new Date('2026-10-01T13:00:00Z'),
          },
        },
        {
          trustedAt: {
            gte: new Date('2026-10-31T11:00:00Z'),
            lt: new Date('2026-10-31T13:00:00Z'),
          },
        },
      ]),
    );
  });

  it('la franja nocturna de 22 termina a medianoche del día siguiente', async () => {
    const { service, findMany } = setupDetail();

    await service.incidentDetail(
      { desde: '2026-10-01', hasta: '2026-10-02', franja: 22, page: 1, pageSize: 10 },
      user,
    );

    expect(lastWhere(findMany).OR).toEqual([
      {
        trustedAt: { gte: new Date('2026-10-01T22:00:00Z'), lt: new Date('2026-10-02T00:00:00Z') },
      },
      {
        trustedAt: null,
        occurredAtDevice: {
          gte: new Date('2026-10-01T22:00:00Z'),
          lt: new Date('2026-10-02T00:00:00Z'),
        },
      },
    ]);
  });

  it('el día de la semana elige solo sus fechas dentro del período', async () => {
    const { service, findMany } = setupDetail();

    // 3 = jueves: en octubre de 2026 caen el 1, 8, 15, 22 y 29 (cinco, no cuatro).
    await service.incidentDetail(
      { desde: '2026-10-01', hasta: '2026-11-01', dia: 3, page: 1, pageSize: 10 },
      user,
    );

    const or = lastWhere(findMany).OR as unknown[];
    expect(or).toHaveLength(10);
    expect(or).toEqual(
      expect.arrayContaining([
        {
          trustedAt: {
            gte: new Date('2026-10-01T00:00:00Z'),
            lt: new Date('2026-10-02T00:00:00Z'),
          },
        },
        {
          trustedAt: {
            gte: new Date('2026-10-29T00:00:00Z'),
            lt: new Date('2026-10-30T00:00:00Z'),
          },
        },
      ]),
    );
  });

  it('un día de la semana sin fechas en el período no devuelve incidentes', async () => {
    const { service, findMany } = setupDetail();

    // Único día del período: lunes 5 de octubre. Pedimos miércoles (2).
    await service.incidentDetail(
      { desde: '2026-10-05', hasta: '2026-10-06', dia: 2, page: 1, pageSize: 10 },
      user,
    );

    const start = new Date('2026-10-05T00:00:00Z');
    expect(lastWhere(findMany).OR).toEqual([
      { trustedAt: { gte: start, lt: start } },
      { trustedAt: null, occurredAtDevice: { gte: start, lt: start } },
    ]);
  });

  it('filtra por gravedad (incluida la pendiente), tipo, seguimiento y clasificación', async () => {
    const { service, findMany } = setupDetail();
    const base = { desde: '2026-10-01', hasta: '2026-11-01', page: 1, pageSize: 10 } as const;

    await service.incidentDetail({ ...base, gravedad: 'none' }, user);
    expect(lastWhere(findMany)).toMatchObject({ severity: null });

    await service.incidentDetail({ ...base, gravedad: 'high' }, user);
    expect(lastWhere(findMany)).toMatchObject({ severity: 'high' });

    await service.incidentDetail(
      { ...base, tipo: 'intrusion', seguimiento: 'open', clasificacion: 'internal' },
      user,
    );
    expect(lastWhere(findMany)).toMatchObject({
      type: 'intrusion',
      followUpStatus: 'open',
      classificationStatus: 'internal',
    });
  });
});

function setupDetail(timezone = 'UTC') {
  const findMany = jest.fn().mockResolvedValue([]);
  const prisma = {
    tenantPrisma: {
      company: { findUniqueOrThrow: jest.fn().mockResolvedValue({ timezone }) },
      site: { findMany: jest.fn().mockResolvedValue([]) },
      incident: { findMany, count: jest.fn().mockResolvedValue(0) },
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
  return { service, findMany };
}
