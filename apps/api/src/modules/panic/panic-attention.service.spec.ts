import type { AuthenticatedUser } from '../auth/auth.types';
import type { TenantResourceService } from '../auth/tenant-resource.service';
import type { PrismaService } from '../prisma/prisma.service';
import { PanicAttentionService } from './panic-attention.service';

const user = {
  userId: 'u1',
  companyId: 'c1',
  role: 'admin',
  status: 'active',
} as unknown as AuthenticatedUser;

function setup() {
  const panicAlert = {
    findMany: jest.fn().mockResolvedValue([]),
    count: jest.fn().mockResolvedValue(0),
  };
  const company = {
    findUniqueOrThrow: jest.fn().mockResolvedValue({ timezone: 'America/Argentina/Buenos_Aires' }),
  };
  const service = new PanicAttentionService(
    { tenantPrisma: { panicAlert, company } } as unknown as PrismaService,
    {} as TenantResourceService,
    { now: () => new Date('2026-12-01T12:00:00Z') },
    { emitToSite: jest.fn() },
  );
  return { service, panicAlert, company };
}

it('lists what still has to be attended first, before paging', async () => {
  const { service, panicAlert, company } = setup();
  await service.list({ estado: 'open', pagina: 2, porPagina: 10 }, user);
  expect(panicAlert.findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { status: { not: 'resolved' } },
      orderBy: [{ status: 'asc' }, { receivedAt: 'desc' }, { id: 'desc' }],
      skip: 10,
      take: 10,
    }),
  );
  expect(company.findUniqueOrThrow).not.toHaveBeenCalled();
});

it('filters by guard and by whole days of the company timezone', async () => {
  const { service, panicAlert } = setup();
  await service.list(
    { vigilador: 'g1', desde: '2026-11-20', hasta: '2026-11-21', pagina: 1, porPagina: 10 },
    user,
  );
  expect(panicAlert.findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: {
        guardId: 'g1',
        triggeredAt: {
          gte: new Date('2026-11-20T03:00:00Z'),
          lt: new Date('2026-11-22T03:00:00Z'),
        },
      },
    }),
  );
});
