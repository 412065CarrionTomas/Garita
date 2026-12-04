import { BadRequestException, ConflictException } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/auth.types';
import { SHIFT_OVERLAP_CONSTRAINT } from './shift-overlap-error';
import {
  SCHEDULE_REGENERATION_REASON,
  ShiftsService,
  effectiveShiftStatus,
} from './shifts.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { TenantResourceService } from '../auth/tenant-resource.service';

it.each([
  ['invitation_pending', false, 'shift_without_guard', 'shift', 'guard_assigned', 'absent'],
  ['active', false, 'shift_not_started', 'previous', 'reassigned', 'absent'],
  [null, false, 'shift_without_guard', 'shift', 'guard_assigned', 'replaced'],
  ['active', true, 'shift_closed_early', 'previous', 'covered', 'closed_early'],
])(
  'reasignar con estado %s y cobertura %s resuelve solo el aviso correspondiente',
  async (status, covering, kind, subjectId, resolution, priorResult) => {
    const now = new Date('2030-05-10T22:30:00Z');
    const startsAt = new Date('2030-05-10T22:00:00Z');
    const endsAt = new Date('2030-05-11T06:00:00Z');
    const current = {
      id: 'previous',
      guardId: status ? 'previous-guard' : null,
      guard: status ? { status } : null,
      startsAt,
      endsAt,
    };
    const shift = {
      id: 'shift',
      companyId: 'company',
      siteId: 'site',
      status: covering ? 'closed' : status ? 'scheduled' : 'unassigned',
      closedEarly: covering,
      closeReason: covering ? 'Fin anticipado' : null,
      endsAt,
      assignments: [current],
      rounds: [],
      site: {
        company: { timezone: 'America/Argentina/Buenos_Aires' },
        connectivityType: 'with_signal',
        minutesToSignal: 0,
      },
    };
    const tx = {
      shiftAssignment: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn().mockResolvedValue({ id: 'replacement' }),
      },
      shift: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };
    const prisma = {
      tenantPrisma: {
        shift: { findFirst: jest.fn().mockResolvedValueOnce(shift).mockResolvedValueOnce(null) },
        user: { findFirst: jest.fn().mockResolvedValue({ id: 'new-guard' }) },
        $transaction: jest.fn((action: (transaction: typeof tx) => Promise<unknown>) => action(tx)),
      },
    };
    const resolve = jest.fn().mockResolvedValue(undefined),
      notifyUsers = jest.fn().mockResolvedValue(undefined);
    const service = new ShiftsService(
      prisma as unknown as PrismaService,
      {
        findOwnedOrThrow: jest.fn().mockResolvedValue(undefined),
      } as unknown as TenantResourceService,
      { now: () => now },
      { notifyUsers, notifySiteStaff: jest.fn() },
      { resolve, raise: jest.fn() },
      { emitToSite: jest.fn() },
    );
    await service.reassign(
      'shift',
      { guardId: 'new-guard' },
      { userId: 'admin', companyId: 'company', role: 'admin', status: 'active' },
    );
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolve).toHaveBeenCalledWith({ companyId: 'company', kind, subjectId, resolution });
    expect(tx.shiftAssignment.updateMany).toHaveBeenCalledWith({
      where: { id: 'previous', isCurrent: true, result: covering ? 'closed_early' : 'scheduled' },
      data: { isCurrent: false, active: false, result: priorResult },
    });
    expect(notifyUsers).toHaveBeenCalledTimes(status ? 2 : 1);
    if (status)
      expect(notifyUsers).toHaveBeenCalledWith(
        expect.objectContaining({ userIds: ['previous-guard'], kind: 'shift_reassigned_from_you' }),
      );
    expect(notifyUsers).toHaveBeenCalledWith(
      expect.objectContaining({ userIds: ['new-guard'], kind: 'shift_reassigned_to_you' }),
    );
  },
);

it('reasignar a mitad de una vuelta avisa cuántos minutos le quedan al reemplazo, sin bloquear', async () => {
  // Turno de 06:00 a 14:00 (UTC-3) con ronda horaria; el reemplazo entra a las 10:20.
  const shift = {
    id: 'shift',
    companyId: 'company',
    siteId: 'site',
    status: 'scheduled',
    closedEarly: false,
    closeReason: null,
    endsAt: new Date('2030-05-10T17:00:00Z'),
    assignments: [
      {
        id: 'previous',
        guardId: 'previous-guard',
        guard: { status: 'active' },
        startsAt: new Date('2030-05-10T09:00:00Z'),
      },
    ],
    rounds: [
      {
        round: {
          name: 'Perímetro',
          currentVersion: {
            windowStartLocal: '06:00',
            windowEndLocal: '14:00',
            frequencyMinutes: 60,
          },
        },
      },
    ],
    site: {
      company: { timezone: 'America/Argentina/Buenos_Aires' },
      connectivityType: 'with_signal',
      minutesToSignal: 0,
    },
  };
  const tx = {
    shiftAssignment: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      create: jest.fn().mockResolvedValue({ id: 'replacement' }),
    },
    shift: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
  };
  const service = new ShiftsService(
    {
      tenantPrisma: {
        shift: { findFirst: jest.fn().mockResolvedValueOnce(shift).mockResolvedValueOnce(null) },
        user: { findFirst: jest.fn().mockResolvedValue({ id: 'new-guard' }) },
        $transaction: jest.fn((action: (transaction: typeof tx) => Promise<unknown>) => action(tx)),
      },
    } as unknown as PrismaService,
    {
      findOwnedOrThrow: jest.fn().mockResolvedValue(undefined),
    } as unknown as TenantResourceService,
    { now: () => new Date('2030-05-10T13:00:00Z') },
    { notifyUsers: jest.fn().mockResolvedValue(undefined), notifySiteStaff: jest.fn() },
    { resolve: jest.fn().mockResolvedValue(undefined), raise: jest.fn() },
    { emitToSite: jest.fn() },
  );
  await expect(
    service.reassign(
      'shift',
      { guardId: 'new-guard', startsAt: '2030-05-10T13:20:00Z' },
      { userId: 'admin', companyId: 'company', role: 'admin', status: 'active' },
    ),
  ).resolves.toEqual({
    shiftId: 'shift',
    assignmentId: 'replacement',
    midWindow: { roundName: 'Perímetro', label: '10:00–11:00', minutesLeft: 40 },
  });
});

describe('audit shift list filters', () => {
  const now = new Date('2030-05-10T22:30:00Z');
  const findMany = jest.fn().mockResolvedValue([]);
  const count = jest.fn().mockResolvedValue(0);
  const service = new ShiftsService(
    { tenantPrisma: { shift: { findMany, count } } } as unknown as PrismaService,
    {} as TenantResourceService,
    { now: () => now },
    { notifyUsers: jest.fn(), notifySiteStaff: jest.fn() },
    { resolve: jest.fn(), raise: jest.fn() },
    { emitToSite: jest.fn() },
  );
  it('filters by state group (with derived uncovered), searches by word and paginates', async () => {
    const result = await service.list({
      estado: 'problema',
      q: 'ferre  díaz',
      orden: 'predio:asc',
      pagina: 3,
      porPagina: 10,
    });
    const byWord = (word: string) => {
      const search = { contains: word, mode: 'insensitive' };
      return {
        OR: [
          { site: { name: search } },
          {
            assignments: {
              some: {
                isCurrent: true,
                guard: { OR: [{ firstName: search }, { lastName: search }] },
              },
            },
          },
        ],
      };
    };
    const where = {
      AND: [
        {
          OR: [
            { status: { not: 'cancelled' } },
            { cancellationReason: null },
            { cancellationReason: { not: SCHEDULE_REGENERATION_REASON } },
          ],
        },
        {
          OR: [
            { status: { in: ['unassigned', 'uncovered', 'no_show'] } },
            {
              status: 'closed',
              closedEarly: true,
              endsAt: { gt: now },
              OR: [{ closeReason: null }, { closeReason: { not: 'baja del predio' } }],
            },
            { status: 'scheduled', endsAt: { lte: now } },
          ],
        },
        byWord('ferre'),
        byWord('díaz'),
      ],
    };
    expect(findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where,
        orderBy: [{ site: { name: 'asc' } }, { startsAt: 'desc' }],
        skip: 20,
        take: 10,
      }),
    );
    expect(count).toHaveBeenLastCalledWith({ where });
    expect(result).toEqual({ items: [], total: 0 });
  });
  it('reports a shift closed early and still in its slot as uncovered', () => {
    const endsAt = new Date(now.getTime() + 60_000);
    expect(
      effectiveShiftStatus(
        { status: 'closed', closedEarly: true, closeReason: 'Fin', endsAt },
        now,
      ),
    ).toBe('uncovered');
    expect(
      effectiveShiftStatus(
        { status: 'closed', closedEarly: true, closeReason: 'baja del predio', endsAt },
        now,
      ),
    ).toBe('closed');
    expect(
      effectiveShiftStatus(
        { status: 'closed', closedEarly: true, closeReason: null, endsAt: now },
        now,
      ),
    ).toBe('closed');
    expect(effectiveShiftStatus({ status: 'scheduled', endsAt: now }, now)).toBe('no_show');
    expect(effectiveShiftStatus({ status: 'scheduled', endsAt }, now)).toBe('scheduled');
  });
  it('includes current running assignments even after scheduled end', async () => {
    await service.mine({ userId: 'guard', companyId: 'company', role: 'guard', status: 'active' });
    expect((findMany.mock.lastCall as unknown[] | undefined)?.[0]).toMatchObject({
      where: {
        OR: [
          { status: 'in_progress' },
          { status: { in: ['scheduled', 'unassigned'] }, endsAt: { gte: now } },
        ],
        assignments: {
          some: {
            guardId: 'guard',
            isCurrent: true,
            active: true,
            startsAt: { lte: new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000) },
          },
        },
      },
    });
  });
});

describe('guard shifts in a date range', () => {
  const findMany = jest.fn();
  const service = new ShiftsService(
    { tenantPrisma: { shift: { findMany } } } as unknown as PrismaService,
    {} as TenantResourceService,
    { now: () => new Date('2030-05-10T12:00:00Z') },
    { notifyUsers: jest.fn(), notifySiteStaff: jest.fn() },
    { resolve: jest.fn(), raise: jest.fn() },
    { emitToSite: jest.fn() },
  );
  const guard = { userId: 'guard', companyId: 'company', role: 'guard', status: 'active' } as const;
  const win = (status: string, recordedCount: number, startsAt: string, endsAt?: string) => ({
    status,
    recordedCount,
    expectedCount: 4,
    startsAt: new Date(startsAt),
    endsAt: new Date(endsAt ?? new Date(Date.parse(startsAt) + 3_600_000).toISOString()),
  });
  const row = (id: string, started: boolean) => ({
    id,
    status: started ? 'closed' : 'scheduled',
    serviceDate: new Date('2030-05-09T00:00:00Z'),
    startsAt: new Date('2030-05-09T22:00:00Z'),
    endsAt: new Date('2030-05-10T06:00:00Z'),
    startedAt: started ? new Date('2030-05-09T22:03:00Z') : null,
    closedAt: started ? new Date('2030-05-10T06:01:00Z') : null,
    site: { id: 'site', name: 'Predio', company: { timezone: 'America/Argentina/Cordoba' } },
    rounds: [
      {
        roundVersionId: started ? 'v1' : null,
        round: { name: 'Perimetral', currentVersionId: 'v2' },
      },
    ],
    assignments: [
      { startsAt: new Date('2030-05-09T23:00:00Z'), endsAt: new Date('2030-05-10T06:00:00Z') },
    ],
    roundWindowStates: [
      win('complete', 4, '2030-05-09T23:00:00Z'),
      win('complete_late', 3, '2030-05-10T01:00:00Z'),
      win('not_done', 0, '2030-05-10T03:00:00Z'),
      // Del vigilador relevado, antes de la asignación: no cuenta.
      win('complete', 4, '2030-05-09T22:00:00Z', '2030-05-09T23:00:00Z'),
    ],
    _count: { incidents: 2 },
  });

  it('filters by service date and own assignment, and summarizes only started shifts', async () => {
    findMany.mockResolvedValueOnce([row('a', true), row('b', false)]);
    const page = await service.mineInRange(guard, { desde: '2030-05-01', hasta: '2030-05-31' });
    expect((findMany.mock.lastCall as unknown[] | undefined)?.[0]).toMatchObject({
      where: {
        serviceDate: { gte: new Date('2030-04-30'), lte: new Date('2030-05-31') },
        assignments: { some: { guardId: 'guard', isCurrent: true } },
        NOT: { status: 'cancelled', cancellationReason: SCHEDULE_REGENERATION_REASON },
      },
      take: 51,
    });
    expect(page.nextCursor).toBeNull();
    expect(page.items[0]).toEqual({
      id: 'a',
      status: 'closed',
      serviceDate: '2030-05-09',
      startsAt: '2030-05-09T23:00:00.000Z',
      endsAt: '2030-05-10T06:00:00.000Z',
      startedAt: '2030-05-09T22:03:00.000Z',
      closedAt: '2030-05-10T06:01:00.000Z',
      site: { id: 'site', name: 'Predio', timezone: 'America/Argentina/Cordoba' },
      rounds: [{ name: 'Perimetral', versionId: 'v1' }],
      summary: { windows: 3, windowsDone: 2, recorded: 7, expected: 12, incidents: 2 },
    });
    expect(page.items[1]?.summary).toBeNull();
    // Sin iniciar sigue la versión vigente de la ronda.
    expect(page.items[1]?.rounds).toEqual([{ name: 'Perimetral', versionId: 'v2' }]);
  });

  it('pages with a cursor after the last returned shift', async () => {
    findMany.mockResolvedValueOnce(Array.from({ length: 51 }, (_, i) => row(`s${i}`, false)));
    const page = await service.mineInRange(guard, {
      desde: '2030-01-01',
      hasta: '2030-12-31',
      cursor: 'prev',
    });
    expect((findMany.mock.lastCall as unknown[] | undefined)?.[0]).toMatchObject({
      cursor: { id: 'prev' },
      skip: 1,
    });
    expect(page.items).toHaveLength(50);
    expect(page.nextCursor).toBe('s49');
  });

  it('counts an overnight shift on the day it ends, but not one that ends before the range', async () => {
    const overnight = row('night', false); // 22:00 del 9 a 06:00 UTC del 10 (03:00 en Córdoba)
    const evening = {
      ...row('evening', false),
      assignments: [
        { startsAt: new Date('2030-05-09T18:00:00Z'), endsAt: new Date('2030-05-10T03:00:00Z') },
      ], // termina 00:00 del 10 en Córdoba: no toca el 10
    };
    findMany.mockResolvedValueOnce([overnight, evening]);
    const page = await service.mineInRange(guard, { desde: '2030-05-10', hasta: '2030-05-10' });
    expect(page.items.map((s) => s.id)).toEqual(['night']);
  });
});

describe('weekly shift board', () => {
  const shift = (overrides: Record<string, unknown>) => ({
    id: 'night',
    siteId: 'site-b',
    site: { name: 'Barrio' },
    status: 'scheduled',
    startsAt: new Date('2026-11-24T01:00:00Z'),
    endsAt: new Date('2026-11-24T09:00:00Z'),
    serviceDate: new Date('2026-11-23T00:00:00Z'),
    scheduleId: 'schedule',
    individuallyModified: false,
    assignments: [{ guard: { id: 'g1', firstName: 'Valentina', lastName: 'Castro' } }],
    rounds: [{ roundId: 'r', round: { name: 'Perimetral' } }],
    ...overrides,
  });
  const roundFindMany = jest.fn().mockResolvedValue([
    {
      id: 'r',
      currentVersion: { windowStartLocal: '22:00', windowEndLocal: '06:00', frequencyMinutes: 120 },
    },
  ]);
  const findMany = jest.fn().mockResolvedValue([
    shift({}),
    shift({
      id: 'early',
      status: 'closed',
      closedEarly: true,
      closeReason: 'Descompostura',
      startsAt: new Date('2026-11-26T01:00:00Z'),
      endsAt: new Date('2026-11-26T09:00:00Z'),
      serviceDate: new Date('2026-11-25T00:00:00Z'),
    }),
    shift({
      id: 'live',
      status: 'no_show',
      startsAt: new Date('2026-11-26T04:00:00Z'),
      endsAt: new Date('2026-11-26T12:00:00Z'),
      serviceDate: new Date('2026-11-26T00:00:00Z'),
    }),
    shift({
      id: 'gap',
      status: 'unassigned',
      startsAt: new Date('2026-11-30T01:00:00Z'),
      endsAt: new Date('2026-11-30T09:00:00Z'),
      serviceDate: new Date('2026-11-29T00:00:00Z'),
      scheduleId: null,
      assignments: [],
    }),
  ]);
  const service = new ShiftsService(
    {
      tenantPrisma: {
        company: {
          findUniqueOrThrow: jest.fn().mockResolvedValue({
            timezone: 'America/Argentina/Buenos_Aires',
          }),
        },
        shift: { findMany },
        round: { findMany: roundFindMany },
        user: { findFirst: jest.fn().mockResolvedValue({ id: 'g1', status: 'active' }) },
        site: {
          findMany: jest.fn().mockResolvedValue([
            { id: 'site-b', name: 'Barrio' },
            { id: 'site-a', name: 'Acopio' },
          ]),
        },
      },
    } as unknown as PrismaService,
    {} as TenantResourceService,
    // Jueves 26/11 a las 02:00 en Buenos Aires.
    { now: () => new Date('2026-11-26T05:00:00Z') },
    { notifyUsers: jest.fn(), notifySiteStaff: jest.fn() },
    { resolve: jest.fn(), raise: jest.fn() },
    { emitToSite: jest.fn() },
  );
  const user = { userId: 'u', companyId: 'company', role: 'admin', status: 'active' } as const;

  it('covers the last night of the week with the next Monday shift, outside the grid', async () => {
    const [night, early, live] = (await findMany.getMockImplementation()?.()) as unknown[];
    findMany.mockResolvedValueOnce([
      night,
      early,
      live,
      // Domingo de 22:00 a 00:00 y lunes siguiente de 00:00 a 06:00 (otra semana).
      shift({
        id: 'sunday',
        startsAt: new Date('2026-11-30T01:00:00Z'),
        endsAt: new Date('2026-11-30T03:00:00Z'),
        serviceDate: new Date('2026-11-29T00:00:00Z'),
      }),
      shift({
        id: 'monday',
        startsAt: new Date('2026-11-30T03:00:00Z'),
        endsAt: new Date('2026-11-30T09:00:00Z'),
        serviceDate: new Date('2026-11-30T00:00:00Z'),
      }),
    ]);
    const board = await service.board({}, user);
    const barrio = board.sites.find((site) => site.name === 'Barrio');
    expect(barrio?.days[6]?.map((item) => item.id)).toEqual(['sunday']);
    expect(barrio?.days.flat().map((item) => item.id)).not.toContain('monday');
    // Las vueltas del domingo que terminan el lunes las cubre el turno del lunes: siguen siendo 12.
    expect(board.summary).toMatchObject({ total: 4, windowsWithoutShift: 12 });
  });

  it('places a night shift on its start day, keeps empty sites and splits gaps by action', async () => {
    const board = await service.board({}, user);
    expect(board.today).toBe('2026-11-26');
    expect(board.days[0]).toBe('2026-11-23');
    expect(board.sites.map((site) => site.name)).toEqual(['Acopio', 'Barrio']);
    const [, barrio] = board.sites;
    if (!barrio) throw new Error('Falta el predio Barrio');
    expect(barrio.days[0]).toEqual([
      expect.objectContaining({
        id: 'night',
        origin: 'schedule',
        guard: { id: 'g1', name: 'Valentina Castro' },
        rounds: ['Perimetral'],
      }),
    ]);
    expect(barrio.days[6]).toEqual([
      expect.objectContaining({ id: 'gap', origin: 'manual', guard: null }),
    ]);
    // El nocturno del lunes terminó sin iniciarse: cuenta como no presentado aunque diga scheduled.
    // Ronda de 22:00 a 06:00 cada 120: de jueves a sábado a la noche no hay turno (3 × 4 vueltas).
    expect(board.summary).toEqual({
      total: 4,
      sites: 1,
      toAssign: 1,
      toCover: 1,
      noShows: 2,
      windowsWithoutShift: 12,
    });
    expect(roundFindMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: {
          siteId: { in: ['site-b', 'site-a'] },
          status: 'active',
          currentVersionId: { not: null },
        },
      }),
    );
    expect(barrio.days[2]).toEqual([expect.objectContaining({ id: 'early', status: 'uncovered' })]);
    expect((findMany.mock.lastCall as unknown[] | undefined)?.[0]).toMatchObject({
      where: {
        AND: expect.arrayContaining([
          {
            serviceDate: {
              // Un día más a cada lado, por los turnos nocturnos vecinos de R5.
              gte: new Date('2026-11-22T00:00:00.000Z'),
              lte: new Date('2026-11-30T00:00:00.000Z'),
            },
          },
        ]) as unknown,
      },
    });
  });

  it('does not count rounds without a shift when filtering by guard', async () => {
    roundFindMany.mockClear();
    const board = await service.board({ vigilador: 'g1' }, user);
    expect(board.summary.windowsWithoutShift).toBeNull();
    expect(roundFindMany).not.toHaveBeenCalled();
  });
});

describe('shift aligned with its rounds (R2)', () => {
  const service = new ShiftsService(
    {} as PrismaService,
    {} as TenantResourceService,
    { now: () => new Date('2030-05-01T00:00:00Z') },
    { notifyUsers: jest.fn(), notifySiteStaff: jest.fn() },
    { resolve: jest.fn(), raise: jest.fn() },
    { emitToSite: jest.fn() },
  );
  const version = { windowStartLocal: '06:00', windowEndLocal: '14:00', frequencyMinutes: 60 };
  const context = {
    site: { company: { timezone: 'America/Argentina/Buenos_Aires' } },
    guard: null,
    rounds: [{ id: 'r', name: 'Perímetro', currentVersion: version }],
  } as unknown as Parameters<ShiftsService['validatePrepared']>[1];
  // Hora local = UTC-3.
  const input = (from: string, to: string) => ({
    siteId: 's',
    guardId: null,
    startsAt: `2030-05-10T${from}:00-03:00`,
    endsAt: `2030-05-10T${to}:00-03:00`,
    roundIds: ['r'],
  });

  it('rejects a start inside a window, with the window and the borders to move it to', () => {
    expect(() => service.validatePrepared(input('06:30', '14:00'), context)).toThrow(
      expect.objectContaining({
        response: {
          code: 'SHIFT_MISALIGNED_WITH_ROUND',
          message: 'El turno corta la vuelta 06:00–07:00 de la ronda Perímetro',
          misaligned: [
            {
              roundId: 'r',
              roundName: 'Perímetro',
              border: 'start',
              label: '06:00–07:00',
              previousBorderUtc: '2030-05-10T09:00:00.000Z',
              nextBorderUtc: '2030-05-10T10:00:00.000Z',
            },
          ],
        },
      }) as Error,
    );
  });

  it('accepts aligned shifts and keeps NO_WINDOWS_IN_SHIFT first when there are no windows', () => {
    expect(service.validatePrepared(input('06:00', '14:00'), context)).toEqual({
      invitationPending: false,
    });
    expect(() => service.validatePrepared(input('15:30', '20:00'), context)).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({ code: 'NO_WINDOWS_IN_SHIFT' }) as unknown,
      }) as Error,
    );
  });
});

describe('ShiftsService ramas de consulta, reemplazo, cancelación y validación', () => {
  const NOW = new Date('2030-05-10T12:00:00Z');
  const TZ = 'America/Argentina/Buenos_Aires';
  const ADMIN = {
    userId: 'admin',
    companyId: 'company',
    role: 'admin',
    status: 'active',
  } as AuthenticatedUser;
  const SUPERVISOR = {
    userId: 'sup',
    companyId: 'company',
    role: 'supervisor',
    status: 'active',
  } as AuthenticatedUser;
  const shiftRow = (overrides: Record<string, unknown> = {}) => ({
    id: 'shift',
    companyId: 'company',
    siteId: 'site',
    status: 'scheduled',
    closedEarly: false,
    closeReason: null,
    startsAt: new Date('2030-05-10T13:00:00Z'),
    endsAt: new Date('2030-05-10T21:00:00Z'),
    assignments: [
      {
        id: 'previous',
        guardId: 'previous-guard',
        guard: { status: 'active' },
        startsAt: new Date('2030-05-10T13:00:00Z'),
        endsAt: new Date('2030-05-10T21:00:00Z'),
      },
    ],
    rounds: [],
    site: { company: { timezone: TZ }, connectivityType: 'with_signal', minutesToSignal: 0 },
    ...overrides,
  });

  function build() {
    const tx = {
      shiftAssignment: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn().mockResolvedValue({ id: 'replacement' }),
      },
      shift: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn().mockResolvedValue({ id: 'shift' }),
      },
    };
    const tenant = {
      shift: {
        findFirst: jest.fn().mockResolvedValue(shiftRow()),
        findUniqueOrThrow: jest
          .fn()
          .mockResolvedValue(shiftRow({ startsAt: new Date('2030-05-11T13:00:00Z') })),
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
      },
      shiftAssignment: { findFirst: jest.fn().mockResolvedValue(null) },
      siteSupervisor: { findFirst: jest.fn().mockResolvedValue(null) },
      user: {
        findFirst: jest.fn().mockResolvedValue({ id: 'new-guard' }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      site: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ status: 'active', supervisors: [], company: { timezone: TZ } }),
      },
      $transaction: jest.fn((action: (client: typeof tx) => Promise<unknown>) => action(tx)),
    };
    const notifications = {
      notifyUsers: jest.fn().mockResolvedValue(undefined),
      notifySiteStaff: jest.fn(),
    };
    const notices = { resolve: jest.fn().mockResolvedValue(undefined), raise: jest.fn() };
    const service = new ShiftsService(
      { tenantPrisma: tenant } as unknown as PrismaService,
      {
        findOwnedOrThrow: jest.fn().mockResolvedValue(undefined),
      } as unknown as TenantResourceService,
      { now: () => NOW },
      notifications,
      notices,
      { emitToSite: jest.fn() },
    );
    return { service, tenant, tx, notifications };
  }

  it('consultar un turno inexistente responde 404 para quien no es vigilador', async () => {
    const { service, tenant } = build();
    tenant.shift.findFirst.mockResolvedValueOnce(null);

    await expect(service.get('shift', ADMIN)).rejects.toThrow('Turno no encontrado');
  });

  it('un supervisor sin asignación al predio no ve el turno', async () => {
    const { service } = build();

    await expect(service.get('shift', SUPERVISOR)).rejects.toThrow('Turno no encontrado');
  });

  it('el reemplazo rechaza una hora de inicio ya pasada', async () => {
    const { service } = build();

    await expect(
      service.replacements('shift', '2030-05-10T11:00:00Z', ADMIN),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('el reemplazo excluye al vigilador asignado, y sin asignación no excluye a nadie', async () => {
    const { service, tenant } = build();

    await service.replacements('shift', '2030-05-10T12:30:00Z', ADMIN);
    expect(tenant.user.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: { not: 'previous-guard' } }) as unknown,
      }),
    );

    tenant.shift.findFirst.mockResolvedValueOnce(shiftRow({ assignments: [] }));
    await service.replacements('shift', undefined, ADMIN);
    expect(tenant.user.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: { not: undefined } }) as unknown,
      }),
    );
  });

  it('reasignar un turno que ya terminó responde conflicto', async () => {
    const { service, tenant } = build();
    tenant.shift.findFirst.mockResolvedValueOnce(
      shiftRow({
        startsAt: new Date('2030-05-10T09:00:00Z'),
        endsAt: new Date('2030-05-10T11:00:00Z'),
      }),
    );

    await expect(service.reassign('shift', { guardId: 'new-guard' }, ADMIN)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('reasignar con una hora de inicio ya pasada se rechaza', async () => {
    const { service } = build();

    await expect(
      service.reassign('shift', { guardId: 'new-guard', startsAt: '2030-05-10T11:00:00Z' }, ADMIN),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('reasignar un turno sin asignación vigente responde conflicto', async () => {
    const { service, tenant } = build();
    tenant.shift.findFirst.mockResolvedValueOnce(shiftRow({ assignments: [] }));

    await expect(service.reassign('shift', { guardId: 'new-guard' }, ADMIN)).rejects.toThrow(
      'no tiene una asignación vigente',
    );
  });

  it('si el nuevo vigilador ya tiene un turno superpuesto al confirmar, responde SHIFT_OVERLAP', async () => {
    const { service, tenant, tx } = build();
    tenant.shift.findFirst
      .mockResolvedValueOnce(shiftRow())
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'otro-turno' });
    tx.shift.updateMany.mockRejectedValueOnce(
      new Error(`violación de ${SHIFT_OVERLAP_CONSTRAINT}`),
    );

    await expect(service.reassign('shift', { guardId: 'new-guard' }, ADMIN)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'SHIFT_OVERLAP' }) as unknown,
    });
  });

  it('si el turno cambió de estado al confirmar, responde que el vigilador ya lo inició', async () => {
    const { service, tenant, tx } = build();
    tenant.shift.findFirst.mockResolvedValueOnce(shiftRow()).mockResolvedValueOnce(null);
    tx.shift.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(service.reassign('shift', { guardId: 'new-guard' }, ADMIN)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('un reemplazo en una ronda sin versión publicada no calcula la vuelta a mitad', async () => {
    const { service, tenant } = build();
    tenant.shift.findFirst
      .mockResolvedValueOnce(
        shiftRow({
          rounds: [{ roundId: 'r1', round: { name: 'Ronda', currentVersion: null } }],
        }),
      )
      .mockResolvedValueOnce(null);

    const result = await service.reassign('shift', { guardId: 'new-guard' }, ADMIN);

    expect(result).toEqual({ shiftId: 'shift', assignmentId: 'replacement' });
  });

  it('cancelar un turno sin vigilador asignado no avisa a nadie', async () => {
    const { service, notifications } = build();

    await service.cancel('shift', ADMIN);

    expect(notifications.notifyUsers).not.toHaveBeenCalled();
  });

  it('cancelar un turno cuyo vigilador ya lo inició responde que ya no se puede', async () => {
    const { service, tx } = build();
    tx.shiftAssignment.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(service.cancel('shift', ADMIN)).rejects.toBeInstanceOf(ConflictException);
  });

  it('listar por estado programado o finalizado y por vigilador y rango de fechas', async () => {
    const { service, tenant } = build();

    await service.list({
      pagina: 1,
      porPagina: 10,
      orden: 'inicio:asc',
      estado: 'programado',
      vigilador: 'previous-guard',
      desde: '2030-05-01T00:00:00Z',
      hasta: '2030-05-31T00:00:00Z',
    });
    await service.list({
      pagina: 1,
      porPagina: 10,
      orden: 'inicio:asc',
      estado: 'finalizado',
    });

    expect(tenant.user.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'previous-guard' }) as unknown,
      }),
    );
    expect(tenant.shift.findMany).toHaveBeenCalledTimes(2);
  });

  it('listar por un vigilador inexistente responde 404', async () => {
    const { service, tenant } = build();
    tenant.user.findFirst.mockResolvedValueOnce(null);

    await expect(
      service.list({ pagina: 1, porPagina: 10, orden: 'inicio:asc', vigilador: 'ghost' }),
    ).rejects.toThrow('Vigilador no encontrado');
  });

  it('crear un turno en un predio del que el supervisor no es responsable responde 404', async () => {
    const { service } = build();

    await expect(
      service.create(
        {
          siteId: 'site',
          startsAt: '2030-05-10T13:00:00Z',
          endsAt: '2030-05-10T21:00:00Z',
          roundIds: [],
        } as never,
        SUPERVISOR,
      ),
    ).rejects.toThrow('Predio no encontrado');
  });

  it('crear un turno con inicio pasado se rechaza antes de consultar el predio', async () => {
    const { service, tenant } = build();

    await expect(
      service.create(
        {
          siteId: 'site',
          startsAt: '2030-05-10T11:00:00Z',
          endsAt: '2030-05-10T21:00:00Z',
          roundIds: [],
        } as never,
        ADMIN,
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'SHIFT_START_IN_PAST' }) as unknown,
    });
    expect(tenant.site.findUnique).not.toHaveBeenCalled();
  });

  it('la validación previa rechaza un inicio pasado aunque llegue directo', () => {
    const { service } = build();

    expect(() =>
      service.validatePrepared(
        { startsAt: '2030-05-10T11:00:00Z', endsAt: '2030-05-10T21:00:00Z', roundIds: [] } as never,
        { site: { company: { timezone: TZ } }, guard: null, rounds: [] } as never,
      ),
    ).toThrow('El inicio no puede estar en el pasado');
  });

  it('una ronda sin versión no bloquea la validación si otra ronda sí tiene una ventana dentro del turno', () => {
    const { service } = build();
    const version = { windowStartLocal: '08:00', windowEndLocal: '16:00', frequencyMinutes: 120 };

    expect(
      service.validatePrepared(
        {
          startsAt: '2030-05-10T13:00:00Z',
          endsAt: '2030-05-10T21:00:00Z',
          roundIds: ['r1', 'r2'],
        } as never,
        {
          site: { company: { timezone: TZ } },
          guard: null,
          rounds: [
            { id: 'r1', name: 'Con versión', currentVersion: version },
            { id: 'r2', name: 'Sin versión', currentVersion: null },
          ],
        } as never,
      ),
    ).toEqual({ invitationPending: false });
  });
});

describe('ShiftsService ramas de listado con filtros y planilla por origen', () => {
  const now = new Date('2026-11-26T05:00:00Z');
  const user = { userId: 'u', companyId: 'company', role: 'admin', status: 'active' } as const;
  const notifications = { notifyUsers: jest.fn(), notifySiteStaff: jest.fn() };
  const realtime = { emitToSite: jest.fn() };
  const notices = { resolve: jest.fn(), raise: jest.fn() };
  const version = { windowStartLocal: '22:00', windowEndLocal: '06:00', frequencyMinutes: 120 };
  const row = (overrides: Record<string, unknown>) => ({
    id: 'shift',
    siteId: 'site-b',
    site: { name: 'Barrio', connectivityType: 'with_signal', minutesToSignal: 0 },
    status: 'scheduled',
    startsAt: new Date('2026-11-24T22:00:00Z'),
    endsAt: new Date('2026-11-25T06:00:00Z'),
    serviceDate: new Date('2026-11-24T00:00:00Z'),
    scheduleId: null,
    individuallyModified: false,
    assignments: [],
    rounds: [],
    ...overrides,
  });
  // Los mocks de este bloque se comparten entre tests: sin limpiarlos, cada test lee llamadas ajenas.
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('listado de auditoría', () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const count = jest.fn().mockResolvedValue(0);
    const findOwnedOrThrow = jest.fn().mockResolvedValue(undefined);
    const service = new ShiftsService(
      {
        tenantPrisma: {
          shift: { findMany, count },
          user: { findFirst: jest.fn().mockResolvedValue({ id: 'g1', status: 'active' }) },
        },
      } as unknown as PrismaService,
      { findOwnedOrThrow } as unknown as TenantResourceService,
      { now: () => now },
      notifications,
      notices,
      realtime,
    );

    // Cláusulas AND del where de la última consulta de turnos.
    const clausesOf = () =>
      (findMany.mock.calls.at(-1) as [{ where: { AND: Record<string, unknown>[] } }])[0].where.AND;
    const page = { pagina: 1, porPagina: 10, orden: 'inicio:asc' } as const;

    it('el estado finalizado excluye los turnos no cubiertos', async () => {
      await service.list({ ...page, estado: 'finalizado' });

      expect(clausesOf()).toContainEqual({
        AND: [
          { status: { in: ['closed', 'auto_closed'] } },
          {
            NOT: {
              status: 'closed',
              closedEarly: true,
              endsAt: { gt: now },
              OR: [{ closeReason: null }, { closeReason: { not: 'baja del predio' } }],
            },
          },
        ],
      });
    });

    it('el estado programado toma solo los turnos no iniciados que todavía no terminaron', async () => {
      await service.list({ ...page, estado: 'programado' });

      expect(clausesOf()).toContainEqual({
        AND: [{ status: { in: ['scheduled'] } }, { endsAt: { gt: now } }],
      });
    });

    it('filtra por predio validando que sea del usuario', async () => {
      await service.list({ ...page, predio: 'site-b' });

      expect(findOwnedOrThrow).toHaveBeenCalledWith('Site', 'site-b');
      expect(clausesOf()).toContainEqual({ siteId: 'site-b' });
    });

    it('filtra por vigilador con su asignación vigente', async () => {
      await service.list({ ...page, vigilador: 'g1' });

      expect(clausesOf()).toContainEqual({
        assignments: { some: { guardId: 'g1', isCurrent: true } },
      });
    });

    it('desde y hasta acotan el inicio de los turnos en ambos sentidos', async () => {
      await service.list({
        ...page,
        desde: '2026-11-20T00:00:00Z',
        hasta: '2026-11-30T00:00:00Z',
      });

      expect(clausesOf()).toContainEqual({
        startsAt: {
          gte: new Date('2026-11-20T00:00:00Z'),
          lte: new Date('2026-11-30T00:00:00Z'),
        },
      });
    });

    it('solo desde acota desde abajo y solo hasta acota desde arriba', async () => {
      await service.list({ ...page, desde: '2026-11-20T00:00:00Z' });
      expect(clausesOf()).toContainEqual({
        startsAt: { gte: new Date('2026-11-20T00:00:00Z') },
      });

      await service.list({ ...page, hasta: '2026-11-30T00:00:00Z' });
      expect(clausesOf()).toContainEqual({
        startsAt: { lte: new Date('2026-11-30T00:00:00Z') },
      });
    });

    it('sin fechas el listado no filtra por inicio', async () => {
      await service.list(page);

      expect(clausesOf().some((clause) => 'startsAt' in clause)).toBe(false);
    });
  });

  describe('planilla semanal', () => {
    const findMany = jest.fn().mockResolvedValue([
      row({ id: 'manual' }),
      row({
        id: 'modified',
        scheduleId: 'schedule',
        individuallyModified: true,
        startsAt: new Date('2026-11-25T01:00:00Z'),
        endsAt: new Date('2026-11-25T05:00:00Z'),
        serviceDate: new Date('2026-11-24T00:00:00Z'),
        assignments: [{ guard: { id: 'g1', firstName: 'Ana', lastName: 'Ruiz' } }],
      }),
      row({
        id: 'sin-senal',
        site: { name: 'Acopio', connectivityType: 'without_signal', minutesToSignal: 15 },
        siteId: 'site-a',
        startsAt: new Date('2026-11-26T01:00:00Z'),
        endsAt: new Date('2026-11-26T05:00:00Z'),
        serviceDate: new Date('2026-11-25T00:00:00Z'),
      }),
      row({
        id: 'cancelado',
        status: 'cancelled_by_suspension',
        startsAt: new Date('2026-11-27T01:00:00Z'),
        endsAt: new Date('2026-11-27T05:00:00Z'),
        serviceDate: new Date('2026-11-26T00:00:00Z'),
      }),
    ]);
    const roundFindMany = jest.fn().mockResolvedValue([
      { id: 'publicada', currentVersion: version },
      { id: 'sin-version', currentVersion: null },
    ]);
    const siteFindMany = jest.fn().mockResolvedValue([{ id: 'site-b', name: 'Barrio' }]);
    const findOwnedOrThrow = jest.fn().mockResolvedValue(undefined);
    const service = new ShiftsService(
      {
        tenantPrisma: {
          company: {
            findUniqueOrThrow: jest
              .fn()
              .mockResolvedValue({ timezone: 'America/Argentina/Buenos_Aires' }),
          },
          shift: { findMany },
          round: { findMany: roundFindMany },
          site: { findMany: siteFindMany },
        },
      } as unknown as PrismaService,
      {
        findOwnedOrThrow,
      } as unknown as TenantResourceService,
      { now: () => now },
      notifications,
      notices,
      realtime,
    );

    it('muestra el origen de cada turno y los minutos hasta la señal en predios sin señal', async () => {
      const board = await service.board({ semana: '2026-11-23' }, user);
      const cells = board.sites.flatMap((site) => site.days.flat());

      expect(cells).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 'manual', origin: 'manual' }),
          expect.objectContaining({ id: 'modified', origin: 'modified' }),
          expect.objectContaining({ id: 'sin-senal', minutesToSignal: 15 }),
        ]),
      );
      // El cancelado aparece en la grilla, pero no cuenta en el resumen.
      expect(cells).toHaveLength(4);
      expect(board.summary.total).toBe(3);
    });

    it('filtra la planilla por predio y valida que sea del usuario', async () => {
      await service.board({ semana: '2026-11-23', predio: 'site-b' }, user);

      expect(findOwnedOrThrow).toHaveBeenCalledWith('Site', 'site-b');
      expect(siteFindMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ id: 'site-b' }) as unknown }),
      );
      const { AND } = (findMany.mock.calls.at(-1) as [{ where: { AND: unknown[] } }])[0].where;
      expect(AND).toContainEqual({ siteId: 'site-b' });
    });

    it('una planilla sin turnos ni predios activos no cuenta ventanas faltantes', async () => {
      findMany.mockResolvedValueOnce([]);
      siteFindMany.mockResolvedValueOnce([]);

      const board = await service.board({ semana: '2026-11-23' }, user);

      expect(board.sites).toEqual([]);
      expect(board.summary.windowsWithoutShift).toBe(0);
      expect(roundFindMany).not.toHaveBeenCalled();
    });
  });
});
