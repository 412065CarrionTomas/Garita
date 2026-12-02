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
