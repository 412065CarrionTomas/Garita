import { NotFoundException } from '@nestjs/common';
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

describe('avisos: errores, filtros y detalle', () => {
  const user = {
    userId: 'u1',
    companyId: 'c1',
    role: 'supervisor',
    status: 'active',
  } as unknown as AuthenticatedUser;
  const createService = (overrides: {
    systemPrisma?: Record<string, unknown>;
    tenantPrisma?: Record<string, unknown>;
    emitToSite?: jest.Mock;
    notifySiteStaff?: jest.Mock;
    findOwnedOrThrow?: jest.Mock;
  }) =>
    new NoticesService(
      {
        systemPrisma: overrides.systemPrisma ?? {},
        tenantPrisma: overrides.tenantPrisma ?? {},
      } as unknown as PrismaService,
      {
        findOwnedOrThrow: overrides.findOwnedOrThrow ?? jest.fn().mockResolvedValue(undefined),
      } as unknown as TenantResourceService,
      {
        notifySiteStaff: overrides.notifySiteStaff ?? jest.fn().mockResolvedValue(undefined),
        notifyUsers: jest.fn().mockResolvedValue(undefined),
      },
      { emitToSite: overrides.emitToSite ?? jest.fn() },
    );

  it('no oculta un error de base distinto de duplicado y no notifica nada', async () => {
    const notifySiteStaff = jest.fn();
    const emitToSite = jest.fn();
    const service = createService({
      systemPrisma: { notice: { create: jest.fn().mockRejectedValue(new Error('base caída')) } },
      notifySiteStaff,
      emitToSite,
    });

    await expect(
      service.raise({
        companyId: 'company',
        siteId: 'site',
        shiftId: 'shift',
        kind: 'round_missed',
        subjectId: 'window-2',
      }),
    ).rejects.toThrow('base caída');
    expect(notifySiteStaff).not.toHaveBeenCalled();
    expect(emitToSite).not.toHaveBeenCalled();
  });

  it('no emite el cambio si el aviso ya no estaba abierto cuando se resuelve', async () => {
    const emitToSite = jest.fn();
    const updateMany = jest.fn().mockResolvedValue({ count: 0 });
    const service = createService({
      systemPrisma: {
        notice: {
          findUnique: jest
            .fn()
            .mockResolvedValue({ id: 'n1', companyId: 'c1', siteId: 's1', status: 'open' }),
          updateMany,
        },
      },
      emitToSite,
    });

    await service.resolve({
      companyId: 'c1',
      kind: 'round_missed',
      subjectId: 'w',
      resolution: 'ok',
    } as unknown as Parameters<NoticesService['resolve']>[0]);

    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(emitToSite).not.toHaveBeenCalled();
  });

  it('filtra por estado, tipo, predio, turno y no vistos, y pagina con su total', async () => {
    const findMany = jest.fn().mockResolvedValue([
      {
        id: 'n1',
        views: [{ seenAt: new Date('2026-11-01T10:00:00Z') }],
        site: { name: 'Predio', minutesToSignal: 5 },
        shift: { startsAt: new Date(), endsAt: new Date() },
      },
      { id: 'n2', views: [], site: { name: 'Predio', minutesToSignal: 5 }, shift: {} },
    ]);
    const count = jest
      .fn()
      .mockResolvedValueOnce(12)
      .mockResolvedValueOnce(4)
      .mockResolvedValueOnce(2);
    const service = createService({ tenantPrisma: { notice: { findMany, count } } });

    const result = await service.list(
      {
        status: 'open',
        kind: 'round_missed',
        siteId: 's1',
        shiftId: 'sh1',
        seen: 'no',
        page: 2,
        pageSize: 10,
      },
      'u1',
    );

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: 'open',
          kind: 'round_missed',
          siteId: 's1',
          shiftId: 'sh1',
          views: { none: { userId: 'u1' } },
        },
        skip: 10,
        take: 10,
      }),
    );
    expect(count).toHaveBeenCalledWith({
      where: expect.objectContaining({ status: 'open', kind: 'round_missed' }) as unknown,
    });
    expect(result.total).toBe(12);
    expect(result.openCount).toBe(4);
    expect(result.unseenOpenCount).toBe(2);
    expect(result.items.map((item) => item.seenAt)).toEqual([
      new Date('2026-11-01T10:00:00Z'),
      null,
    ]);
  });

  it('sin paginar el total es la cantidad traída y no cuenta por separado', async () => {
    const count = jest.fn().mockResolvedValueOnce(3).mockResolvedValueOnce(1);
    const service = createService({
      tenantPrisma: {
        notice: {
          findMany: jest.fn().mockResolvedValue([
            { id: 'n1', views: [], site: {}, shift: {} },
            { id: 'n2', views: [], site: {}, shift: {} },
          ]),
          count,
        },
      },
    });

    const result = await service.list({} as Parameters<NoticesService['list']>[0], 'u1');

    expect(result.total).toBe(2);
    expect(count).toHaveBeenCalledTimes(2);
  });

  it('marcar todo como visto respeta la suspensión del usuario', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const service = createService({ tenantPrisma: { notice: { findMany } } });
    const suspended = {
      ...user,
      suspension: { shiftIds: ['sh-1'], panicIds: [] },
    } as AuthenticatedUser;

    await service.markAllSeen({}, suspended);

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ shift: expect.any(Object) as unknown }) as unknown,
      }),
    );
  });

  it('responde 404 si el aviso no existe al pedir el detalle', async () => {
    const service = createService({
      tenantPrisma: { notice: { findFirst: jest.fn().mockResolvedValue(null) } },
    });

    await expect(service.detail('n404', 'u1')).rejects.toThrow(NotFoundException);
  });
});
