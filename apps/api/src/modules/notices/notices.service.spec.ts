import { Prisma } from '../../generated/prisma/client';
import { NoticesService } from './notices.service';
import type { AuthenticatedUser } from '../auth/auth.types';
import type { PrismaService } from '../prisma/prisma.service';
import type { TenantResourceService } from '../auth/tenant-resource.service';
import type { RealtimePort } from '../../common/ports/realtime.port';

describe('NoticesService', () => {
  it('raises a key once and delivers only the created notice', async () => {
    const duplicate = new Prisma.PrismaClientKnownRequestError('duplicate', {
      code: 'P2002',
      clientVersion: '7.0.0',
    });
    const create = jest
      .fn()
      .mockResolvedValueOnce({
        id: 'notice-1',
        kind: 'round_missed',
        siteId: 'site-1',
        shiftId: 'shift-1',
      })
      .mockRejectedValueOnce(duplicate);
    const prisma = {
      systemPrisma: {
        notice: { create },
        site: { findUnique: jest.fn().mockResolvedValue({ name: 'Predio A' }) },
      },
    } as unknown as PrismaService;
    const notifySiteStaff = jest.fn().mockResolvedValue(undefined);
    const emitToSite = jest.fn();
    const notifications = { notifySiteStaff, notifyUsers: jest.fn().mockResolvedValue(undefined) };
    const realtime = { emitToSite } as unknown as RealtimePort;
    const service = new NoticesService(
      prisma,
      {} as TenantResourceService,
      notifications,
      realtime,
    );
    const input = {
      companyId: 'company-1',
      siteId: 'site-1',
      shiftId: 'shift-1',
      kind: 'round_missed' as const,
      subjectId: 'window-1',
    };
    await service.raise(input);
    await service.raise(input);
    expect(create).toHaveBeenCalledTimes(2);
    expect(notifySiteStaff).toHaveBeenCalledTimes(1);
    expect(emitToSite).toHaveBeenCalledTimes(1);
  });
});

describe('HU-35 preferencias de push', () => {
  it.each(['shift_not_started', 'shift_closed_early', 'shift_without_guard'] as const)(
    '%s se crea igual y solo el mutable excluye a la supervisora',
    async (kind) => {
      const create = jest
        .fn<Promise<unknown>, [unknown]>()
        .mockResolvedValue({ id: 'notice', kind, siteId: 'site', shiftId: 'shift' });
      const findMany = jest.fn().mockResolvedValue([{ userId: 'muted-supervisor' }]);
      const notifySiteStaff = jest.fn().mockResolvedValue(undefined);
      const prisma = {
        systemPrisma: {
          notice: { create },
          notificationPreference: { findMany },
          site: { findUnique: jest.fn().mockResolvedValue({ name: 'Predio' }) },
        },
      } as unknown as PrismaService;
      const service = new NoticesService(
        prisma,
        {} as TenantResourceService,
        { notifySiteStaff, notifyUsers: jest.fn().mockResolvedValue(undefined) },
        { emitToSite: jest.fn() },
      );
      await service.raise({
        companyId: 'company',
        siteId: 'site',
        shiftId: 'shift',
        subjectId: 'subject',
        kind,
        pushBody: 'Cerrado a las 14:00, recibido a las 17:20',
      });
      expect(create).toHaveBeenCalledTimes(1);
      const creation = create.mock.calls[0]?.[0];
      expect(creation).toHaveProperty('data');
      expect(creation).not.toHaveProperty('data.pushBody');
      expect(notifySiteStaff).toHaveBeenCalledWith(
        expect.objectContaining({
          excludeUserIds: kind === 'shift_not_started' ? ['muted-supervisor'] : [],
          payload: expect.objectContaining({
            body: 'Cerrado a las 14:00, recibido a las 17:20',
          }) as unknown,
        }),
      );
      if (kind === 'shift_not_started')
        expect(findMany).toHaveBeenCalledWith({
          where: { companyId: 'company', kind, push: false },
          select: { userId: true },
        });
      else expect(findMany).not.toHaveBeenCalled();
    },
  );
});

describe('marcar todos como vistos', () => {
  const user = {
    userId: 'u1',
    companyId: 'c1',
    role: 'supervisor',
    status: 'active',
  } as unknown as AuthenticatedUser;

  it('marca solo lo abierto y sin ver del usuario, dentro de los filtros y de a tandas', async () => {
    const findMany = jest
      .fn()
      .mockResolvedValue(Array.from({ length: 1500 }, (_, i) => ({ id: `n${String(i)}` })));
    const createMany = jest.fn(({ data }: { data: unknown[] }) =>
      Promise.resolve({ count: data.length }),
    );
    const service = new NoticesService(
      {
        tenantPrisma: { notice: { findMany }, noticeView: { createMany } },
      } as unknown as PrismaService,
      {} as TenantResourceService,
      { notifySiteStaff: jest.fn(), notifyUsers: jest.fn() },
      {} as RealtimePort,
    );
    await expect(
      service.markAllSeen({ kind: 'shift_unsynced', siteId: 's1' }, user),
    ).resolves.toEqual({ count: 1500 });
    expect(findMany).toHaveBeenCalledWith({
      where: {
        status: 'open',
        kind: 'shift_unsynced',
        siteId: 's1',
        views: { none: { userId: 'u1' } },
      },
      select: { id: true },
    });
    expect(createMany).toHaveBeenCalledTimes(2);
    expect(createMany.mock.calls[0]?.[0].data[0]).toEqual({
      noticeId: 'n0',
      userId: 'u1',
      companyId: 'c1',
    });
  });

  it('sin nada por ver no escribe', async () => {
    const createMany = jest.fn();
    const service = new NoticesService(
      {
        tenantPrisma: {
          notice: { findMany: jest.fn().mockResolvedValue([]) },
          noticeView: { createMany },
        },
      } as unknown as PrismaService,
      {} as TenantResourceService,
      { notifySiteStaff: jest.fn(), notifyUsers: jest.fn() },
      {} as RealtimePort,
    );
    await expect(service.markAllSeen({}, user)).resolves.toEqual({ count: 0 });
    expect(createMany).not.toHaveBeenCalled();
  });
});
