import { BadRequestException } from '@nestjs/common';
import { defaultRouteInput } from '@garita/shared';
import { Prisma } from '../../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import type { TenantResourceService } from '../auth/tenant-resource.service';
import type { RouteBuilder } from '../routing/route-builder';
import { RoundsService } from './rounds.service';

describe('round versions for the guard', () => {
  const findMany = jest.fn();
  const service = new RoundsService(
    { tenantPrisma: { roundVersion: { findMany } } } as unknown as PrismaService,
    {} as TenantResourceService,
    {} as RouteBuilder,
    { now: () => new Date() },
  );
  const guard = { userId: 'guard', companyId: 'company', role: 'guard', status: 'active' } as const;
  const checkpoint = (id: string, lat: string) => ({
    checkpoint: {
      id,
      name: `Punto ${id}`,
      latitude: new Prisma.Decimal(lat),
      longitude: new Prisma.Decimal('-64.1'),
      isIndoor: false,
    },
  });

  it('only reads versions of the guard shifts and maps points in route order', async () => {
    findMany.mockResolvedValueOnce([
      {
        id: 'v3',
        frequencyMinutes: 60,
        windowStartLocal: '22:00',
        windowEndLocal: '06:00',
        route: { invalid: true },
        round: { id: 'r1', name: 'Perimetral' },
        checkpoints: [checkpoint('a', '-31.4'), checkpoint('b', '-31.5')],
      },
    ]);
    const versions = await service.versionsForGuard(['v3', 'other'], guard);
    const own = { some: { guardId: 'guard', isCurrent: true } };
    expect((findMany.mock.lastCall as unknown[] | undefined)?.[0]).toMatchObject({
      where: {
        id: { in: ['v3', 'other'] },
        OR: [
          { shifts: { some: { shift: { assignments: own } } } },
          { currentFor: { shifts: { some: { shift: { assignments: own } } } } },
          {
            currentFor: {
              status: 'active',
              site: { status: 'active', shifts: { some: { assignments: own } } },
            },
          },
        ],
      },
    });
    expect(versions).toEqual([
      {
        id: 'v3',
        roundId: 'r1',
        name: 'Perimetral',
        frequencyMinutes: 60,
        windowStartLocal: '22:00',
        windowEndLocal: '06:00',
        checkpoints: [
          { id: 'a', name: 'Punto a', latitude: -31.4, longitude: -64.1, isIndoor: false },
          { id: 'b', name: 'Punto b', latitude: -31.5, longitude: -64.1, isIndoor: false },
        ],
        route: null,
      },
    ]);
  });

  it('with a suspended account only reads versions pinned to the still visible shifts', async () => {
    findMany.mockResolvedValueOnce([]);
    await service.versionsForGuard(['v3'], {
      ...guard,
      suspension: { shiftIds: ['running'], panicIds: [] },
    });
    expect((findMany.mock.lastCall as unknown[] | undefined)?.[0]).toMatchObject({
      where: { id: { in: ['v3'] }, shifts: { some: { shiftId: { in: ['running'] } } } },
    });
  });
});

describe('round speed', () => {
  const versionCreate = jest.fn().mockResolvedValue({ id: 'v2' });
  const roundCreate = jest.fn().mockResolvedValue({ id: 'r1' });
  const tx = {
    roundVersion: {
      findFirstOrThrow: jest.fn().mockResolvedValue({ id: 'v1', versionNumber: 1 }),
      create: versionCreate,
    },
    round: { create: roundCreate, update: jest.fn().mockResolvedValue({ id: 'r1' }) },
  };
  const point = (id: string) => ({
    id,
    latitude: new Prisma.Decimal('-31.4'),
    longitude: new Prisma.Decimal('-64.1'),
  });
  const shiftRounds = jest.fn().mockResolvedValue([]);
  const tenantPrisma = {
    shiftRound: { findMany: shiftRounds },
    checkpoint: { findMany: jest.fn().mockResolvedValue([point('p1'), point('p2')]) },
    site: {
      findFirstOrThrow: jest.fn().mockResolvedValue({
        latitude: new Prisma.Decimal('-31.4'),
        longitude: new Prisma.Decimal('-64.1'),
        maxSpeedProfile: 'walking',
      }),
    },
    $transaction: (run: (client: typeof tx) => Promise<unknown>) => run(tx),
  };
  const build = jest.fn().mockResolvedValue({ route: { closed: true, legs: [] }, failures: [] });
  const service = new RoundsService(
    { tenantPrisma } as unknown as PrismaService,
    {
      findOwnedOrThrow: jest.fn().mockResolvedValue({ siteId: 's1', status: 'active' }),
    } as unknown as TenantResourceService,
    { build } as unknown as RouteBuilder,
    { now: () => new Date() },
  );
  const user = { userId: 'u', companyId: 'c', role: 'admin', status: 'active' } as const;
  const input = {
    name: 'Perímetro',
    checkpointIds: ['p1'],
    frequencyMinutes: 120,
    windowStartLocal: '22:00',
    windowEndLocal: '06:00',
    graceMinutes: 15,
  };

  it('saves the round speed in the new version and routes with its profile', async () => {
    await service.update('r1', { ...input, speedProfile: 'vehicle' }, user);
    expect(build).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), 'vehicle');
    expect(versionCreate).toHaveBeenLastCalledWith({
      data: expect.objectContaining({ speedProfile: 'vehicle', maxSpeedKmh: 60 }) as unknown,
    });

    // Sin velocidad propia: nada en la versión y el recorrido con el perfil del predio.
    await service.update('r1', input, user);
    expect(build).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), 'walking');
    expect(versionCreate).toHaveBeenLastCalledWith({
      data: expect.objectContaining({ speedProfile: null, maxSpeedKmh: null }) as unknown,
    });
  });

  it('a custom speed keeps its km/h; without them it fails before routing', async () => {
    await service.update('r1', { ...input, speedProfile: 'custom', maxSpeedKmh: 40 }, user);
    expect(versionCreate).toHaveBeenLastCalledWith({
      data: expect.objectContaining({ speedProfile: 'custom', maxSpeedKmh: 40 }) as unknown,
    });
    build.mockClear();
    await expect(
      service.update('r1', { ...input, speedProfile: 'custom', maxSpeedKmh: null }, user),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(build).not.toHaveBeenCalled();
  });

  it('warns before leaving scheduled shifts without windows, and saves once accepted', async () => {
    const scheduled = (startsAt: string, endsAt: string) => ({
      round: { currentVersion: input },
      shift: {
        startsAt: new Date(startsAt),
        endsAt: new Date(endsAt),
        site: { company: { timezone: 'America/Argentina/Buenos_Aires' } },
      },
    });
    shiftRounds.mockResolvedValue([
      // Noche (pierde las ventanas) y tarde (tampoco las tenía antes: no se avisa).
      scheduled('2026-12-02T01:00:00Z', '2026-12-02T09:00:00Z'),
      scheduled('2026-12-02T17:00:00Z', '2026-12-02T18:00:00Z'),
    ]);
    const day = { ...input, windowStartLocal: '08:00', windowEndLocal: '12:00' };
    build.mockClear();
    await expect(service.update('r1', day, user)).rejects.toMatchObject({
      response: {
        code: 'SHIFTS_WITHOUT_WINDOWS',
        total: 1,
        shifts: [{ startsAt: '2026-12-02T01:00:00.000Z', endsAt: '2026-12-02T09:00:00.000Z' }],
      },
    });
    expect(build).not.toHaveBeenCalled();
    await service.update('r1', { ...day, allowShiftsWithoutWindows: true }, user);
    // Sin tocar la franja no se avisa nada.
    await service.update('r1', { ...input, name: 'Otro nombre' }, user);
    expect(build).toHaveBeenCalledTimes(2);
    shiftRounds.mockResolvedValue([]);
  });

  it('warns before leaving aligned shifts cutting a window, and saves once accepted', async () => {
    const scheduled = (startsAt: string, endsAt: string) => ({
      round: { currentVersion: input },
      shift: {
        startsAt: new Date(startsAt),
        endsAt: new Date(endsAt),
        site: { company: { timezone: 'America/Argentina/Buenos_Aires' } },
      },
    });
    // De 22:00 a 06:00: hoy alineado; con la franja de 23:00 a 07:00 cortaría la vuelta 05:00–07:00.
    shiftRounds.mockResolvedValue([scheduled('2026-12-02T01:00:00Z', '2026-12-02T09:00:00Z')]);
    const later = { ...input, windowStartLocal: '23:00', windowEndLocal: '07:00' };
    build.mockClear();
    await expect(service.update('r1', later, user)).rejects.toMatchObject({
      response: { code: 'SHIFTS_MISALIGNED', total: 1 },
    });
    expect(build).not.toHaveBeenCalled();
    // Aceptar que queden sin ventanas no alcanza: es otro aviso.
    await expect(
      service.update('r1', { ...later, allowShiftsWithoutWindows: true }, user),
    ).rejects.toMatchObject({ response: { code: 'SHIFTS_MISALIGNED' } });
    await service.update('r1', { ...later, allowMisalignedShifts: true }, user);
    expect(build).toHaveBeenCalledTimes(1);
    shiftRounds.mockResolvedValue([]);
  });

  it('also warns about the cut window when the same shift loses its windows', async () => {
    // De 22:00 a 00:00: con la franja de 23:00 a 07:00 pierde la vuelta y su fin corta la 23:00–01:00.
    shiftRounds.mockResolvedValue([
      {
        round: { currentVersion: input },
        shift: {
          startsAt: new Date('2026-12-02T01:00:00Z'),
          endsAt: new Date('2026-12-02T03:00:00Z'),
          site: { company: { timezone: 'America/Argentina/Buenos_Aires' } },
        },
      },
    ]);
    const later = { ...input, windowStartLocal: '23:00', windowEndLocal: '07:00' };
    await expect(service.update('r1', later, user)).rejects.toMatchObject({
      response: { code: 'SHIFTS_WITHOUT_WINDOWS', total: 1 },
    });
    await expect(
      service.update('r1', { ...later, allowShiftsWithoutWindows: true }, user),
    ).rejects.toMatchObject({ response: { code: 'SHIFTS_MISALIGNED', total: 1 } });
    shiftRounds.mockResolvedValue([]);
  });

  it('creates the first version with the speed and previews with the round profile', async () => {
    await service.create('s1', { ...input, speedProfile: 'bicycle' }, user);
    expect(roundCreate).toHaveBeenLastCalledWith({
      data: expect.objectContaining({
        versions: {
          create: expect.objectContaining({ speedProfile: 'bicycle', maxSpeedKmh: 25 }) as unknown,
        },
      }) as unknown,
    });
    await service.previewRoute({
      siteId: 's1',
      checkpointIds: ['p1', 'p2'],
      route: defaultRouteInput(2),
      speedProfile: 'vehicle',
    });
    expect(build).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), 'vehicle');
  });
});

describe('round list', () => {
  it('only counts scheduled shifts that have not ended yet', async () => {
    const findMany = jest.fn().mockResolvedValue([{ id: 'r1', _count: { shifts: 2 } }]);
    const now = new Date('2026-11-26T12:00:00.000Z');
    const service = new RoundsService(
      { tenantPrisma: { round: { findMany } } } as unknown as PrismaService,
      { findOwnedOrThrow: jest.fn() } as unknown as TenantResourceService,
      {} as RouteBuilder,
      { now: () => now },
    );
    await expect(service.list('s1')).resolves.toEqual([{ id: 'r1', scheduledShifts: 2 }]);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          _count: {
            select: {
              shifts: {
                where: {
                  roundVersionId: null,
                  shift: { status: { in: ['scheduled', 'unassigned'] }, endsAt: { gte: now } },
                },
              },
            },
          },
        }) as unknown,
      }),
    );
  });
});
