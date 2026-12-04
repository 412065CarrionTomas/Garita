import { ConflictException, Logger } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { UsersService } from './users.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { TenantResourceService } from '../auth/tenant-resource.service';
import type { FirebaseIdentityProvider } from '../auth/auth.types';
import type { ResendInvitationMailer } from './email.service';
import type { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env';
import type { WeeklyScheduleDerivationPort } from './weekly-schedule-derivation.port';
import type { ShiftExecutionService } from '../shift-execution/shift-execution.service';

describe('UsersService invitation lifecycle', () => {
  const user = {
    id: 'user',
    firebaseUid: 'uid',
    companyId: 'company',
    role: 'guard',
    status: 'deactivated',
    clientId: null,
  };
  const db = {
    shift: {
      findMany: jest.fn().mockResolvedValue([{ id: 'future' }]),
      count: jest.fn().mockResolvedValue(1),
    },
    user: {
      findUniqueOrThrow: jest.fn(),
      update: jest.fn(),
      count: jest.fn(),
      findMany: jest.fn(),
    },
    invitation: { count: jest.fn(), updateMany: jest.fn(), create: jest.fn() },
    client: { updateMany: jest.fn() },
  };
  const transaction = jest.fn((run: (tx: typeof db) => Promise<unknown>) => run(db));
  const firebase = { setDisabled: jest.fn(() => Promise.resolve()) };
  const account = { assertGuardSlot: jest.fn().mockResolvedValue(undefined) };
  const service = new UsersService(
    { tenantPrisma: { ...db, $transaction: transaction } } as unknown as PrismaService,
    { findOwnedOrThrow: jest.fn() } as unknown as TenantResourceService,
    firebase as unknown as FirebaseIdentityProvider,
    {} as ResendInvitationMailer,
    {} as ConfigService<Env, true>,
    { now: () => new Date('2026-11-13T12:00:00Z') },
    {} as WeeklyScheduleDerivationPort,
    {} as ShiftExecutionService,
    account as never,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    db.user.findUniqueOrThrow.mockResolvedValue(user);
    // Por defecto: tiene una invitación y ninguna usada.
    db.invitation.count.mockImplementation(({ where }: { where: { usedAt?: unknown } }) =>
      Promise.resolve(where.usedAt ? 0 : 1),
    );
    transaction.mockImplementation((run) => run(db));
    db.user.update.mockResolvedValue(user);
  });

  it('busca cada palabra en nombre, correo o legajo y filtra envíos fallidos', async () => {
    // Conteos: activos, pendientes (incluye fallidos), fallidos, desactivados.
    for (const n of [12, 17, 16, 1]) db.user.count.mockResolvedValueOnce(n);
    db.user.findMany.mockResolvedValue([]);
    const page = await service.list({
      buscar: ' bruno  paz ',
      estado: 'invitation_failed',
      orden: 'nombre',
      pagina: 2,
      porPagina: 10,
    });
    const args = (db.user.findMany.mock.calls as unknown[][])[0]?.[0] as {
      where: { AND: { OR: object[] }[]; status: string; invitations: object };
      skip: number;
      take: number;
      orderBy: object[];
    };
    expect(args.where.AND).toHaveLength(2);
    expect(args.where.AND[0]?.OR).toContainEqual({
      employeeNumber: { contains: 'bruno', mode: 'insensitive' },
    });
    expect(args.where.status).toBe('invitation_pending');
    expect(args.where.invitations).toEqual({
      some: { sendStatus: 'failed', usedAt: null, replacedAt: null },
    });
    expect(args).toMatchObject({ skip: 10, take: 10 });
    expect(args.orderBy[0]).toEqual({ firstName: 'asc' });
    expect(page).toMatchObject({
      total: 16,
      paginas: 2,
      resumen: { active: 12, invitation_pending: 17, invitation_failed: 16, deactivated: 1 },
    });
  });

  it('ordena por la columna en el sentido pedido y desempata por nombre A–Z', async () => {
    db.user.count.mockResolvedValue(0);
    db.user.findMany.mockResolvedValue([]);
    await service.list({ orden: 'estado', sentido: 'desc', pagina: 1, porPagina: 20 });
    await service.list({ orden: 'telefono', sentido: 'desc', pagina: 1, porPagina: 20 });
    const orderBy = (call: number) =>
      ((db.user.findMany.mock.calls as unknown[][])[call]?.[0] as { orderBy: object[] }).orderBy;
    expect(orderBy(0)).toEqual([
      { status: 'desc' },
      { firstName: 'asc' },
      { lastName: 'asc' },
      { id: 'asc' },
    ]);
    // Sin teléfono, al final también en descendente.
    expect(orderBy(1)[0]).toEqual({ phone: { sort: 'desc', nulls: 'last' } });
  });

  it('counts only future scheduled shifts assigned to the owned guard', async () => {
    await expect(service.countFutureShifts('user')).resolves.toBe(1);
    expect(db.shift.count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: 'scheduled',
          startsAt: { gt: new Date('2026-11-13T12:00:00Z') },
          assignments: { some: { guardId: 'user', isCurrent: true, active: true } },
        },
      }),
    );
  });

  it('reactivates an account with no used invitation as pending and keeps Firebase disabled', async () => {
    await service.reactivate('user', 'admin');
    expect(db.user.update).toHaveBeenCalledWith({
      where: { id: 'user' },
      data: { status: 'invitation_pending' },
    });
    expect(firebase.setDisabled).toHaveBeenCalledWith('uid', true);
  });

  it('verifica el cupo para todo vigilador sin depender del estado leído antes de la transacción', async () => {
    db.user.findUniqueOrThrow.mockResolvedValue({ ...user, status: 'active' });
    await service.reactivate('user', 'admin');
    expect(account.assertGuardSlot).toHaveBeenCalledWith('company', db);
  });

  it('restores active access only after a prior first login', async () => {
    db.invitation.count.mockResolvedValue(1);
    await service.reactivate('user', 'admin');
    expect(db.user.update).toHaveBeenCalledWith({
      where: { id: 'user' },
      data: { status: 'active' },
    });
    expect(firebase.setDisabled).toHaveBeenCalledWith('uid', false);
  });

  it('keeps an account without invitations (initial seed) active', async () => {
    db.invitation.count.mockResolvedValue(0);
    await service.reactivate('user', 'admin');
    expect(db.user.update).toHaveBeenCalledWith({
      where: { id: 'user' },
      data: { status: 'active' },
    });
    expect(firebase.setDisabled).toHaveBeenCalledWith('uid', false);
  });

  it('disables Firebase again if reactivation fails in PostgreSQL', async () => {
    db.invitation.count.mockResolvedValue(1);
    const error = new Error('transaction failed');
    transaction.mockRejectedValueOnce(error);
    await expect(service.reactivate('user', 'admin')).rejects.toBe(error);
    expect(firebase.setDisabled.mock.calls).toEqual([
      ['uid', false],
      ['uid', true],
    ]);
  });

  it.each(['active', 'deactivated'])(
    'rejects resend for %s without creating or replacing invitations',
    async (status) => {
      db.user.findUniqueOrThrow.mockResolvedValue({ ...user, status });
      await expect(service.resend('user', 'admin')).rejects.toBeInstanceOf(ConflictException);
      expect(db.invitation.updateMany).not.toHaveBeenCalled();
      expect(db.invitation.create).not.toHaveBeenCalled();
    },
  );
});

describe('UsersService ramas de alta, baja, reactivación y canje', () => {
  const now = new Date('2026-12-02T12:00:00Z');
  const guard = {
    id: 'user',
    firebaseUid: 'uid',
    companyId: 'company',
    role: 'guard',
    status: 'active',
    clientId: null,
    email: 'ana@example.com',
    firstName: 'Ana',
    lastName: 'Ruiz',
  };
  // Sin teléfono a propósito: el servicio solo lo guarda si viene en el input.
  const baseInput = {
    role: 'guard' as const,
    email: 'nuevo@example.com',
    firstName: 'Lucas',
    lastName: 'Fernández',
  } as unknown as Parameters<UsersService['create']>[0];

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function dbFactory() {
    return {
      user: {
        findUniqueOrThrow: jest.fn().mockResolvedValue(guard),
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
        update: jest.fn().mockResolvedValue(guard),
        create: jest.fn().mockResolvedValue({ id: 'new', invitations: [{ id: 'inv-1' }] }),
      },
      invitation: {
        count: jest.fn().mockResolvedValue(0),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        create: jest.fn().mockResolvedValue({ id: 'inv-2' }),
        update: jest.fn().mockResolvedValue({}),
      },
      client: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ status: 'active' }),
      },
      shift: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      shiftAssignment: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn(),
        create: jest.fn(),
      },
      notificationDevice: { deleteMany: jest.fn() },
    };
  }

  function build(db = dbFactory()) {
    const tx = { ...db };
    const systemDb = {
      user: { findFirst: jest.fn().mockResolvedValue(null), update: jest.fn() },
      invitation: { findUnique: jest.fn() },
    };
    const firebase = {
      setDisabled: jest.fn().mockResolvedValue(undefined),
      revokeRefreshTokens: jest.fn().mockResolvedValue(undefined),
      createDisabledUser: jest.fn().mockResolvedValue({ uid: 'new-uid' }),
      deleteUser: jest.fn().mockResolvedValue(undefined),
      generatePasswordResetLink: jest.fn().mockResolvedValue('https://reset.example'),
    };
    const mailer = { sendInvitation: jest.fn().mockResolvedValue({ id: 'msg-1' }) };
    const shiftExecution = { findInProgressForGuard: jest.fn().mockResolvedValue(null) };
    const account = { assertGuardSlot: jest.fn().mockResolvedValue(undefined) };
    const weekly = { deriveForGuard: jest.fn().mockResolvedValue(undefined) };
    const service = new UsersService(
      {
        tenantPrisma: { ...tx, $transaction: (run: (t: typeof tx) => Promise<unknown>) => run(tx) },
        systemPrisma: systemDb,
      } as unknown as PrismaService,
      {
        findOwnedOrThrow: jest.fn().mockResolvedValue(undefined),
      } as unknown as TenantResourceService,
      firebase as unknown as FirebaseIdentityProvider,
      mailer as unknown as ResendInvitationMailer,
      { get: () => 'https://app.example' } as unknown as ConfigService<Env, true>,
      { now: () => now },
      weekly,
      shiftExecution as unknown as ShiftExecutionService,
      account as never,
    );
    const detail = jest.spyOn(service, 'detail').mockResolvedValue({} as never);
    return { service, db, systemDb, firebase, mailer, shiftExecution, weekly, detail };
  }

  it('ordena el listado por legajo y por rol', async () => {
    const { service, db } = build();

    await service.list({ orden: 'legajo', sentido: 'asc', pagina: 1, porPagina: 10 });
    await service.list({ orden: 'rol', sentido: 'desc', pagina: 1, porPagina: 10 });

    const orderBy = (call: number) =>
      ((db.user.findMany.mock.calls as unknown[][])[call]?.[0] as { orderBy: object[] }).orderBy;
    expect(orderBy(0)[0]).toEqual({ employeeNumber: { sort: 'asc', nulls: 'last' } });
    expect(orderBy(1)[0]).toEqual({ role: 'desc' });
  });

  it('crea un vigilador aunque el alta llegue con el cliente vacío', async () => {
    const { service, firebase, detail } = build();

    await service.create({ ...baseInput, clientId: undefined } as never, 'admin', 'company');

    expect(firebase.createDisabledUser).toHaveBeenCalledWith('nuevo@example.com');
    expect(detail).toHaveBeenCalledWith('new');
  });

  it('un correo ya usado en otra empresa no se da de alta', async () => {
    const { service, systemDb, firebase } = build();
    systemDb.user.findFirst.mockResolvedValueOnce({ id: 'otro' });

    await expect(service.create(baseInput, 'admin', 'company')).rejects.toThrow(
      'Ese correo ya está en uso',
    );
    expect(firebase.createDisabledUser).not.toHaveBeenCalled();
  });

  it('si Firebase ya tiene el correo, responde conflicto', async () => {
    const { service, firebase } = build();
    firebase.createDisabledUser.mockRejectedValueOnce({ code: 'auth/email-already-exists' });

    await expect(service.create(baseInput, 'admin', 'company')).rejects.toThrow(
      'Ese correo ya está en uso',
    );
  });

  it('otro error de Firebase se propaga', async () => {
    const { service, firebase } = build();
    firebase.createDisabledUser.mockRejectedValueOnce(new Error('firebase caído'));

    await expect(service.create(baseInput, 'admin', 'company')).rejects.toThrow('firebase caído');
  });

  it('un cliente dado de baja no admite nuevos usuarios y se borra la cuenta de Firebase', async () => {
    const db = dbFactory();
    db.client.updateMany.mockResolvedValueOnce({ count: 0 });
    const { service, firebase } = build(db);

    await expect(
      service.create({ ...baseInput, role: 'client', clientId: 'c1' } as never, 'admin', 'company'),
    ).rejects.toThrow('El cliente está dado de baja');
    expect(firebase.deleteUser).toHaveBeenCalledWith('new-uid');
  });

  it('un correo repetido al guardar responde conflicto aunque la limpieza de Firebase falle con un error', async () => {
    const db = dbFactory();
    db.user.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('duplicado', {
        code: 'P2002',
        clientVersion: '7.0.0',
      }),
    );
    const { service, firebase } = build(db);
    firebase.deleteUser.mockRejectedValueOnce(new Error('borrado fallido'));
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    await expect(service.create(baseInput, 'admin', 'company')).rejects.toThrow(
      'Ese correo ya está en uso',
    );
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'personnel_firebase_cleanup_failed',
        error: 'borrado fallido',
      }),
    );
  });

  it('la limpieza de Firebase que falla sin un Error se registra como desconocida', async () => {
    const db = dbFactory();
    db.user.create.mockRejectedValueOnce(new Error('disco lleno'));
    const { service, firebase } = build(db);
    firebase.deleteUser.mockRejectedValueOnce('raro');
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    await expect(service.create(baseInput, 'admin', 'company')).rejects.toThrow('disco lleno');
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ error: 'unknown' }));
  });

  it('si la invitación no quedó creada, el alta falla explícitamente', async () => {
    const db = dbFactory();
    db.user.create.mockResolvedValueOnce({ id: 'new', invitations: [] });
    const { service } = build(db);

    await expect(service.create(baseInput, 'admin', 'company')).rejects.toThrow(
      'No se pudo crear la invitación del usuario',
    );
  });

  it('el envío de la invitación que falla con algo que no es Error queda registrado como desconocido', async () => {
    const { service, mailer } = build();
    mailer.sendInvitation.mockRejectedValueOnce('smtp caído');
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    await service.create(baseInput, 'admin', 'company');

    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'invitation_email', error: 'unknown' }),
    );
  });

  it('dar de baja sin elegir destino usa el valor por defecto y no mueve turnos', async () => {
    const { service, db } = build();

    await expect(service.deactivate('user', 'admin')).resolves.toEqual({
      ok: true,
      derivedCount: 0,
      unassignedCount: 0,
      notDerived: [],
    });
    expect(db.shiftAssignment.create).not.toHaveBeenCalled();
  });

  it('dar de baja con derivación y sin vigilador a la vez se rechaza', async () => {
    const { service } = build();

    await expect(
      service.deactivate('user', 'admin', { deriveToUserId: 'otro', leaveUnassigned: true }),
    ).rejects.toThrow('Elegí derivar o dejar sin vigilador, no ambas opciones');
  });

  it('dar de baja con turnos futuros exige decidir qué pasa con ellos', async () => {
    const { service, db } = build();
    db.shift.findMany.mockResolvedValueOnce([
      { id: 's1', assignments: [{ startsAt: new Date(), endsAt: new Date() }] },
    ]);

    await expect(service.deactivate('user', 'admin')).rejects.toMatchObject({
      response: { code: 'SHIFT_DECISION_REQUIRED' },
    });
  });

  it('derivar los turnos solo es posible desde un vigilador', async () => {
    const { service, db } = build();
    db.user.findUniqueOrThrow.mockResolvedValueOnce({ ...guard, role: 'client' });

    await expect(service.deactivate('user', 'admin', { deriveToUserId: 'otro' })).rejects.toThrow(
      'Vigilador no encontrado',
    );
  });

  it('derivar a un vigilador inexistente o dado de baja responde no encontrado', async () => {
    const { service } = build();

    await expect(
      service.deactivate('user', 'admin', { deriveToUserId: 'ninguno' }),
    ).rejects.toThrow('Vigilador destino no encontrado');
  });

  it('dejar sin vigilador exige confirmar la cantidad exacta de turnos', async () => {
    const { service, db } = build();
    db.shift.findMany.mockResolvedValueOnce([
      { id: 's1', assignments: [{ startsAt: new Date(), endsAt: new Date() }] },
    ]);

    await expect(
      service.deactivate('user', 'admin', { leaveUnassigned: true, confirmUnassignedCount: 2 }),
    ).rejects.toMatchObject({
      response: { code: 'UNASSIGNED_COUNT_MISMATCH', unassignedCount: 1 },
    });
  });

  it('un turno futuro sin asignación vigente se salta al dejarlo sin vigilador', async () => {
    const { service, db } = build();
    db.shift.findMany.mockResolvedValueOnce([{ id: 's1', assignments: [] }]);

    await expect(
      service.deactivate('user', 'admin', { leaveUnassigned: true, confirmUnassignedCount: 1 }),
    ).resolves.toMatchObject({ unassignedCount: 0 });
    expect(db.shiftAssignment.create).not.toHaveBeenCalled();
  });

  it('un usuario que no es vigilador ni supervisor ni cliente no se reactiva', async () => {
    const { service, db } = build();
    db.user.findUniqueOrThrow.mockResolvedValueOnce({ ...guard, role: 'admin' });

    await expect(service.reactivate('user', 'admin')).rejects.toThrow('Recurso no encontrado');
  });

  it('reactivar un cliente dado de baja responde conflicto y deja la cuenta desactivada en Firebase', async () => {
    const db = dbFactory();
    db.user.findUniqueOrThrow.mockResolvedValue({
      ...guard,
      role: 'client',
      clientId: 'c1',
      status: 'deactivated',
    });
    db.client.updateMany.mockResolvedValueOnce({ count: 0 });
    const { service, firebase } = build(db);

    await expect(service.reactivate('user', 'admin')).rejects.toThrow(
      'El cliente está dado de baja',
    );
    expect(firebase.setDisabled).toHaveBeenLastCalledWith('uid', true);
  });

  it('reactivar sin datos de limpieza que se puedan leer lo registra como desconocido', async () => {
    const db = dbFactory();
    db.user.findUniqueOrThrow.mockResolvedValue({
      ...guard,
      role: 'client',
      clientId: 'c1',
      status: 'deactivated',
    });
    db.client.updateMany.mockResolvedValueOnce({ count: 0 });
    const { service, firebase } = build(db);
    firebase.setDisabled.mockResolvedValueOnce(undefined).mockRejectedValueOnce('sin detalle');
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    await expect(service.reactivate('user', 'admin')).rejects.toThrow(
      'El cliente está dado de baja',
    );
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ error: 'unknown' }));
  });

  it('canjear una invitación de un usuario dado de baja la rechaza', async () => {
    const { service, systemDb } = build();
    systemDb.invitation.findUnique.mockResolvedValueOnce({
      id: 'inv',
      replacedAt: null,
      usedAt: null,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      user: {
        id: 'user',
        firebaseUid: 'uid',
        email: 'ana@example.com',
        role: 'guard',
        status: 'deactivated',
      },
    });

    await expect(service.redeem('token-desactivado', '10.0.0.99')).rejects.toThrow(
      'Invitación inválida',
    );
  });
});
