import { BadRequestException, ConflictException, ForbiddenException, Logger } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { NoopShiftExecutionEffects } from './shift-execution-effects.port';
import { NoopSyncDeadline, ShiftExecutionService } from './shift-execution.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { Queue } from 'bullmq';
import type { SyncDeadlinePort } from './shift-execution.service';
import { SHIFT_EXECUTION_ERROR_CODES, type DeviceClock } from '@garita/shared';

const now = new Date('2026-10-13T08:00:00.000Z');

describe('ShiftExecutionService audit restrictions', () => {
  const user = {
    userId: 'guard',
    companyId: 'company',
    role: 'admin' as const,
    status: 'active' as const,
  };
  function setup() {
    const shift = {
      id: 'shift',
      companyId: 'company',
      siteId: 'site',
      status: 'scheduled',
      endsAt: now,
      closedWithoutDataAt: null,
      site: { status: 'active', client: { status: 'active' } },
    };
    const db = {
      shift: {
        findFirst: jest.fn().mockResolvedValue(shift),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      shiftEvent: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue(null),
      },
      shiftSyncState: { findUnique: jest.fn().mockResolvedValue({ syncedUntil: null }) },
      notice: {
        findFirst: jest.fn().mockResolvedValue({ id: 'notice' }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      roundWindowState: { updateMany: jest.fn() },
      siteSupervisor: { findFirst: jest.fn() },
      shiftAssignment: { findFirst: jest.fn() },
    };
    const service = new ShiftExecutionService(
      {
        tenantPrisma: { ...db, $transaction: (fn: (tx: typeof db) => Promise<unknown>) => fn(db) },
      } as unknown as PrismaService,
      { now: () => now },
      {} as Queue,
      {} as SyncDeadlinePort,
      new NoopShiftExecutionEffects(),
    );
    return { service, db, shift };
  }
  it.each(['site', 'client'] as const)(
    'rejects starting a shift with inactive %s',
    async (resource) => {
      const { service, shift } = setup();
      if (resource === 'site') shift.site.status = 'inactive';
      else shift.site.client.status = 'inactive';
      await expect(
        service.start('shift', { eventId: 'event' } as Parameters<typeof service.start>[1], user),
      ).rejects.toBeInstanceOf(ConflictException);
    },
  );
  it.each(['synced', 'closed'] as const)(
    'rejects close-without-data if already %s',
    async (state) => {
      const { service, db } = setup();
      if (state === 'synced') db.shiftSyncState.findUnique.mockResolvedValue({ syncedUntil: now });
      else db.shiftEvent.findFirst.mockResolvedValue({ id: 'close' });
      await expect(service.closeWithoutData('shift', 'Motivo válido', user)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(db.shift.update).not.toHaveBeenCalled();
      expect(db.notice.updateMany).not.toHaveBeenCalled();
    },
  );
  it('does not close from the panel a shift that is not in progress or of another supervisor', async () => {
    const { service, db } = setup();
    await expect(service.closeFromPanel('shift', 'Motivo válido', user)).rejects.toBeInstanceOf(
      ConflictException,
    );
    db.siteSupervisor.findFirst.mockResolvedValue(null);
    await expect(
      service.closeFromPanel('shift', 'Motivo válido', { ...user, role: 'supervisor' }),
    ).rejects.toThrow('Turno no encontrado');
    expect(db.shift.updateMany).not.toHaveBeenCalled();
  });
  it('gives the started shift back to its guard, and only to them and until its end', async () => {
    const { service, db, shift } = setup();
    shift.status = 'in_progress';
    const recovered = { status: 'in_progress' };
    const startResponse = jest
      .spyOn(service as unknown as { startResponse: () => Promise<unknown> }, 'startResponse')
      .mockResolvedValue(recovered);
    const start = () =>
      service.start('shift', { eventId: 'new' } as Parameters<typeof service.start>[1], user);
    db.shiftAssignment.findFirst.mockResolvedValue({ id: 'a', guardId: 'guard', endsAt: now });
    await expect(start()).resolves.toBe(recovered);
    db.shiftAssignment.findFirst.mockResolvedValue({
      id: 'a',
      guardId: 'guard',
      endsAt: new Date(now.getTime() - 1),
    });
    await expect(start()).rejects.toBeInstanceOf(ConflictException);
    db.shiftAssignment.findFirst.mockResolvedValue({ id: 'a', guardId: 'other', endsAt: now });
    await expect(start()).rejects.toBeInstanceOf(ConflictException);
    expect(startResponse).toHaveBeenCalledTimes(1);
    expect(db.shift.updateMany).not.toHaveBeenCalled();
  });
  it('resolves the notice explicitly when closing without data', async () => {
    const { service, db } = setup();
    await service.closeWithoutData('shift', 'Motivo válido', user);
    expect(db.notice.updateMany).toHaveBeenCalledWith({
      where: { id: 'notice', status: 'open' },
      data: { status: 'resolved', resolution: 'closed_without_data', resolvedAt: now },
    });
    expect(db.roundWindowState.updateMany).toHaveBeenCalled();
  });
});

describe('ShiftExecutionService assignment closure result', () => {
  it.each([
    'close',
    'closeForSites',
    'closeForGuard',
    'closeFromPanel',
    'realCloseAfterAuto',
  ] as const)('%s preserves the assignment result for window ownership', async (operation) => {
    for (const early of [true, false]) {
      const assignment = {
        id: 'assignment-1',
        guardId: 'guard-1',
        startsAt: new Date('2026-10-13T07:00:00Z'),
      };
      const shift = {
        id: 'shift-1',
        companyId: 'company-1',
        siteId: 'site-1',
        status: operation === 'realCloseAfterAuto' ? 'auto_closed' : 'in_progress',
        startedAt: assignment.startsAt,
        endsAt: early ? new Date('2026-10-13T09:00:00Z') : now,
        assignments: [assignment],
      };
      const tx = {
        shift: {
          findFirst: jest.fn().mockResolvedValue(shift),
          findMany: jest.fn().mockResolvedValue([shift]),
          update: jest.fn(),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        shiftAssignment: {
          findFirst: jest.fn().mockResolvedValue(assignment),
          update: jest.fn(),
        },
        shiftEvent: { findUnique: jest.fn().mockResolvedValue(null), create: jest.fn() },
      };
      const service = new ShiftExecutionService(
        {
          tenantPrisma: {
            ...tx,
            $transaction: (callback: (value: typeof tx) => Promise<unknown>) => callback(tx),
          },
        } as unknown as PrismaService,
        { now: () => now },
        {} as Queue,
        {
          deadlineForSite: () => Promise.resolve(null),
          deadlineForShift: () => Promise.resolve(null),
        },
        new NoopShiftExecutionEffects(),
      );
      if (operation === 'closeForSites') await service.closeForSites(tx, ['site-1'], 'admin-1');
      else if (operation === 'closeForGuard')
        await service.closeForGuard('guard-1', 'admin-1', 'Me descompuse');
      else if (operation === 'closeFromPanel')
        await service.closeFromPanel('shift-1', 'Perdió el celular', {
          userId: 'admin-1',
          companyId: 'company-1',
          role: 'admin',
          status: 'active',
        });
      else
        await service.close(
          'shift-1',
          {
            eventId: '00000000-0000-4000-8000-000000000001',
            occurredAtDevice: now.toISOString(),
            reason: 'Me descompuse',
            location: {
              status: 'disabled',
              latitude: null,
              longitude: null,
              accuracyMeters: null,
              simulation: 'unavailable',
              takenAt: null,
            },
          },
          { userId: 'guard-1', companyId: 'company-1', role: 'guard', status: 'active' },
        );
      expect(tx.shiftAssignment.update).toHaveBeenCalledWith({
        where: { id: 'assignment-1' },
        data: { result: early ? 'closed_early' : 'started' },
      });
    }
  });
});

describe('ShiftExecutionService close race', () => {
  it('avisa el cierre anticipado que guardó aunque el reloj cruce la hora de fin', async () => {
    const shift = { id: 's', companyId: 'c', siteId: 'p', status: 'in_progress', endsAt: now };
    const assignment = { id: 'a', guardId: 'g' };
    const tx = {
      shift: {
        findFirst: jest.fn().mockResolvedValue(shift),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      shiftAssignment: { findFirst: jest.fn().mockResolvedValue(assignment), update: jest.fn() },
      shiftEvent: { create: jest.fn() },
    };
    const effects = new NoopShiftExecutionEffects();
    const notify = jest.spyOn(effects, 'notifyEarlyClose');
    const service = new ShiftExecutionService(
      {
        tenantPrisma: {
          ...tx,
          $transaction: (callback: (value: typeof tx) => Promise<unknown>) => callback(tx),
        },
      } as unknown as PrismaService,
      { now: jest.fn(() => now).mockReturnValueOnce(new Date(now.getTime() - 1)) },
      {} as Queue,
      {
        deadlineForSite: () => Promise.resolve(null),
        deadlineForShift: () => Promise.resolve(null),
      },
      effects,
    );
    await service.closeFromPanel('s', 'Perdió el celular', {
      userId: 'admin',
      companyId: 'c',
      role: 'admin',
      status: 'active',
    });
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('does not overwrite an admin or automatic close that won the race', async () => {
    const assignment = { id: 'assignment-1', guardId: 'guard-1', startsAt: now };
    const shift = {
      id: 'shift-1',
      companyId: 'company-1',
      siteId: 'site-1',
      status: 'in_progress',
      startedAt: now,
      endsAt: now,
    };
    const tx = {
      shift: {
        findFirst: jest.fn().mockResolvedValue(shift),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      shiftAssignment: {
        findFirst: jest.fn().mockResolvedValue(assignment),
        update: jest.fn(),
      },
      shiftEvent: { findUnique: jest.fn().mockResolvedValue(null), create: jest.fn() },
    };
    const service = new ShiftExecutionService(
      {
        tenantPrisma: {
          ...tx,
          $transaction: (callback: (value: typeof tx) => Promise<unknown>) => callback(tx),
        },
      } as unknown as PrismaService,
      { now: () => now },
      {} as Queue,
      {
        deadlineForSite: () => Promise.resolve(null),
        deadlineForShift: () => Promise.resolve(null),
      },
      new NoopShiftExecutionEffects(),
    );
    await expect(
      service.close(
        'shift-1',
        {
          eventId: '00000000-0000-4000-8000-000000000002',
          occurredAtDevice: now.toISOString(),
          location: {
            status: 'disabled',
            latitude: null,
            longitude: null,
            accuracyMeters: null,
            simulation: 'unavailable',
            takenAt: null,
          },
        },
        { userId: 'guard-1', companyId: 'company-1', role: 'guard', status: 'active' },
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.shift.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'shift-1', status: 'in_progress' } }),
    );
    expect(tx.shiftAssignment.update).not.toHaveBeenCalled();
    expect(tx.shiftEvent.create).not.toHaveBeenCalled();
  });
});

describe('ShiftExecutionService.autoClose', () => {
  function setup(deadline: Date | null) {
    const tx = {
      shift: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      shiftEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    const systemPrisma = {
      shift: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'shift-1',
          companyId: 'company-1',
          siteId: 'site-1',
          endsAt: new Date('2026-10-13T06:00:00.000Z'),
          status: 'in_progress',
          syncDeadlineAt: deadline,
          assignments: [{ id: 'assignment-1', guardId: 'guard-1' }],
        }),
      },
      $transaction: jest.fn((callback: (value: typeof tx) => Promise<unknown>) => callback(tx)),
    };
    const prisma = { systemPrisma, tenantPrisma: {} } as unknown as PrismaService;
    const queue = {} as Queue;
    const deadlineForSite = jest.fn((_siteId: string, _endsAt: Date) => Promise.resolve(deadline));
    const syncDeadline: SyncDeadlinePort = {
      deadlineForSite,
      deadlineForShift: () => Promise.resolve(deadline),
    };
    const service = new ShiftExecutionService(
      prisma,
      { now: () => now },
      queue,
      syncDeadline,
      new NoopShiftExecutionEffects(),
    );
    return { service, tx, systemPrisma, syncDeadline, deadlineForSite };
  }

  it('auto closes at two hours after the scheduled end when the site has no sync extension', async () => {
    const { service, tx } = setup(null);
    await expect(service.autoClose('shift-1')).resolves.toBe(true);
    expect(tx.shift.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.shiftEvent.create).toHaveBeenCalledTimes(1);
  });

  it('waits for the site sync deadline when it is later than the two hour margin', async () => {
    const { service, tx } = setup(new Date('2026-10-13T08:20:00.000Z'));
    await expect(service.autoClose('shift-1')).resolves.toBe(false);

    expect(tx.shift.updateMany).not.toHaveBeenCalled();
  });
});

describe('ShiftExecutionService auto-close scheduling', () => {
  function build(add: jest.Mock) {
    const prisma = { systemPrisma: {}, tenantPrisma: {} } as unknown as PrismaService;
    const queue = { add } as unknown as Queue;
    const syncDeadline: SyncDeadlinePort = {
      deadlineForShift: () => Promise.resolve(null),
      deadlineForSite: () => Promise.resolve(null),
    };
    return new ShiftExecutionService(
      prisma,
      { now: () => now },
      queue,
      syncDeadline,
      new NoopShiftExecutionEffects(),
    );
  }
  const endsAt = new Date('2026-10-13T09:00:00.000Z');

  it('schedules the auto-close job two hours after the scheduled end', async () => {
    const add = jest.fn().mockResolvedValue({});
    const service = build(add);
    await expect(service.scheduleAutoCloseSafely('shift-1', 'site-1', endsAt)).resolves.toBe(true);
    expect(add).toHaveBeenCalledWith(
      expect.any(String),
      { shiftId: 'shift-1' },
      { jobId: 'shift-auto-close-shift-1', delay: 3 * 60 * 60_000 },
    );
  });

  it('does not fail the start when Redis is unreachable', async () => {
    const add = jest.fn().mockRejectedValue(new Error('connect ECONNREFUSED 127.0.0.1:6379'));
    const service = build(add);
    await expect(service.scheduleAutoCloseSafely('shift-1', 'site-1', endsAt)).resolves.toBe(false);
  });
});

describe('ShiftExecutionService.state', () => {
  it('passes recorded checkpoints to currentRoundProgress', async () => {
    const shiftData = {
      shift: {
        id: 'shift-1',
        siteId: 'site-1',
        siteName: 'Predio A',
        startsAt: '2026-10-13T07:00:00.000Z',
        endsAt: '2026-10-13T09:00:00.000Z',
        timezone: 'America/Argentina/Buenos_Aires',
        assignmentId: 'assign-1',
      },
      rounds: [
        {
          roundId: 'round-1',
          name: 'Perimetral',
          checkpointIds: ['cp-1', 'cp-2'],
          roundVersionId: 'rv-1',
          frequencyMinutes: 120,
          windowStartLocal: '00:00',
          windowEndLocal: '08:00',
          graceMinutes: 15,
        },
      ],
      windows: [
        {
          roundId: 'round-1',
          index: 0,
          startUtc: '2026-10-13T07:00:00.000Z',
          endUtc: '2026-10-13T09:00:00.000Z',
          label: '04:00 - 06:00',
        },
      ],
      checkpoints: [],
      serverTime: { serverNowUtc: now.toISOString() },
    };
    const tenantPrisma = {
      shift: {
        findFirstOrThrow: jest.fn().mockResolvedValue({ id: 'shift-1', status: 'in_progress' }),
      },
      checkpointRecord: {
        findMany: jest.fn().mockResolvedValue([
          {
            checkpointId: 'cp-1',
            countedFor: [{ roundId: 'round-1', windowIndex: 0, late: false }],
          },
        ]),
      },
    };
    const service = new ShiftExecutionService(
      { tenantPrisma, systemPrisma: {} } as unknown as PrismaService,
      { now: () => now },
      {} as Queue,
      {
        deadlineForShift: () => Promise.resolve(null),
        deadlineForSite: () => Promise.resolve(null),
      },
      new NoopShiftExecutionEffects(),
    );
    jest.spyOn(service, 'data').mockResolvedValue(shiftData);

    const user = {
      userId: 'guard-1',
      companyId: 'c-1',
      role: 'guard' as const,
      status: 'active' as const,
    };
    const result = await service.state('shift-1', user);

    expect(result.status).toBe('in_progress');
    expect(result.rounds[0]?.pendingCheckpointIds).toEqual(['cp-2']);
  });
});

describe('ShiftExecutionService ramas de inicio, cierre y cierre automático', () => {
  const user = {
    userId: 'guard',
    companyId: 'company',
    role: 'guard' as const,
    status: 'active' as const,
  };
  const admin = {
    userId: 'admin',
    companyId: 'company',
    role: 'admin' as const,
    status: 'active' as const,
  };
  const TZ = 'America/Argentina/Buenos_Aires';
  const iso = (date: Date) => date.toISOString();
  const offlineData = {
    shift: {
      id: 'shift',
      siteId: 'site',
      siteName: 'Predio Norte',
      startsAt: iso(new Date(now.getTime() - 3_600_000)),
      endsAt: iso(new Date(now.getTime() + 3_600_000)),
      timezone: TZ,
      assignmentId: 'assignment-1',
      panicSms: { destination: '+5491155551234', shiftCode: '123456', backup: true },
    },
    rounds: [],
    windows: [],
    checkpoints: [],
    serverTime: { serverNowUtc: iso(now) },
  };
  const baseShift = (overrides: Record<string, unknown> = {}) => ({
    id: 'shift',
    companyId: 'company',
    siteId: 'site',
    status: 'in_progress',
    startedAt: new Date(now.getTime() - 3_600_000),
    endsAt: new Date(now.getTime() + 3_600_000),
    closedAt: null,
    closedEarly: false,
    closedBy: null,
    lateStartMinutes: null,
    panicSmsCode: '123456',
    site: {
      name: 'Predio Norte',
      status: 'active',
      connectivityType: 'with_signal',
      minutesToSignal: 0,
      marginMinutes: 30,
      company: { timezone: TZ, guardPhone: '+5491155551234' },
      client: { status: 'active' },
    },
    ...overrides,
  });
  const assignment = (overrides: Record<string, unknown> = {}) => ({
    id: 'assignment-1',
    guardId: 'guard',
    startsAt: new Date(now.getTime() - 3_600_000),
    endsAt: new Date(now.getTime() + 3_600_000),
    ...overrides,
  });
  const startInput = {
    eventId: '00000000-0000-4000-8000-000000000001',
    occurredAtDevice: iso(now),
    location: {
      status: 'disabled',
      latitude: null,
      longitude: null,
      accuracyMeters: null,
      simulation: 'unavailable',
      takenAt: null,
    },
  };
  const closeInput = { ...startInput, reason: 'Motivo válido' };
  const replayOf = (overrides: Record<string, unknown> = {}) => ({
    shiftId: 'shift',
    assignmentId: 'assignment-1',
    shift: { id: 'shift' },
    ...overrides,
  });

  const createModels = () => ({
    shift: {
      findFirst: jest.fn().mockResolvedValue(baseShift()),
      findFirstOrThrow: jest.fn().mockResolvedValue(baseShift()),
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    shiftAssignment: {
      findFirst: jest.fn().mockResolvedValue(assignment()),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    shiftEvent: {
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
      update: jest.fn(),
    },
    shiftRound: { findMany: jest.fn().mockResolvedValue([]), update: jest.fn() },
    shiftSyncState: { findUnique: jest.fn().mockResolvedValue(null) },
    notice: {
      findFirst: jest.fn().mockResolvedValue({ id: 'notice' }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    roundWindowState: { updateMany: jest.fn() },
    checkpointRecord: { findMany: jest.fn().mockResolvedValue([]) },
    user: { findUniqueOrThrow: jest.fn().mockResolvedValue({ status: 'active' }) },
    siteSupervisor: { findFirst: jest.fn().mockResolvedValue(null) },
    checkpoint: { findMany: jest.fn().mockResolvedValue([]) },
    nfcTag: { updateMany: jest.fn() },
  });

  function build(
    options: {
      models?: ReturnType<typeof createModels>;
      credential?: boolean;
      notices?: boolean;
      failNotices?: boolean;
      account?: { status: string } | null;
    } = {},
  ) {
    const models = options.models ?? createModels();
    const issueCredential = jest.fn().mockResolvedValue({
      token: 'credential-token',
      expiresAt: iso(new Date(now.getTime() + 60_000)),
    });
    const queue = { add: jest.fn().mockResolvedValue(undefined) };
    const notices = {
      resolve: options.failNotices
        ? jest.fn().mockRejectedValue(new Error('aviso caído'))
        : jest.fn().mockResolvedValue(undefined),
    };
    const account = options.account
      ? { get: jest.fn().mockResolvedValue(options.account) }
      : undefined;
    const transactional = {
      ...models,
      $transaction: (fn: (tx: typeof models) => unknown) => fn(models),
    };
    const service = new ShiftExecutionService(
      { tenantPrisma: transactional, systemPrisma: transactional } as unknown as PrismaService,
      { now: () => now },
      queue as unknown as Queue,
      new NoopSyncDeadline(),
      new NoopShiftExecutionEffects(),
      options.credential ? ({ issueCredential } as never) : undefined,
      undefined,
      undefined,
      undefined,
      options.notices || options.failNotices ? (notices as never) : undefined,
      account as never,
    );
    const buildData = jest
      .spyOn(service as unknown as { buildData: (id: string) => Promise<unknown> }, 'buildData')
      .mockResolvedValue(offlineData);
    return { service, models, issueCredential, queue, notices, buildData };
  }

  let loggerLog: jest.SpyInstance;
  let loggerError: jest.SpyInstance;
  let loggerWarn: jest.SpyInstance;
  beforeEach(() => {
    loggerLog = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    loggerError = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    loggerWarn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('inicio', () => {
    it('rechaza reenviar un inicio de otro turno o de una asignación que ya no es la vigente', async () => {
      const { service, models } = build();
      models.shiftEvent.findUnique.mockResolvedValue(
        replayOf({ shiftId: 'other', shift: { id: 'other' } }),
      );
      await expect(service.start('shift', startInput as never, user)).rejects.toBeInstanceOf(
        ConflictException,
      );

      models.shiftEvent.findUnique.mockResolvedValue(replayOf({ assignmentId: 'old-assignment' }));
      models.shiftAssignment.findFirst.mockResolvedValue(assignment({ id: 'new-assignment' }));
      await expect(service.start('shift', startInput as never, user)).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('rechaza el inicio de un turno ajeno y al guardia que ya no está asignado', async () => {
      const { service, models } = build();
      models.shiftAssignment.findFirst
        .mockResolvedValueOnce(assignment({ guardId: 'other' }))
        .mockResolvedValueOnce({ id: 'old' });
      await expect(service.start('shift', startInput as never, user)).rejects.toBeInstanceOf(
        ConflictException,
      );

      models.shiftAssignment.findFirst
        .mockResolvedValueOnce(assignment({ guardId: 'other' }))
        .mockResolvedValueOnce(null);
      await expect(service.start('shift', startInput as never, user)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('devuelve la respuesta guardada al reenviar un inicio, sin reconstruir los datos', async () => {
      const { service, models, buildData } = build();
      const stored = {
        serverTime: iso(now),
        status: 'in_progress',
        startedAt: iso(now),
        lateStartMinutes: null,
        data: offlineData,
      };
      models.shiftEvent.findUnique.mockResolvedValue(replayOf());
      models.shiftEvent.findFirst.mockResolvedValue({ response: stored, occurredAt: now });
      models.shiftAssignment.findFirst.mockResolvedValue(assignment());

      const response = await service.start('shift', startInput as never, user);

      expect(response).toMatchObject({ status: 'in_progress', data: offlineData });
      expect(buildData).not.toHaveBeenCalled();
    });

    it('reconstruye los datos y reemite la credencial si la respuesta guardada no trae panicSms', async () => {
      const { service, models, buildData, issueCredential } = build({ credential: true });
      const stored = {
        serverTime: iso(now),
        status: 'in_progress',
        startedAt: iso(now),
        lateStartMinutes: null,
        data: { ...offlineData, shift: { ...offlineData.shift, panicSms: undefined } },
      };
      models.shiftEvent.findUnique.mockResolvedValue(replayOf());
      models.shiftEvent.findFirst.mockResolvedValue({ response: stored, occurredAt: now });

      const response = await service.start('shift', startInput as never, user);

      expect(buildData).toHaveBeenCalledWith('shift');
      expect(issueCredential).toHaveBeenCalledWith(
        expect.objectContaining({
          shiftId: 'shift',
          assignmentId: 'assignment-1',
          userId: 'guard',
        }),
      );
      expect(response).toMatchObject({
        data: offlineData,
        credential: { token: 'credential-token' },
      });
    });

    it.each([
      ['el inicio registrado del turno', new Date(now.getTime() - 900_000), null],
      ['el evento de inicio si el turno no tiene hora de inicio', null, now],
      ['el reloj del servidor si no hay ni turno ni evento', null, null],
    ] as const)(
      'usa como hora de inicio %s en la respuesta',
      async (_label, startedAt, eventAt) => {
        const { service, models } = build();
        models.shift.findFirstOrThrow.mockResolvedValue(baseShift({ startedAt }));
        models.shiftEvent.findUnique.mockResolvedValue(replayOf());
        models.shiftEvent.findFirst.mockResolvedValue(
          eventAt ? { response: null, occurredAt: eventAt } : null,
        );

        const response = (await service.start('shift', startInput as never, user)) as {
          startedAt: string;
        };

        const expected = startedAt ?? eventAt ?? now;
        expect(response.startedAt).toBe(iso(expected));
      },
    );

    it('inicia el turno, resuelve el aviso, emite credencial y programa el cierre automático', async () => {
      const { service, models, queue, notices, issueCredential } = build({
        credential: true,
        notices: true,
      });
      models.shift.findFirst
        .mockResolvedValueOnce(baseShift({ status: 'scheduled', startedAt: null }))
        .mockResolvedValueOnce(null);

      const response = await service.start('shift', startInput as never, user);

      expect(models.shift.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: 'in_progress' }) as unknown,
        }),
      );
      expect(notices.resolve).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'shift_not_started', subjectId: 'assignment-1' }),
      );
      expect(issueCredential).toHaveBeenCalled();
      expect(queue.add).toHaveBeenCalledWith(
        expect.any(String),
        { shiftId: 'shift' },
        expect.objectContaining({ jobId: 'shift-auto-close-shift' }),
      );
      expect(response).toMatchObject({
        status: 'in_progress',
        credential: { token: 'credential-token' },
      });
    });

    it('sigue iniciando el turno si no se puede resolver el aviso de inicio tardío', async () => {
      const { service, models } = build({ notices: true, failNotices: true });
      models.shift.findFirst
        .mockResolvedValueOnce(baseShift({ status: 'scheduled', startedAt: null }))
        .mockResolvedValueOnce(null);

      await expect(service.start('shift', startInput as never, user)).resolves.toMatchObject({
        status: 'in_progress',
      });
      expect(loggerError).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'shift.notice_resolution_failed' }),
      );
    });

    it('si otra transacción ya inició el turno, devuelve el inicio guardado', async () => {
      const { service, models } = build();
      models.shift.findFirst
        .mockResolvedValueOnce(baseShift({ status: 'scheduled', startedAt: null }))
        .mockResolvedValueOnce(null);
      models.shiftEvent.create.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('duplicado', {
          code: 'P2002',
          clientVersion: '7.0.0',
        }),
      );
      const startResponse = jest
        .spyOn(
          service as unknown as { startResponse: (id: string) => Promise<unknown> },
          'startResponse',
        )
        .mockResolvedValue({ status: 'in_progress' });

      await expect(service.start('shift', startInput as never, user)).resolves.toEqual({
        status: 'in_progress',
      });
      expect(startResponse).toHaveBeenCalledWith('shift');
    });

    it('propaga cualquier otra falla de la transacción de inicio', async () => {
      const { service, models } = build();
      models.shift.findFirst
        .mockResolvedValueOnce(baseShift({ status: 'scheduled', startedAt: null }))
        .mockResolvedValueOnce(null);
      models.shiftEvent.create.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('otro', { code: 'P2025', clientVersion: '7.0.0' }),
      );

      await expect(service.start('shift', startInput as never, user)).rejects.toThrow('otro');
    });

    it.each([
      ['la asignación ya fue reclamada por otro inicio', { claimed: 0, changed: 1 }],
      ['el turno ya no está programado', { claimed: 1, changed: 0 }],
    ] as const)('no inicia si %s', async (_label, counts) => {
      const { service, models } = build();
      models.shift.findFirst
        .mockResolvedValueOnce(baseShift({ status: 'scheduled', startedAt: null }))
        .mockResolvedValueOnce(null);
      models.shiftAssignment.updateMany.mockResolvedValueOnce({ count: counts.claimed });
      models.shift.updateMany.mockResolvedValueOnce({ count: counts.changed });

      await expect(service.start('shift', startInput as never, user)).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('no inicia si una ronda no tiene versión publicada', async () => {
      const { service, models } = build();
      models.shift.findFirst
        .mockResolvedValueOnce(baseShift({ status: 'scheduled', startedAt: null }))
        .mockResolvedValueOnce(null);
      models.shiftRound.findMany.mockResolvedValue([
        { roundId: 'round-1', round: { currentVersionId: null } },
      ]);

      await expect(service.start('shift', startInput as never, user)).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('no inicia un turno de un predio dado de baja', async () => {
      const { service, models } = build();
      models.shift.findFirst.mockResolvedValueOnce(
        baseShift({ site: { ...baseShift().site, status: 'inactive' } }),
      );

      await expect(service.start('shift', startInput as never, user)).rejects.toBeInstanceOf(
        ConflictException,
      );
    });
  });

  describe('lectura del turno', () => {
    it('solo el guardia asignado puede pedir los datos del turno', async () => {
      const { service, models } = build();
      models.shiftAssignment.findFirst.mockResolvedValueOnce(null);

      await expect(service.data('shift', user)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('a un administrador no le pide asignación y solo entrega datos de turnos en curso', async () => {
      const { service, models, buildData } = build();

      await expect(service.data('shift', admin)).resolves.toBe(offlineData);
      expect(buildData).toHaveBeenCalledWith('shift');

      models.shift.findFirst.mockResolvedValueOnce(baseShift({ status: 'scheduled' }));
      await expect(service.data('shift', admin)).rejects.toBeInstanceOf(ConflictException);
    });

    it('calcula el estado de las rondas con los checkpoints ya registrados', async () => {
      const { service, models, buildData } = build();
      const windowStart = iso(new Date(now.getTime() - 1_800_000));
      const windowEnd = iso(new Date(now.getTime() + 1_800_000));
      buildData.mockResolvedValue({
        ...offlineData,
        rounds: [
          {
            roundId: 'r1',
            name: 'Ronda',
            checkpointIds: ['c1', 'c2'],
            frequencyMinutes: 120,
            graceMinutes: 15,
          },
        ],
        windows: [
          {
            roundId: 'r1',
            index: 0,
            startUtc: windowStart,
            endUtc: windowEnd,
            label: '07:30 - 08:30',
          },
        ],
      });
      models.checkpointRecord.findMany.mockResolvedValue([
        { checkpointId: 'c1', countedFor: [{ roundId: 'r1', windowIndex: 0 }] },
        { checkpointId: 'c2', countedFor: null },
      ]);

      await expect(service.state('shift', admin)).resolves.toEqual({
        status: 'in_progress',
        rounds: [
          {
            roundId: 'r1',
            currentWindow: {
              index: 0,
              startUtc: windowStart,
              endUtc: windowEnd,
              label: '07:30 - 08:30',
            },
            pendingCheckpointIds: ['c2'],
          },
        ],
      });
    });

    it('arma los datos offline sin una ronda que no tiene versión', async () => {
      const { service, models, buildData } = build();
      buildData.mockRestore();
      models.shift.findFirstOrThrow.mockResolvedValue(
        baseShift({
          rounds: [{ roundId: 'round-1', roundVersion: null, round: { name: 'Sin versión' } }],
          assignments: [assignment()],
        }),
      );

      const offline = await service.getShiftOfflineData('shift');

      expect(offline.rounds).toEqual([]);
      expect(offline.shift.panicSms).toEqual({
        destination: '+5491155551234',
        shiftCode: '123456',
        backup: true,
      });
    });

    it('no arma los datos offline si el turno no tiene guardia asignado', async () => {
      const { service, models, buildData } = build();
      buildData.mockRestore();
      models.shift.findFirstOrThrow.mockResolvedValue(baseShift({ rounds: [], assignments: [] }));

      await expect(service.getShiftOfflineData('shift')).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('cierre', () => {
    it('reenvía un cierre a otro turno o ya guardado y devuelve el cierre original', async () => {
      const { service, models } = build();
      models.shiftEvent.findUnique.mockResolvedValueOnce(
        replayOf({
          shiftId: 'other',
          occurredAt: now,
          shift: { closedAt: now, closedEarly: false },
        }),
      );
      await expect(service.close('shift', closeInput as never, user)).rejects.toBeInstanceOf(
        ConflictException,
      );

      models.shiftEvent.findUnique.mockResolvedValueOnce(
        replayOf({
          occurredAt: new Date(now.getTime() - 60_000),
          shift: { closedAt: now, closedEarly: true },
        }),
      );
      await expect(service.close('shift', closeInput as never, user)).resolves.toEqual({
        status: 'closed',
        closedAt: iso(now),
        closedEarly: true,
      });

      models.shiftEvent.findUnique.mockResolvedValueOnce(
        replayOf({
          occurredAt: new Date(now.getTime() - 60_000),
          shift: { closedAt: null, closedEarly: false },
        }),
      );
      await expect(service.close('shift', closeInput as never, user)).resolves.toEqual({
        status: 'closed',
        closedAt: iso(new Date(now.getTime() - 60_000)),
        closedEarly: false,
      });
    });

    it('rechaza el cierre de un turno que tomó otro guardia (reasignado) o que nunca fue de quien lo cierra', async () => {
      const { service, models } = build();
      models.shiftAssignment.findFirst
        .mockResolvedValueOnce(assignment({ guardId: 'other' }))
        .mockResolvedValueOnce({ id: 'old' });
      await expect(service.close('shift', closeInput as never, user)).rejects.toBeInstanceOf(
        ConflictException,
      );

      models.shiftAssignment.findFirst
        .mockResolvedValueOnce(assignment({ guardId: 'other' }))
        .mockResolvedValueOnce(null);
      await expect(service.close('shift', closeInput as never, user)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it.each([
      ['sin corte guardado', null, true],
      ['con un corte anterior al cierre', new Date(now.getTime() - 60_000), false],
    ] as const)(
      'registra el cierre tardío de un administrador %s y cuenta para cumplimiento solo si fue antes del corte',
      async (_label, closedAt, countsForCompliance) => {
        const { service, models } = build();
        models.shift.findFirst.mockResolvedValue(
          baseShift({
            status: 'closed',
            closedBy: 'admin',
            closedAt,
            startedAt: new Date(now.getTime() - 3_600_000),
          }),
        );

        const result = await service.close(
          'shift',
          { ...startInput, reason: undefined } as never,
          user,
        );

        expect(result).toEqual({
          status: 'closed',
          closedAt: iso(closedAt ?? now),
          closedEarly: false,
        });
        expect(models.shiftEvent.create).toHaveBeenCalledWith({
          data: expect.objectContaining({ type: 'close', countsForCompliance }) as unknown,
        });
      },
    );

    it('no cierra un turno que no está en curso ni acepta una hora fuera del rango del turno', async () => {
      const { service, models } = build();
      models.shift.findFirst.mockResolvedValueOnce(baseShift({ status: 'cancelled' }));
      await expect(service.close('shift', closeInput as never, user)).rejects.toBeInstanceOf(
        ConflictException,
      );

      models.shift.findFirst.mockResolvedValueOnce(baseShift());
      const future = iso(new Date(now.getTime() + 60_000));
      await expect(
        service.close('shift', { ...closeInput, occurredAtDevice: future } as never, user),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('no cierra si otra transacción ya cerró el turno', async () => {
      const { service, models } = build();
      models.shift.updateMany.mockResolvedValueOnce({ count: 0 });

      await expect(service.close('shift', closeInput as never, user)).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('cierre de un turno ya cerrado automáticamente: exige hora válida, motivo si es anticipado y estado vigente', async () => {
      const { service, models } = build();
      models.shift.findFirst.mockResolvedValue(
        baseShift({
          status: 'auto_closed',
          startedAt: new Date(now.getTime() - 4 * 3_600_000),
          endsAt: new Date(now.getTime() - 3_600_000),
        }),
      );
      models.shiftAssignment.findFirst.mockResolvedValue(assignment());

      await expect(
        service.close(
          'shift',
          {
            ...startInput,
            occurredAtDevice: iso(new Date(now.getTime() - 5 * 3_600_000)),
          } as never,
          user,
        ),
      ).rejects.toThrow('La hora del cierre no es válida');

      await expect(
        service.close(
          'shift',
          {
            ...startInput,
            occurredAtDevice: iso(new Date(now.getTime() - 2 * 3_600_000)),
            reason: undefined,
          } as never,
          user,
        ),
      ).rejects.toMatchObject({
        response: { code: SHIFT_EXECUTION_ERROR_CODES.earlyCloseReasonRequired },
      });

      models.shift.updateMany.mockResolvedValueOnce({ count: 0 });
      await expect(
        service.close(
          'shift',
          {
            ...closeInput,
            occurredAtDevice: iso(new Date(now.getTime() - 2 * 3_600_000)),
          } as never,
          user,
        ),
      ).rejects.toMatchObject({
        response: { code: SHIFT_EXECUTION_ERROR_CODES.notInProgress },
      });
    });

    it('un cierre tardío de administrador con reloj confiable usa esa hora aunque la del celular quede fuera del turno', async () => {
      const { service, models } = build();
      models.shift.findFirst.mockResolvedValue(
        baseShift({ status: 'closed', closedBy: 'admin', closedAt: null, startedAt: null }),
      );
      const trustedAt = iso(new Date(now.getTime() - 60_000));
      const clock: DeviceClock = {
        elapsedMs: 5_000,
        bootId: 'boot-1',
        deviceTime: iso(new Date(now.getTime() + 3_600_000)),
        trustedAt,
        timeStatus: 'verified',
        referenceOffsetMs: 0,
      };

      await service.close(
        'shift',
        {
          ...startInput,
          occurredAtDevice: iso(new Date(now.getTime() + 3_600_000)),
          clock,
        } as never,
        user,
      );

      expect(models.shiftEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ occurredAt: new Date(trustedAt) }) as unknown,
      });
    });

    it('sin reloj confiable, un cierre tardío de administrador antes del inicio del turno no es válido', async () => {
      const { service, models } = build();
      models.shift.findFirst.mockResolvedValue(
        baseShift({
          status: 'closed',
          closedBy: 'admin',
          closedAt: null,
          startedAt: new Date(now.getTime() - 3_600_000),
        }),
      );

      await expect(
        service.close(
          'shift',
          { ...startInput, occurredAtDevice: iso(new Date(now.getTime() - 7_200_000)) } as never,
          user,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('cierres del administrador', () => {
    it('no cierra desde el panel si el turno ya cambió mientras tanto', async () => {
      const { service, models } = build();
      models.shift.updateMany.mockResolvedValueOnce({ count: 0 });

      await expect(service.closeFromPanel('shift', 'Motivo válido', admin)).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('cierra por el guardia solo si había un turno en curso de ese guardia', async () => {
      const { service, models } = build();
      models.shift.findFirst.mockResolvedValueOnce(null);
      await expect(service.closeForGuard('guard', 'admin', 'Motivo')).resolves.toBeNull();

      models.shift.findFirst.mockResolvedValueOnce(baseShift({ assignments: [] }));
      await expect(service.closeForGuard('guard', 'admin', 'Motivo')).resolves.toBeNull();

      models.shift.findFirst.mockResolvedValueOnce(baseShift({ assignments: [assignment()] }));
      models.shift.updateMany.mockResolvedValueOnce({ count: 0 });
      await expect(service.closeForGuard('guard', 'admin', 'Motivo')).resolves.toBeNull();

      models.shift.findFirst.mockResolvedValueOnce(baseShift({ assignments: [assignment()] }));
      models.shift.updateMany.mockResolvedValueOnce({ count: 1 });
      await expect(service.closeForGuard('guard', 'admin', 'Motivo')).resolves.toBe('shift');
    });

    it('al dar de baja un predio omite los turnos sin asignación y los que cambiaron de estado', async () => {
      const { service, models } = build();
      models.shift.findMany.mockResolvedValue([
        baseShift({ id: 'sin-guardia', assignments: [] }),
        baseShift({ id: 'cambio', assignments: [assignment({ id: 'a-cambio' })] }),
        baseShift({ id: 'cerrado', assignments: [assignment({ id: 'a-cerrado', guardId: 'g2' })] }),
      ]);
      models.shift.updateMany
        .mockResolvedValueOnce({ count: 0 })
        .mockResolvedValueOnce({ count: 1 });

      await service.closeForSites(models, ['site'], 'admin');

      expect(models.shift.updateMany).toHaveBeenCalledTimes(2);
      expect(loggerLog).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'shift.admin_closed', shiftId: 'cerrado' }),
      );
    });
  });

  describe('marcar sin presentarse y cierre automático', () => {
    const scheduledPastShift = (overrides: Record<string, unknown> = {}) => ({
      id: 'shift',
      companyId: 'company',
      siteId: 'site',
      status: 'scheduled',
      endsAt: new Date(now.getTime() - 3_600_000),
      assignments: [{ id: 'assignment-1' }],
      ...overrides,
    });

    it('no marca como sin presentarse a un turno de una cuenta suspendida', async () => {
      const { service, models } = build({ account: { status: 'suspended' } });
      models.shift.findUnique.mockResolvedValue(scheduledPastShift());

      await expect(service.markNoShow('shift')).resolves.toBe(false);
      expect(models.shift.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: { status: 'cancelled_by_suspension' } }),
      );
      expect(models.shiftAssignment.updateMany).toHaveBeenCalled();
    });

    it('no cuenta como sin presentarse si otro proceso ya lo cambió', async () => {
      const { service, models } = build();
      models.shift.findUnique.mockResolvedValue(scheduledPastShift());
      models.shift.updateMany.mockResolvedValueOnce({ count: 0 });

      await expect(service.markNoShow('shift')).resolves.toBe(false);
      expect(models.shiftAssignment.updateMany).not.toHaveBeenCalled();
    });

    it.each([
      ['no existe', null],
      ['todavía no terminó', scheduledPastShift({ endsAt: new Date(now.getTime() + 60_000) })],
    ] as const)('markNoShow no hace nada si el turno %s', async (_label, shift) => {
      const { service, models } = build();
      models.shift.findUnique.mockResolvedValue(shift);

      await expect(service.markNoShow('shift')).resolves.toBe(false);
      expect(models.shift.updateMany).not.toHaveBeenCalled();
    });

    it('cierra automáticamente un turno vencido cuando ya pasó el plazo de sincronización', async () => {
      const { service, models } = build();
      models.shift.findUnique.mockResolvedValue({
        id: 'shift',
        companyId: 'company',
        siteId: 'site',
        status: 'in_progress',
        endsAt: new Date(now.getTime() - 3 * 3_600_000),
        syncDeadlineAt: null,
        connectivityType: null,
        minutesToSignal: null,
        marginMinutes: null,
        assignments: [{ id: 'assignment-1', guardId: 'guard' }],
      });

      await expect(service.autoClose('shift')).resolves.toBe(true);
      expect(models.shift.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: 'auto_closed' }) as unknown,
        }),
      );
    });

    it.each([
      ['no existe', null],
      [
        'todavía está dentro de la ventana de cierre',
        {
          status: 'in_progress',
          endsAt: new Date(now.getTime() - 3_600_000),
          syncDeadlineAt: null,
          connectivityType: null,
          minutesToSignal: null,
          marginMinutes: null,
          assignments: [{ id: 'a', guardId: 'g' }],
        },
      ],
      [
        'espera la sincronización del predio',
        {
          status: 'in_progress',
          endsAt: new Date(now.getTime() - 3 * 3_600_000),
          syncDeadlineAt: new Date(now.getTime() + 60_000),
          connectivityType: null,
          minutesToSignal: null,
          marginMinutes: null,
          assignments: [{ id: 'a', guardId: 'g' }],
        },
      ],
      [
        'no tiene guardia asignado',
        {
          status: 'in_progress',
          endsAt: new Date(now.getTime() - 3 * 3_600_000),
          syncDeadlineAt: null,
          connectivityType: null,
          minutesToSignal: null,
          marginMinutes: null,
          assignments: [],
        },
      ],
    ] as const)('autoClose no cierra si el turno %s', async (_label, shift) => {
      const { service, models } = build();
      models.shift.findUnique.mockResolvedValue(shift);

      await expect(service.autoClose('shift')).resolves.toBe(false);
      expect(models.shift.updateMany).not.toHaveBeenCalled();
    });

    it('autoClose no cierra si el turno cambió de estado mientras tanto', async () => {
      const { service, models } = build();
      models.shift.findUnique.mockResolvedValue({
        id: 'shift',
        companyId: 'company',
        siteId: 'site',
        status: 'in_progress',
        endsAt: new Date(now.getTime() - 3 * 3_600_000),
        syncDeadlineAt: null,
        connectivityType: null,
        minutesToSignal: null,
        marginMinutes: null,
        assignments: [{ id: 'assignment-1', guardId: 'guard' }],
      });
      models.shift.updateMany.mockResolvedValueOnce({ count: 0 });

      await expect(service.autoClose('shift')).resolves.toBe(false);
      expect(models.shiftEvent.create).not.toHaveBeenCalled();
    });

    it('no programa el cierre automático si el servicio de colas no responde y lo registra', async () => {
      const { service, queue } = build();
      queue.add.mockRejectedValueOnce('redis caído');

      await expect(service.scheduleAutoCloseSafely('shift', 'site', now)).resolves.toBe(false);
      expect(loggerWarn).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'shift.auto_close_schedule_failed', reason: 'unknown' }),
      );
    });
  });

  it('el puerto de plazo de sincronización sin configurar no fija plazo', async () => {
    const port = new NoopSyncDeadline();
    await expect(port.deadlineForShift()).resolves.toBeNull();
    await expect(port.deadlineForSite()).resolves.toBeNull();
  });
});
