import { Logger } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { SitesService } from './sites.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { TenantResourceService } from '../auth/tenant-resource.service';
import type { ShiftExecutionService } from '../shift-execution/shift-execution.service';
import type { UsersService } from '../users/users.service';
import type { FirebaseIdentityProvider } from '../auth/auth.types';

function setup() {
  const shifts = [{ id: 'shift', assignments: [] }];
  const db = {
    site: {
      findMany: jest.fn().mockResolvedValue([{ id: 'site' }]),
      update: jest.fn().mockResolvedValue({ id: 'site' }),
      updateMany: jest.fn(),
      create: jest.fn(),
    },
    client: {
      findUniqueOrThrow: jest
        .fn()
        .mockResolvedValue({ id: 'client', email: 'old@example.invalid' }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn().mockResolvedValue({ id: 'client' }),
      count: jest.fn().mockResolvedValue(7),
      findMany: jest.fn().mockResolvedValue([]),
    },
    user: {
      count: jest.fn().mockResolvedValue(2),
      findMany: jest.fn().mockResolvedValue([
        { id: 'u1', firebaseUid: 'f1' },
        { id: 'u2', firebaseUid: 'f2' },
      ]),
      findFirst: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({ status: 'invitation_pending' }),
      updateMany: jest.fn(),
    },
    shift: {
      findMany: jest.fn<Promise<typeof shifts>, [{ where: unknown }]>().mockResolvedValue(shifts),
      count: jest.fn<Promise<number>, [{ where: unknown }]>().mockResolvedValue(3),
      updateMany: jest.fn(),
    },
    shiftAssignment: { updateMany: jest.fn() },
    siteSupervisor: { deleteMany: jest.fn() },
    invitation: { updateMany: jest.fn() },
    notificationDevice: { deleteMany: jest.fn() },
    nfcTag: { updateMany: jest.fn() },
  };
  let inTransaction = false;
  const systemUser = { findFirst: jest.fn().mockResolvedValue(null) };
  const prisma = {
    systemPrisma: { user: systemUser },
    tenantPrisma: {
      ...db,
      $transaction: async (action: (tx: typeof db) => unknown) => {
        inTransaction = true;
        try {
          return await action(db);
        } finally {
          inTransaction = false;
        }
      },
    },
  } as unknown as PrismaService;
  const resources = {
    findOwnedOrThrow: jest
      .fn()
      .mockResolvedValue({ id: 'client', clientId: 'client', status: 'active' }),
  };
  const weekly = { countForSite: jest.fn().mockResolvedValue(0), terminateForSites: jest.fn() };
  const progress = { closeForSites: jest.fn() };
  const execution = { notifyGuardToLeaveAfterCommit: jest.fn() };
  const users = {
    create: jest.fn(),
    reactivate: jest.fn(),
    resend: jest.fn().mockResolvedValue({ invitationStatus: 'sent' }),
    detail: jest.fn().mockResolvedValue({ status: 'active' }),
  };
  const firebase = {
    setEmail: jest.fn(() => Promise.resolve()),
    setDisabled: jest.fn(() => {
      expect(inTransaction).toBe(false);
      return Promise.resolve();
    }),
    revokeRefreshTokens: jest.fn(() => {
      expect(inTransaction).toBe(false);
      return Promise.resolve();
    }),
  };
  const service = new SitesService(
    prisma,
    resources as unknown as TenantResourceService,
    { now: () => new Date('2026-11-13T12:00:00Z') },
    weekly,
    progress,
    execution as unknown as ShiftExecutionService,
    firebase as unknown as FirebaseIdentityProvider,
    users as unknown as UsersService,
  );
  return { service, db, resources, firebase, users, systemUser };
}
describe('SitesService audit regressions', () => {
  it('pagina clientes buscando cada palabra y no ordena por predios al supervisor', async () => {
    const { service, db } = setup();
    db.client.count.mockResolvedValueOnce(14).mockResolvedValueOnce(3);
    const page = await service.listClients(
      { buscar: ' ferreyra  peralta ', orden: 'predios', pagina: 2, porPagina: 10 },
      { role: 'supervisor', userId: 'sup' } as never,
    );
    const args = (db.client.findMany.mock.calls as unknown[][])[0]?.[0] as {
      where: { AND: { OR: object[] }[] };
      orderBy: object[];
      skip: number;
      take: number;
    };
    expect(args.where.AND).toHaveLength(2);
    expect(args.where.AND[1]?.OR).toContainEqual({
      lastName: { contains: 'peralta', mode: 'insensitive' },
    });
    expect(args.orderBy).toEqual([{ name: 'asc' }, { id: 'asc' }]);
    expect(args).toMatchObject({ skip: 10, take: 10 });
    expect(page).toMatchObject({ total: 17, paginas: 2, resumen: { active: 14, inactive: 3 } });
  });

  it('ordena por predios descendente desempatando A–Z, y al supervisor solo por nombre', async () => {
    const { service, db } = setup();
    const query = { orden: 'predios', sentido: 'desc', pagina: 1, porPagina: 20 } as const;
    await service.listClients(query, { role: 'admin', userId: 'admin' } as never);
    await service.listClients(query, { role: 'supervisor', userId: 'sup' } as never);
    const orderBy = (call: number) =>
      ((db.client.findMany.mock.calls as unknown[][])[call]?.[0] as { orderBy: object[] }).orderBy;
    expect(orderBy(0)).toEqual([{ sites: { _count: 'desc' } }, { name: 'asc' }, { id: 'asc' }]);
    expect(orderBy(1)).toEqual([{ name: 'asc' }, { id: 'asc' }]);
  });

  it('impacto y cancelacion incluyen no iniciados vencidos y uncovered, y todos los in_progress', async () => {
    const { service, db } = setup();
    const impact = await service.impactSiteDeactivation('site');
    expect(impact).toMatchObject({ shiftsToCancel: 1, inProgressShiftsToClose: 3 });
    expect(db.shift.findMany.mock.calls[0]?.[0].where).toEqual({
      siteId: { in: ['site'] },
      status: { in: ['scheduled', 'unassigned', 'uncovered'] },
    });
    expect(db.shift.count.mock.calls[0]?.[0].where).toEqual({
      siteId: { in: ['site'] },
      status: 'in_progress',
    });
    await service.deactivateSite('site', true, 'admin');
    const cancelQuery = db.shift.findMany.mock.calls.at(-1)?.[0].where;
    expect(cancelQuery).toEqual({
      siteId: { in: ['site'] },
      status: { in: ['scheduled', 'unassigned', 'uncovered'] },
    });
    expect(db.shift.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'cancelled' }) as unknown,
      }),
    );
    expect(db.nfcTag.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { checkpoint: { siteId: { in: ['site'] } }, status: 'active' },
        data: expect.objectContaining({ status: 'removed', endedById: 'admin' }) as unknown,
      }),
    );
  });
  it('borra dispositivos y deshabilita/revoca cada usuario fuera de la transaccion aun ante falla parcial', async () => {
    const { service, db, firebase } = setup();
    firebase.setDisabled.mockRejectedValueOnce(new Error('Firebase unavailable'));
    const logger = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    await service.deactivateClient('client', true, 'admin');
    expect(db.notificationDevice.deleteMany).toHaveBeenCalledWith({
      where: { user: { clientId: 'client' } },
    });
    expect(firebase.setDisabled).toHaveBeenCalledWith('f1', true);
    expect(firebase.setDisabled).toHaveBeenCalledWith('f2', true);
    expect(firebase.revokeRefreshTokens).toHaveBeenCalledWith('f1');
    expect(firebase.revokeRefreshTokens).toHaveBeenCalledWith('f2');
    expect(logger).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'client_user_firebase_deactivation_failed',
        operation: 'disable',
        userId: 'u1',
      }),
    );
    expect(db.nfcTag.updateMany).toHaveBeenCalled();
  });
  it('rechaza alta y edicion bajo cliente inactivo', async () => {
    const { service, resources, db } = setup();
    resources.findOwnedOrThrow.mockResolvedValue({
      id: 'client',
      clientId: 'client',
      status: 'inactive',
    });
    await expect(
      service.createSite({
        clientId: 'client',
        companyId: 'c',
        name: 'Site',
        address: 'Street',
        latitude: -34,
        longitude: -58,
      }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(service.updateSite('site', { name: 'Changed' })).rejects.toMatchObject({
      status: 409,
    });
    expect(db.site.create).not.toHaveBeenCalled();
    expect(db.site.update).not.toHaveBeenCalled();
  });
});

describe('contacto único del cliente', () => {
  const contact = {
    id: 'u1',
    firebaseUid: 'f1',
    email: 'old@example.invalid',
    status: 'invitation_pending',
  };
  const input = {
    name: 'Cliente',
    firstName: 'Ana',
    lastName: 'Paz',
    phone: '+541112345678',
    email: 'new@example.invalid',
    taxId: '',
  };

  it('al corregir el correo cambia el login, anula el enlace anterior y reenvía si está pendiente', async () => {
    const { service, db, firebase, users } = setup();
    db.user.findFirst.mockResolvedValue(contact);
    await expect(service.updateClient('client', input, 'admin')).resolves.toMatchObject({
      invitationStatus: 'sent',
    });
    expect(firebase.setEmail).toHaveBeenCalledWith('f1', 'new@example.invalid');
    expect(db.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ email: 'new@example.invalid' }) as unknown,
      }),
    );
    expect(db.invitation.updateMany).toHaveBeenCalled();
    expect(users.resend).toHaveBeenCalledWith('u1', 'admin');
    expect(db.client.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ taxId: null, position: null }) as unknown,
      }),
    );
  });

  it('no reenvía si la cuenta ya está activa ni toca Firebase si el correo no cambia', async () => {
    const { service, db, firebase, users } = setup();
    db.user.findFirst.mockResolvedValue({ ...contact, status: 'active' });
    db.user.update.mockResolvedValue({ ...contact, status: 'active' });
    await service.updateClient('client', input, 'admin');
    expect(users.resend).not.toHaveBeenCalled();
    firebase.setEmail.mockClear();
    await service.updateClient('client', { ...input, email: contact.email }, 'admin');
    expect(firebase.setEmail).not.toHaveBeenCalled();
  });

  it('no reenvía si activó su cuenta durante la edición ni cambia el acceso por mayúsculas', async () => {
    const { service, db, firebase, users } = setup();
    db.user.findFirst.mockResolvedValue(contact);
    db.user.update.mockResolvedValueOnce({ ...contact, status: 'active' });
    await expect(service.updateClient('client', input, 'admin')).resolves.toMatchObject({
      invitationStatus: null,
    });
    firebase.setEmail.mockClear();
    db.user.findFirst.mockResolvedValue({ ...contact, email: 'OLD@example.invalid' });
    await service.updateClient('client', { ...input, email: 'old@example.invalid' }, 'admin');
    expect(firebase.setEmail).not.toHaveBeenCalled();
    expect(users.resend).not.toHaveBeenCalled();
  });

  it('rechaza un correo en uso y restaura Firebase si falla la base', async () => {
    const { service, db, firebase, systemUser } = setup();
    db.user.findFirst.mockResolvedValue(contact);
    systemUser.findFirst.mockResolvedValueOnce({ id: 'otro' });
    await expect(service.updateClient('client', input, 'admin')).rejects.toMatchObject({
      status: 409,
    });
    expect(systemUser.findFirst).toHaveBeenCalledWith({
      where: { email: { in: [input.email], mode: 'insensitive' } },
    });
    expect(firebase.setEmail).not.toHaveBeenCalled();
    db.client.update.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('dup', {
        code: 'P2002',
        clientVersion: 'x',
        meta: { target: ['companyId', 'taxId'] },
      }),
    );
    await expect(service.updateClient('client', input, 'admin')).rejects.toThrow(
      'Ya existe un cliente con ese CUIT',
    );
    expect(firebase.setEmail).toHaveBeenLastCalledWith('f1', 'old@example.invalid');
  });

  it('reactiva cliente, predios y contacto; informa la falla de acceso sin deshacer el cliente', async () => {
    const { service, db, users } = setup();
    db.user.findFirst.mockResolvedValue(contact);
    await expect(service.reactivateClient('client', 'admin')).resolves.toMatchObject({
      access: 'restored',
    });
    expect(db.site.updateMany).toHaveBeenCalledWith({
      where: { clientId: 'client' },
      data: { status: 'active' },
    });
    expect(users.reactivate).toHaveBeenCalledTimes(1);
    users.detail.mockResolvedValueOnce({ status: 'invitation_pending' });
    await expect(service.reactivateClient('client', 'admin')).resolves.toMatchObject({
      access: 'invited',
    });
    const logger = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    users.reactivate.mockRejectedValueOnce(new Error('Firebase'));
    await expect(service.reactivateClient('client', 'admin')).resolves.toMatchObject({
      access: 'failed',
    });
    logger.mockRestore();
    db.client.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(service.reactivateClient('client', 'admin')).rejects.toMatchObject({
      status: 409,
    });
  });
});

describe('sites for the guard', () => {
  it('lists own sites with next shift, rounds and supervisor names only', async () => {
    const findMany = jest.fn().mockResolvedValue([
      {
        id: 'site',
        name: 'Parque',
        address: 'Ruta 9 km 4',
        latitude: new Prisma.Decimal('-31.4'),
        longitude: new Prisma.Decimal('-64.1'),
        accessInstructions: 'Portón norte',
        supervisors: [{ user: { firstName: 'Ana', lastName: 'Paz' } }],
        rounds: [
          { name: 'Perimetral', currentVersion: { id: 'v1', _count: { checkpoints: 8 } } },
          { name: 'Interna', currentVersion: null },
        ],
        shifts: [
          {
            startsAt: new Date('2026-11-14T01:00:00Z'),
            assignments: [{ startsAt: new Date('2026-11-14T03:00:00Z') }],
          },
        ],
      },
    ]);
    const service = new SitesService(
      { tenantPrisma: { site: { findMany } } } as unknown as PrismaService,
      {} as TenantResourceService,
      { now: () => new Date('2026-11-13T12:00:00Z') },
      {} as never,
      {} as never,
      {} as ShiftExecutionService,
      {} as FirebaseIdentityProvider,
      {} as UsersService,
    );
    const sites = await service.listForGuard({
      userId: 'guard',
      companyId: 'company',
      role: 'guard',
      status: 'active',
    });
    expect((findMany.mock.lastCall as unknown[] | undefined)?.[0]).toMatchObject({
      where: {
        status: 'active',
        shifts: {
          some: {
            assignments: { some: { guardId: 'guard', isCurrent: true, active: true } },
            endsAt: { gte: new Date('2026-08-15T12:00:00Z') },
          },
        },
      },
    });
    expect(sites).toEqual([
      {
        id: 'site',
        name: 'Parque',
        address: 'Ruta 9 km 4',
        latitude: -31.4,
        longitude: -64.1,
        accessInstructions: 'Portón norte',
        supervisors: ['Ana Paz'],
        rounds: [
          { name: 'Perimetral', checkpoints: 8, versionId: 'v1' },
          { name: 'Interna', checkpoints: 0, versionId: null },
        ],
        nextShiftAt: '2026-11-14T03:00:00.000Z',
      },
    ]);
  });
});
