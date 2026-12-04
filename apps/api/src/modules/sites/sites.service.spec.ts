import { Logger } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { SitesService } from './sites.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { TenantResourceService } from '../auth/tenant-resource.service';
import type { ShiftExecutionService } from '../shift-execution/shift-execution.service';
import type { UsersService } from '../users/users.service';
import type { FirebaseIdentityProvider } from '../auth/auth.types';

// Métodos de Prisma que un test reemplaza para su caso (p. ej. findFirst o create).
interface Overrides {
  client?: Record<string, jest.Mock>;
  site?: Record<string, jest.Mock>;
  siteSupervisor?: Record<string, jest.Mock>;
}

function setup(overrides: Overrides = {}) {
  const shifts = [{ id: 'shift', assignments: [] }];
  const db = {
    site: {
      findMany: jest.fn().mockResolvedValue([{ id: 'site' }]),
      update: jest.fn().mockResolvedValue({ id: 'site' }),
      updateMany: jest.fn(),
      create: jest.fn(),
      ...overrides.site,
    },
    client: {
      findUniqueOrThrow: jest
        .fn()
        .mockResolvedValue({ id: 'client', email: 'old@example.invalid' }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn().mockResolvedValue({ id: 'client' }),
      count: jest.fn().mockResolvedValue(7),
      findMany: jest.fn().mockResolvedValue([]),
      ...overrides.client,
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
    siteSupervisor: { deleteMany: jest.fn(), ...overrides.siteSupervisor },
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
  afterEach(() => {
    jest.restoreAllMocks();
  });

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

describe('SitesService ramas de clientes, predios y supervisores', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const clientInput = {
    name: 'Ferretería Sur',
    firstName: 'Ana',
    lastName: 'Pérez',
    phone: '+54 11 5555-1234',
    email: 'ana@example.invalid',
    taxId: '30714200123',
  };
  const prismaConflict = (meta?: Record<string, unknown>) =>
    new Prisma.PrismaClientKnownRequestError('duplicado', {
      code: 'P2002',
      clientVersion: '7.0.0',
      ...(meta ? { meta } : {}),
    });

  it.each([
    ['recientes', 'desc', [{ createdAt: 'desc' }, { id: 'asc' }]],
    [
      'contacto',
      'desc',
      [{ firstName: 'desc' }, { lastName: 'desc' }, { name: 'asc' }, { id: 'asc' }],
    ],
    ['telefono', 'asc', [{ phone: 'asc' }, { name: 'asc' }, { id: 'asc' }]],
    ['estado', 'desc', [{ status: 'desc' }, { name: 'asc' }, { id: 'asc' }]],
    ['nombre', 'desc', [{ name: 'desc' }, { id: 'asc' }]],
  ] as const)('ordena clientes por %s en sentido %s', async (orden, sentido, expected) => {
    const { service, db } = setup();

    await service.listClients({ orden, sentido, pagina: 1, porPagina: 10 }, {
      role: 'admin',
      userId: 'admin',
    } as never);

    const args = (db.client.findMany.mock.calls as unknown[][])[0]?.[0] as { orderBy: unknown };
    expect(args.orderBy).toEqual(expected);
  });

  it('busca el CUIT sin guiones cuando el término es numérico', async () => {
    const { service, db } = setup();

    await service.listClients({ buscar: '30-7142', orden: 'nombre', pagina: 1, porPagina: 10 }, {
      role: 'admin',
      userId: 'admin',
    } as never);

    const args = (db.client.findMany.mock.calls as unknown[][])[0]?.[0] as {
      where: { AND: { OR: object[] }[] };
    };
    expect(args.where.AND[0]?.OR).toContainEqual({ taxId: { contains: '307142' } });
  });

  it.each([
    ['active', 14],
    ['inactive', 3],
    [undefined, 17],
  ] as const)('el total con estado %s es %i', async (estado, expectedTotal) => {
    const { service, db } = setup();
    db.client.count.mockResolvedValueOnce(14).mockResolvedValueOnce(3);

    const page = await service.listClients({ estado, orden: 'nombre', pagina: 1, porPagina: 10 }, {
      role: 'admin',
      userId: 'admin',
    } as never);

    expect(page.total).toBe(expectedTotal);
    expect(page.paginas).toBe(Math.ceil(expectedTotal / 10));
  });

  it.each([
    ['taxId', { taxId: '30714200123' }, 'Ya existe un cliente con ese CUIT'],
    ['email', { email: ['ana@example.invalid'] }, 'Ese correo ya está en uso'],
    ['nombre', undefined, 'Ya existe un cliente con ese nombre'],
  ] as const)('traduce el duplicado de %s a un conflicto', async (_label, meta, message) => {
    const create = jest
      .fn()
      .mockRejectedValue(prismaConflict(meta ? { target: Object.keys(meta) } : undefined));
    const { service, users, db } = setup({ client: { create } });
    users.create.mockImplementation(
      async (
        _data: unknown,
        _admin: unknown,
        _company: unknown,
        action: (tx: unknown) => Promise<unknown>,
      ) => {
        await action(db);
        return { invitationStatus: 'sent' };
      },
    );

    await expect(service.createClient(clientInput as never, 'admin', 'c1')).rejects.toThrow(
      message,
    );
  });

  it('guarda el cargo y el CUIT del cliente al darlo de alta', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'client-9', name: 'Ferretería Sur' });
    const { service, users, db } = setup({ client: { create } });
    db.client.findUniqueOrThrow.mockResolvedValueOnce({ id: 'client-9', name: 'Ferretería Sur' });
    users.create.mockImplementation(
      async (
        _data: unknown,
        _admin: unknown,
        _company: unknown,
        action: (tx: unknown) => Promise<unknown>,
      ) => {
        await action(db);
        return { invitationStatus: 'sent' };
      },
    );

    const client = await service.createClient(
      { ...clientInput, position: 'Gerente' },
      'admin',
      'c1',
    );

    expect(users.create).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'client', email: 'ana@example.invalid' }),
      'admin',
      'c1',
      expect.any(Function),
    );
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        position: 'Gerente',
        taxId: '30714200123',
        companyId: 'c1',
      }) as unknown,
    });
    // El cliente que se devuelve es el que se creó, leído por su id.
    expect(db.client.findUniqueOrThrow).toHaveBeenCalledWith({ where: { id: 'client-9' } });
    expect(client).toMatchObject({ id: 'client-9', invitationStatus: 'sent' });
  });

  it('rechaza un correo que Firebase ya usa para otra cuenta', async () => {
    const { service, db, firebase } = setup();
    db.user.findFirst.mockResolvedValueOnce({
      id: 'u9',
      email: 'vieja@example.invalid',
      firebaseUid: 'f9',
    });
    firebase.setEmail.mockRejectedValueOnce(
      Object.assign(new Error('exists'), { code: 'auth/email-already-exists' }),
    );

    await expect(service.updateClient('client', clientInput as never, 'admin')).rejects.toThrow(
      'Ese correo ya está en uso',
    );
  });

  it('propaga otra falla de Firebase al cambiar el correo sin tocar la base', async () => {
    const { service, db, firebase } = setup();
    db.user.findFirst.mockResolvedValueOnce({
      id: 'u9',
      email: 'vieja@example.invalid',
      firebaseUid: 'f9',
    });
    firebase.setEmail.mockRejectedValueOnce(new Error('firebase caído'));

    await expect(service.updateClient('client', clientInput as never, 'admin')).rejects.toThrow(
      'firebase caído',
    );
    expect(db.client.update).not.toHaveBeenCalled();
  });

  it('devuelve el correo anterior a Firebase si la base falla al editar', async () => {
    const { service, db, firebase } = setup();
    db.user.findFirst.mockResolvedValueOnce({
      id: 'u9',
      email: 'vieja@example.invalid',
      firebaseUid: 'f9',
    });
    db.client.update.mockRejectedValueOnce(new Error('base caída'));

    await expect(service.updateClient('client', clientInput as never, 'admin')).rejects.toThrow(
      'base caída',
    );
    expect(firebase.setEmail).toHaveBeenLastCalledWith('f9', 'vieja@example.invalid');
  });

  it('registra la falla de la compensación en Firebase y devuelve el error original', async () => {
    const { service, db, firebase } = setup();
    db.user.findFirst.mockResolvedValueOnce({
      id: 'u9',
      email: 'vieja@example.invalid',
      firebaseUid: 'f9',
    });
    db.client.update.mockRejectedValueOnce(new Error('base caída'));
    firebase.setEmail.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('sin red'));
    const logger = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    await expect(service.updateClient('client', clientInput as never, 'admin')).rejects.toThrow(
      'base caída',
    );
    expect(logger).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'client_email_rollback_failed',
        userId: 'u9',
        error: 'sin red',
      }),
    );
  });

  it('reactiva cliente y predios, y restaura el acceso del contacto', async () => {
    const { service, db, users } = setup();
    db.user.findFirst.mockResolvedValueOnce({
      id: 'u9',
      email: 'old@example.invalid',
      firebaseUid: 'f9',
    });

    const client = await service.reactivateClient('client', 'admin');

    expect(client.access).toBe('restored');
    expect(db.site.updateMany).toHaveBeenCalledWith({
      where: { clientId: 'client' },
      data: { status: 'active' },
    });
    expect(users.reactivate).toHaveBeenCalledWith('u9', 'admin');
  });

  it('informa que el acceso no se restauró si el cliente no tiene contacto', async () => {
    const { service } = setup();

    const client = await service.reactivateClient('client', 'admin');

    expect(client.access).toBe('none');
  });

  it('pide reenviar la invitación si la cuenta sigue pendiente tras reactivar', async () => {
    const { service, db, users } = setup();
    db.user.findFirst.mockResolvedValueOnce({
      id: 'u9',
      email: 'old@example.invalid',
      firebaseUid: 'f9',
    });
    users.detail.mockResolvedValueOnce({ status: 'invitation_pending' });
    users.resend.mockResolvedValueOnce({ invitationStatus: 'sent' });

    const client = await service.reactivateClient('client', 'admin');

    expect(client.access).toBe('invited');
    expect(users.resend).toHaveBeenCalledWith('u9', 'admin');
  });

  it('registra el error y marca el acceso como fallido si no puede reactivar al contacto', async () => {
    const { service, db, users } = setup();
    db.user.findFirst.mockResolvedValueOnce({
      id: 'u9',
      email: 'old@example.invalid',
      firebaseUid: 'f9',
    });
    users.reactivate.mockRejectedValueOnce(new Error('acceso caído'));
    const logger = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    const client = await service.reactivateClient('client', 'admin');

    expect(client.access).toBe('failed');
    expect(logger).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'client_access_restore_failed', error: 'acceso caído' }),
    );
  });

  it('reactivar un cliente que ya no está inactivo responde conflicto', async () => {
    const { service, db } = setup();
    db.client.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(service.reactivateClient('client', 'admin')).rejects.toMatchObject({
      status: 409,
    });
  });

  it('registra qué operación de Firebase falló al dar de baja al cliente', async () => {
    const { service, firebase } = setup();
    firebase.revokeRefreshTokens.mockRejectedValueOnce(new Error('revocación fallida'));
    const logger = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    await service.deactivateClient('client', true, 'admin');

    expect(logger).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'client_user_firebase_deactivation_failed',
        operation: 'revoke_sessions',
        userId: 'u1',
      }),
    );
  });

  it('muestra al supervisor solo sus predios y el conteo de los que ve', async () => {
    const findFirst = jest.fn().mockResolvedValue({ id: 'client', sites: [{ id: 's1' }] });
    const { service } = setup({ client: { findFirst } });

    const client = await service.getClient('client', {
      role: 'supervisor',
      userId: 'sup',
    } as never);

    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        include: {
          sites: {
            where: { status: 'active', supervisors: { some: { userId: 'sup' } } },
          },
        },
      }),
    );
    expect(client).toMatchObject({ _count: { sites: 1 } });
  });

  it('devuelve al administrador el cliente con todos sus predios activos', async () => {
    const { service } = setup({
      client: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ id: 'client', sites: [{ id: 's1' }, { id: 's2' }] }),
      },
    });

    const client = await service.getClient('client', { role: 'admin', userId: 'admin' } as never);

    expect(client).not.toHaveProperty('_count');
    expect(client).toMatchObject({ sites: [{ id: 's1' }, { id: 's2' }] });
  });

  it('responde 404 si el cliente no existe', async () => {
    const { service } = setup({ client: { findFirst: jest.fn().mockResolvedValue(null) } });

    await expect(
      service.getClient('client', { role: 'admin', userId: 'admin' } as never),
    ).rejects.toThrow('Recurso no encontrado');
  });

  it('calcula el próximo turno del vigilador con su hora de entrada cuando el turno no tiene asignación propia', async () => {
    const { service, db } = setup();
    db.site.findMany.mockResolvedValueOnce([
      {
        id: 's1',
        name: 'Predio Norte',
        address: 'Calle 1',
        latitude: { toNumber: () => -34.6 },
        longitude: { toNumber: () => -58.4 },
        accessInstructions: null,
        supervisors: [],
        rounds: [],
        shifts: [{ startsAt: new Date('2026-11-14T08:00:00.000Z'), assignments: [] }],
      },
    ]);

    const [site] = await service.listForGuard({ userId: 'guard', role: 'guard' } as never);

    expect(site?.nextShiftAt).toBe('2026-11-14T08:00:00.000Z');
  });

  it('lista los predios de un supervisor marcando si tiene otro supervisor activo', async () => {
    const { service, db } = setup();
    db.site.findMany.mockResolvedValueOnce([
      {
        id: 'a',
        supervisors: [
          { userId: 'sup', user: { id: 'sup', status: 'active' } },
          { userId: 'other', user: { id: 'other', status: 'active' } },
        ],
      },
      {
        id: 'b',
        supervisors: [
          { userId: 'sup', user: { id: 'sup', status: 'active' } },
          { userId: 'other', user: { id: 'other', status: 'deactivated' } },
        ],
      },
    ]);

    const sites = await service.sitesForSupervisor('sup');

    expect(sites.map((site) => [site.id, site.hasOtherActiveSupervisor])).toEqual([
      ['a', true],
      ['b', false],
    ]);
  });

  it('encuentra los predios que quedan sin supervisor activo al dar de baja a uno', async () => {
    const { service } = setup({
      siteSupervisor: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { site: { id: 's1', supervisors: [{ user: { status: 'deactivated' } }] } },
            { site: { id: 's2', supervisors: [{ user: { status: 'active' } }] } },
          ]),
      },
    });

    const sites = await service.findSitesLeftWithoutActiveSupervisor('sup');

    expect(sites.map((site) => site.id)).toEqual(['s1']);
  });

  it('informa el predio no encontrado y expone su estado con supervisores', async () => {
    const findFirst = jest
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: 's1',
        supervisors: [{ user: { status: 'active' } }],
      });
    const { service } = setup({ site: { findFirst } });

    await expect(service.getSite('s1')).rejects.toThrow('Recurso no encontrado');
    await expect(service.getSite('s1')).resolves.toMatchObject({ hasActiveSupervisor: true });
  });

  it('crea el predio, traduce el nombre repetido y propaga otras fallas', async () => {
    const { service, db } = setup();
    db.site.create
      .mockResolvedValueOnce({ id: 's1' })
      .mockRejectedValueOnce(prismaConflict())
      .mockRejectedValueOnce(new Error('disco lleno'));

    await expect(
      service.createSite({ clientId: 'client', name: 'Predio Norte' } as never),
    ).resolves.toEqual({ id: 's1' });
    await expect(
      service.createSite({ clientId: 'client', name: 'Predio Norte' } as never),
    ).rejects.toThrow('Ya existe un predio con ese nombre en el cliente');
    await expect(
      service.createSite({ clientId: 'client', name: 'Predio Norte' } as never),
    ).rejects.toThrow('disco lleno');
  });

  it('valida el cliente nuevo al mover un predio y traduce el nombre repetido', async () => {
    const { service, db, resources } = setup();
    db.site.update.mockRejectedValueOnce(prismaConflict()).mockResolvedValueOnce({ id: 'site' });

    await expect(
      service.updateSite('site', { clientId: 'client-2', name: 'Predio Sur' }),
    ).rejects.toThrow('Ya existe un predio con ese nombre en el cliente');
    await expect(service.updateSite('site', { name: 'Predio Sur' })).resolves.toEqual({
      id: 'site',
    });
    expect(resources.findOwnedOrThrow).toHaveBeenCalledWith('Client', 'client-2');
  });

  it('responde 404 al predio que no está activo y no deja reemplazar supervisores', async () => {
    const { service } = setup({ site: { findFirst: jest.fn().mockResolvedValueOnce(null) } });

    await expect(service.replaceSupervisors('site', ['u1'])).rejects.toThrow(
      'Recurso no encontrado',
    );
  });

  it('no reemplaza supervisores si alguno no existe o no está habilitado', async () => {
    const { service, db } = setup({
      site: { findFirst: jest.fn().mockResolvedValue({ id: 'site', companyId: 'c1' }) },
    });
    db.user.findMany.mockResolvedValueOnce([]);

    await expect(service.replaceSupervisors('site', ['u1', 'u1'])).rejects.toThrow(
      'Supervisor no encontrado',
    );
  });

  it('reemplaza los supervisores del predio sin duplicados', async () => {
    const createMany = jest.fn().mockResolvedValue({ count: 2 });
    const findMany = jest.fn().mockResolvedValue([{ userId: 'u1' }, { userId: 'u2' }]);
    const { service, db } = setup({
      site: { findFirst: jest.fn().mockResolvedValue({ id: 'site', companyId: 'c1' }) },
      siteSupervisor: { createMany, findMany },
    });
    db.user.findMany.mockResolvedValueOnce([{ id: 'u1' }, { id: 'u2' }]);

    const result = await service.replaceSupervisors('site', ['u1', 'u2', 'u1']);

    expect(createMany).toHaveBeenCalledWith({
      data: [
        { companyId: 'c1', siteId: 'site', userId: 'u1' },
        { companyId: 'c1', siteId: 'site', userId: 'u2' },
      ],
    });
    expect(result).toEqual([{ userId: 'u1' }, { userId: 'u2' }]);
  });

  it('devuelve al reemplazar solo los campos de supervisor, sin datos privados del usuario', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const { service, db } = setup({
      site: { findFirst: jest.fn().mockResolvedValue({ id: 'site', companyId: 'c1' }) },
      siteSupervisor: { createMany: jest.fn(), findMany },
    });
    db.user.findMany.mockResolvedValueOnce([{ id: 'u1' }]);

    await service.replaceSupervisors('site', ['u1']);

    expect(findMany).toHaveBeenCalledWith({
      where: { siteId: 'site' },
      include: { user: { select: { id: true, firstName: true, lastName: true, status: true } } },
    });
  });

  it('consulta los supervisores activos del predio', async () => {
    const findMany = jest.fn().mockResolvedValue([{ userId: 'u1' }]);
    const { service } = setup({ siteSupervisor: { findMany } });

    await expect(service.activeSupervisors('site')).resolves.toEqual([{ userId: 'u1' }]);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { siteId: 'site', user: { status: 'active' } } }),
    );
  });

  it('exige predio activo y, para el supervisor, que esté asignado al predio', async () => {
    const findFirst = jest.fn().mockResolvedValueOnce(null);
    const supervisorFindFirst = jest.fn().mockResolvedValue(null);
    const { service } = setup({
      site: { findFirst },
      siteSupervisor: { findFirst: supervisorFindFirst },
    });

    await expect(
      service.assertSiteIsActive('site', { role: 'admin', userId: 'admin' } as never),
    ).rejects.toThrow('Recurso no encontrado');

    const siteFound = { id: 'site', companyId: 'c1' };
    findFirst.mockResolvedValue(siteFound);
    await expect(
      service.assertSiteIsActive('site', { role: 'supervisor', userId: 'sup' } as never),
    ).rejects.toThrow('Recurso no encontrado');

    supervisorFindFirst.mockResolvedValue({ siteId: 'site', userId: 'sup' });
    await expect(
      service.assertSiteIsActive('site', { role: 'supervisor', userId: 'sup' } as never),
    ).resolves.toEqual(siteFound);
  });

  it('lista los supervisores asignados al predio', async () => {
    const findMany = jest.fn().mockResolvedValue([{ userId: 'u1' }]);
    const { service, resources } = setup({ siteSupervisor: { findMany } });

    await expect(service.getSupervisors('site')).resolves.toEqual([{ userId: 'u1' }]);
    expect(resources.findOwnedOrThrow).toHaveBeenCalledWith('Site', 'site');
  });
});
