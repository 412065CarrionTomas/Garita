import { BadRequestException, ConflictException, Logger } from '@nestjs/common';
import { ShiftSchedulesService } from './shift-schedules.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { TenantResourceService } from '../auth/tenant-resource.service';
import { ShiftsService } from '../shifts/shifts.service';

describe('schedule list', () => {
  const findMany = jest.fn().mockResolvedValue([
    {
      id: 'schedule',
      siteId: 'site',
      guardId: 'guard',
      weekdays: [1, 2],
      startTime: '22:00',
      endTime: '06:00',
      roundIds: ['round-1', 'round-gone'],
      startDate: new Date('2026-11-01T00:00:00Z'),
      endDate: new Date('2026-12-08T00:00:00Z'),
      status: 'active',
      site: { name: 'Ferreyra' },
      guard: { firstName: 'Lucas', lastName: 'Fernández' },
    },
  ]);
  const count = jest.fn((args: { where: { status?: string } }) =>
    Promise.resolve(args.where.status === 'active' ? 3 : 7),
  );
  const groupBy = jest
    .fn()
    .mockResolvedValueOnce([{ scheduleId: 'schedule', _count: { _all: 9 } }])
    .mockResolvedValueOnce([{ scheduleId: 'schedule', _count: { _all: 2 } }]);
  const service = new ShiftSchedulesService(
    {
      tenantPrisma: {
        company: {
          findFirstOrThrow: jest
            .fn()
            .mockResolvedValue({ timezone: 'America/Argentina/Buenos_Aires' }),
        },
        shiftSchedule: { findMany, count },
        shift: { groupBy },
        round: { findMany: jest.fn().mockResolvedValue([{ id: 'round-1', name: 'Perimetral' }]) },
      },
    } as unknown as PrismaService,
    {} as TenantResourceService,
    {} as ShiftsService,
    // 26/11 a las 02:00 en Buenos Aires.
    { now: () => new Date('2026-11-26T05:00:00Z') },
    { notifyUsers: jest.fn(), notifySiteStaff: jest.fn() },
  );

  it('skips the shift counts when nothing matches', async () => {
    findMany.mockResolvedValueOnce([]);
    groupBy.mockClear();
    await expect(service.list({ q: 'nadie', pagina: 1, porPagina: 20 })).resolves.toEqual({
      items: [],
      total: 7,
      pagina: 1,
      expiring: 3,
    });
    expect(groupBy).not.toHaveBeenCalled();
  });

  it('filters expiring schedules and adds names, days to end and shift counts', async () => {
    const result = await service.list({ estado: 'por_vencer', pagina: 2, porPagina: 10 });
    expect((findMany.mock.lastCall as unknown[] | undefined)?.[0]).toMatchObject({
      skip: 10,
      take: 10,
      where: {
        AND: [
          {
            status: 'active',
            endDate: { gte: new Date('2026-11-26'), lte: new Date('2026-12-10') },
          },
        ],
      },
    });
    expect(result).toEqual({
      expiring: 3,
      total: 7,
      pagina: 2,
      items: [
        expect.objectContaining({
          id: 'schedule',
          endDate: '2026-12-08',
          siteName: 'Ferreyra',
          guardName: 'Lucas Fernández',
          roundNames: ['Perimetral'],
          daysToEnd: 12,
          upcomingCount: 9,
          modifiedCount: 2,
        }),
      ],
    });
  });
});

describe('schedule that starts today', () => {
  const version = { windowStartLocal: '22:00', windowEndLocal: '06:00', frequencyMinutes: 120 };
  const tx = {
    user: { findUniqueOrThrow: jest.fn().mockResolvedValue({ shiftAssignments: [] }) },
    shift: { findMany: jest.fn().mockResolvedValue([]) },
    shiftSchedule: { create: jest.fn() },
  };
  const service = new ShiftSchedulesService(
    {
      tenantPrisma: { ...tx, $transaction: (run: (db: typeof tx) => Promise<unknown>) => run(tx) },
    } as unknown as PrismaService,
    {} as TenantResourceService,
    {
      validatePrepared: jest.fn(),
      loadValidation: jest.fn().mockResolvedValue({
        site: { company: { timezone: 'America/Argentina/Buenos_Aires' } },
        guard: null,
        rounds: [
          { id: 'night', currentVersion: version },
          {
            id: 'day',
            currentVersion: { ...version, windowStartLocal: '10:00', windowEndLocal: '14:00' },
          },
        ],
      }),
    } as unknown as ShiftsService,
    // Martes 1/12 a las 23:30 en Buenos Aires: el turno de hoy ya empezó.
    { now: () => new Date('2026-12-02T02:30:00Z') },
    { notifyUsers: jest.fn(), notifySiteStaff: jest.fn() },
  );
  const user = { userId: 'u', companyId: 'c', role: 'admin', status: 'active' } as const;
  const input = {
    siteId: 'site',
    guardId: 'guard',
    roundIds: ['night', 'day'],
    weekdays: [2, 3],
    startTime: '22:00',
    endTime: '06:00',
    startDate: '2026-12-01',
    endDate: '2026-12-02',
  };

  it('omits today, reports it and lists the rounds without windows', async () => {
    const preview = await service.preview(input, user);
    expect(preview.shifts.map((shift) => shift.serviceDate)).toEqual(['2026-12-02']);
    expect(preview.skippedDates).toEqual(['2026-12-01']);
    expect(preview.roundsWithoutWindows).toEqual(['day']);
  });

  it('rejects a schedule whose hours cut a window of its rounds (R2)', async () => {
    const shifts = new ShiftsService(
      {} as PrismaService,
      {} as TenantResourceService,
      { now: () => new Date('2026-12-02T02:30:00Z') },
      { notifyUsers: jest.fn(), notifySiteStaff: jest.fn() },
      { resolve: jest.fn(), raise: jest.fn() },
      { emitToSite: jest.fn() },
    );
    const context = {
      site: { company: { timezone: 'America/Argentina/Buenos_Aires' } },
      guard: null,
      rounds: [{ id: 'night', name: 'Perímetro', currentVersion: version }],
    };
    const strict = new ShiftSchedulesService(
      {
        tenantPrisma: {
          ...tx,
          $transaction: (run: (db: typeof tx) => Promise<unknown>) => run(tx),
        },
      } as unknown as PrismaService,
      {} as TenantResourceService,
      Object.assign(shifts, {
        loadValidation: jest.fn().mockResolvedValue(context),
      }),
      { now: () => new Date('2026-12-02T02:30:00Z') },
      { notifyUsers: jest.fn(), notifySiteStaff: jest.fn() },
    );
    // De 23:00 a 07:00 corta la vuelta 22:00–00:00 de la ronda nocturna.
    await expect(
      strict.preview({ ...input, roundIds: ['night'], startTime: '23:00', endTime: '07:00' }, user),
    ).rejects.toMatchObject({
      response: { code: 'SHIFT_MISALIGNED_WITH_ROUND', misaligned: [{ label: '22:00–00:00' }] },
    });
    await expect(strict.preview({ ...input, roundIds: ['night'] }, user)).resolves.toMatchObject({
      skippedDates: ['2026-12-01'],
    });
  });

  it('does not create an empty schedule when today was the only day', async () => {
    await expect(service.create({ ...input, endDate: '2026-12-01' }, user)).rejects.toThrow(
      'El turno de hoy ya empezó',
    );
    expect(tx.shiftSchedule.create).not.toHaveBeenCalled();
  });
});

describe('ShiftSchedulesService ramas de filtros, horarios y resúmenes', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const timezone = 'America/Argentina/Buenos_Aires';
  const user = { userId: 'u', companyId: 'c', role: 'admin', status: 'active' } as const;
  const baseInput = {
    siteId: 'site',
    guardId: 'guard',
    roundIds: ['night'],
    weekdays: [4],
    startTime: '22:00',
    endTime: '06:00',
    startDate: '2026-12-03',
    endDate: '2026-12-03',
  };
  const version = { windowStartLocal: '22:00', windowEndLocal: '06:00', frequencyMinutes: 120 };
  const stored = (overrides: Record<string, unknown> = {}) => ({
    id: 'schedule',
    siteId: 'site',
    guardId: 'guard',
    weekdays: [4],
    startTime: '22:00',
    endTime: '06:00',
    roundIds: ['night'],
    startDate: new Date('2026-11-01T00:00:00Z'),
    endDate: new Date('2026-12-03T00:00:00Z'),
    status: 'active',
    ...overrides,
  });
  const nightRound = () =>
    jest.fn().mockResolvedValue({
      site: { company: { timezone } },
      guard: null,
      rounds: [{ id: 'night', name: 'Perímetro', currentVersion: version }],
    });

  function build(loadValidation?: jest.Mock, findOwned = jest.fn().mockResolvedValue(undefined)) {
    const notify = {
      notifyUsers: jest.fn().mockResolvedValue(undefined),
      notifySiteStaff: jest.fn(),
    };
    const tx = {
      company: { findFirstOrThrow: jest.fn().mockResolvedValue({ timezone }) },
      shiftSchedule: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn(),
      },
      shift: {
        groupBy: jest.fn().mockResolvedValue([]),
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      round: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findUniqueOrThrow: jest.fn().mockResolvedValue({ shiftAssignments: [] }) },
    };
    const shifts = {
      validatePrepared: jest.fn(),
      loadValidation:
        loadValidation ??
        jest.fn().mockResolvedValue({ site: { company: { timezone } }, guard: null, rounds: [] }),
    };
    const service = new ShiftSchedulesService(
      {
        tenantPrisma: {
          ...tx,
          $transaction: (run: (db: typeof tx) => Promise<unknown>) => run(tx),
        },
      } as unknown as PrismaService,
      { findOwnedOrThrow: findOwned } as unknown as TenantResourceService,
      shifts as unknown as ShiftsService,
      { now: () => new Date('2026-12-02T02:30:00Z') },
      notify,
    );
    return { service, tx, shifts, notify, findOwned };
  }

  it('valida predio y vigilador antes de filtrar la lista', async () => {
    const { service, tx, findOwned } = build();

    await service.list({ predio: 'site', vigilador: 'guard', pagina: 1, porPagina: 20 });

    expect(findOwned).toHaveBeenCalledWith('Site', 'site');
    expect(findOwned).toHaveBeenCalledWith('User', 'guard');
    expect(tx.shiftSchedule.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ siteId: 'site', guardId: 'guard' }) as unknown,
      }),
    );
  });

  it('una programación sin turnos próximos ni modificados informa cero', async () => {
    const { service, tx } = build();
    tx.shiftSchedule.findMany.mockResolvedValueOnce([
      {
        id: 'schedule',
        siteId: 'site',
        guardId: 'guard',
        weekdays: [4],
        startTime: '22:00',
        endTime: '06:00',
        roundIds: [],
        startDate: new Date('2026-11-01T00:00:00Z'),
        endDate: new Date('2026-12-08T00:00:00Z'),
        status: 'active',
        site: { name: 'Ferreyra' },
        guard: { firstName: 'Lucas', lastName: 'Fernández' },
      },
    ]);

    const result = await service.list({ pagina: 1, porPagina: 20 });

    expect(result.items[0]).toMatchObject({ upcomingCount: 0, modifiedCount: 0 });
  });

  it('rechaza un horario que cae en el salto de la hora de verano', async () => {
    const loadValidation = jest.fn().mockResolvedValue({
      site: { company: { timezone: 'America/New_York' } },
      guard: null,
      rounds: [],
    });
    const { service } = build(loadValidation);

    await expect(
      service.preview(
        {
          ...baseInput,
          weekdays: [0],
          startDate: '2027-03-14',
          endDate: '2027-03-14',
          startTime: '02:30',
          endTime: '03:30',
        },
        user,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('rechaza un turno de menos de una hora antes de validarlo con el motor de turnos', async () => {
    const { service, shifts } = build();

    await expect(
      service.preview({ ...baseInput, startTime: '10:00', endTime: '10:30' }, user),
    ).rejects.toThrow(BadRequestException);
    // La duración se rechaza en el esquema, antes de llegar al motor de turnos.
    expect(shifts.validatePrepared).not.toHaveBeenCalled();
  });

  it('omite una ronda sin versión vigente al generar los turnos', async () => {
    const loadValidation = jest.fn().mockResolvedValue({
      site: { company: { timezone } },
      guard: null,
      rounds: [
        { id: 'paused', currentVersion: null },
        { id: 'night', currentVersion: version },
      ],
    });
    const { service } = build(loadValidation);

    const preview = await service.preview(baseInput, user);

    expect(preview.shifts).toHaveLength(1);
    expect(preview.roundsWithoutWindows).toEqual([]);
  });

  it('regenerar con un inicio futuro lo guarda como inicio del período', async () => {
    const { service, tx } = build(nightRound());
    tx.shiftSchedule.findUniqueOrThrow.mockResolvedValue(
      stored({ endDate: new Date('2026-12-20T00:00:00Z') }),
    );
    tx.shiftSchedule.update.mockResolvedValue(
      stored({ endDate: new Date('2026-12-20T00:00:00Z') }),
    );

    await service.update('schedule', { startDate: '2026-12-10' }, user);

    expect(tx.shiftSchedule.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          startDate: new Date('2026-12-10T00:00:00Z'),
        }) as unknown,
      }),
    );
  });

  it('regenerar sin inicio pedido conserva el período aprobado', async () => {
    const { service, tx } = build(nightRound());
    tx.shiftSchedule.findUniqueOrThrow.mockResolvedValue(
      stored({ endDate: new Date('2026-12-20T00:00:00Z') }),
    );
    tx.shiftSchedule.update.mockResolvedValue(
      stored({ endDate: new Date('2026-12-20T00:00:00Z') }),
    );

    await service.update('schedule', {}, user);

    expect(tx.shiftSchedule.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          startDate: new Date('2026-11-01T00:00:00Z'),
        }) as unknown,
      }),
    );
  });

  it('regenerar en un horario que no existe en la zona responde 400, no un error interno', async () => {
    const loadValidation = jest.fn().mockResolvedValue({
      site: { company: { timezone: 'America/New_York' } },
      guard: null,
      rounds: [],
    });
    const { service, tx } = build(loadValidation);
    tx.shiftSchedule.findUniqueOrThrow.mockResolvedValueOnce({
      ...stored(),
      company: { timezone: 'America/New_York' },
    });

    await expect(
      service.previewEdit(
        'schedule',
        {
          ...baseInput,
          weekdays: [0],
          startDate: '2027-03-14',
          endDate: '2027-03-14',
          startTime: '02:30',
          endTime: '03:30',
        },
        user,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('el resumen no avisa si no se generó ningún turno', async () => {
    const { service, tx, notify } = build();
    // Un vigilador ya ocupado en todo el período: cada turno choca y no se genera ninguno.
    tx.user.findUniqueOrThrow.mockResolvedValueOnce({
      shiftAssignments: [
        {
          shiftId: 'otro',
          startsAt: new Date('2026-12-03T00:00:00Z'),
          endsAt: new Date('2026-12-05T00:00:00Z'),
        },
      ],
    });
    tx.shiftSchedule.create.mockResolvedValueOnce(stored());

    const result = await service.create(baseInput, user);

    expect(result.generated).toEqual([]);
    expect(notify.notifyUsers).not.toHaveBeenCalled();
  });

  it('si el aviso del resumen falla, se registra el error sin cortar la operación', async () => {
    const { service, tx, notify } = build();
    tx.shiftSchedule.create.mockResolvedValueOnce(stored());
    notify.notifyUsers.mockRejectedValueOnce(new Error('push caído'));
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    const result = await service.create(baseInput, user);

    expect(result.generated).toHaveLength(1);
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'schedule.notification_failed', scheduleId: 'schedule' }),
    );
  });

  it('la transacción traduce un choque de turnos o de versión en conflicto y deja pasar otros errores', async () => {
    const { service, tx } = build();

    tx.shiftSchedule.create.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'P2034' }));
    await expect(service.create(baseInput, user)).rejects.toThrow(ConflictException);
    tx.shiftSchedule.create.mockRejectedValueOnce(
      new Error('violates ShiftAssignment_no_overlap_active_guard'),
    );
    await expect(service.create(baseInput, user)).rejects.toThrow(ConflictException);
    tx.shiftSchedule.create.mockRejectedValueOnce(new Error('otro'));
    await expect(service.create(baseInput, user)).rejects.toThrow('otro');
  });

  it('extender una programación ya cerrada responde conflicto', async () => {
    const { service, tx } = build();
    tx.shiftSchedule.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(service.extend('schedule', '2026-12-10', user)).rejects.toThrow(
      'La programación ya terminó o fue cancelada',
    );
    expect(tx.shiftSchedule.update).not.toHaveBeenCalled();
  });

  it('extender a días que no cubre el horario no crea turnos', async () => {
    const { service, tx } = build(nightRound());
    tx.shiftSchedule.findUniqueOrThrow.mockResolvedValue(stored());
    tx.shiftSchedule.update.mockResolvedValue(
      stored({ endDate: new Date('2026-12-04T00:00:00Z') }),
    );

    // El horario es los jueves (4); el día nuevo es viernes.
    const result = await service.extend('schedule', '2026-12-04', user);

    expect(result.generated).toEqual([]);
    expect(tx.shiftSchedule.update).toHaveBeenCalledTimes(1);
  });
});
