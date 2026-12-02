import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import {
  DEFAULT_SPEEDS_KMH,
  defaultRouteInput,
  hasWindowInShift,
  misalignedBorders,
  roundRouteSchema,
  type GuardRoundVersion,
  previewWindows,
  validateRouteInput,
  type LngLat,
  type RoundRoute,
  type RouteInput,
  type RoundRoutePreviewInput,
  type RoundInput,
  type RoundRoutePreviewResponse,
  type ShiftsWithoutWindows,
  type ShiftsMisaligned,
  type SpeedProfile,
} from '@garita/shared';
import type { AuthenticatedUser } from '../auth/auth.types';
import { CLOCK, type Clock } from '../../common/clock';
import { PrismaService } from '../prisma/prisma.service';
import { TenantResourceService } from '../auth/tenant-resource.service';
import { RouteBuilder } from '../routing/route-builder';

/** Velocidad que se guarda en la versión: sin perfil, ninguna (se usa la del predio). */
function roundSpeed(input: RoundInput) {
  const profile = input.speedProfile ?? null;
  if (!profile) return { speedProfile: null, maxSpeedKmh: null };
  const kmh = profile === 'custom' ? input.maxSpeedKmh : DEFAULT_SPEEDS_KMH[profile];
  if (kmh == null)
    throw new BadRequestException('El perfil personalizado requiere indicar la velocidad');
  return { speedProfile: profile, maxSpeedKmh: kmh };
}

@Injectable()
export class RoundsService {
  private readonly logger = new Logger(RoundsService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly resources: TenantResourceService,
    private readonly routes: RouteBuilder,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /**
   * Versiones de ronda para el vigilador: las de sus turnos (la fijada al iniciar o la vigente de
   * una ronda programada) y la vigente de las rondas activas de los predios donde tiene turnos,
   * que son las que ve en Predios. Pedir otra devuelve menos elementos, nunca un error.
   * Con la cuenta suspendida, solo las fijadas en los turnos que siguen visibles.
   */
  async versionsForGuard(ids: string[], user: AuthenticatedUser): Promise<GuardRoundVersion[]> {
    const own = { some: { guardId: user.userId, isCurrent: true } };
    const where: Prisma.RoundVersionWhereInput = user.suspension
      ? { id: { in: ids }, shifts: { some: { shiftId: { in: user.suspension.shiftIds } } } }
      : {
          id: { in: ids },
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
        };
    const versions = await this.prisma.tenantPrisma.roundVersion.findMany({
      where,
      select: {
        id: true,
        frequencyMinutes: true,
        windowStartLocal: true,
        windowEndLocal: true,
        route: true,
        round: { select: { id: true, name: true } },
        checkpoints: {
          orderBy: { position: 'asc' },
          select: {
            checkpoint: {
              select: { id: true, name: true, latitude: true, longitude: true, isIndoor: true },
            },
          },
        },
      },
    });
    return versions.map(({ round, checkpoints, route, ...version }) => ({
      ...version,
      roundId: round.id,
      name: round.name,
      checkpoints: checkpoints.map(({ checkpoint: c }) => ({
        ...c,
        latitude: c.latitude.toNumber(),
        longitude: c.longitude.toNumber(),
      })),
      // Rondas previas o recorridos inválidos se dibujan rectos.
      route: roundRouteSchema.safeParse(route).data ?? null,
    }));
  }

  async list(siteId: string) {
    await this.resources.findOwnedOrThrow('Site', siteId);
    const rounds = await this.prisma.tenantPrisma.round.findMany({
      where: { siteId },
      include: {
        currentVersion: {
          include: { checkpoints: { orderBy: { position: 'asc' }, include: { checkpoint: true } } },
        },
        // Los programados no fijan versión (se fija al iniciar): siguen a la vigente al editar.
        _count: {
          select: {
            shifts: {
              where: this.upcomingShifts(),
            },
          },
        },
      },
      orderBy: { name: 'asc' },
    });
    return rounds.map(({ _count, ...round }) => ({ ...round, scheduledShifts: _count.shifts }));
  }

  async create(siteId: string, input: RoundInput, user: AuthenticatedUser) {
    const site = await this.resources.findOwnedOrThrow('Site', siteId);
    if (site.status !== 'active') throw new NotFoundException('Recurso no encontrado');
    const speed = roundSpeed(input);
    const points = await this.assertCheckpoints(siteId, input.checkpointIds);
    // Network call to the routing provider: never inside the transaction.
    const route = await this.buildRoute(siteId, input, points);
    try {
      // One transaction: a round left without currentVersion would block every shift using it.
      const { round, updated } = await this.prisma.tenantPrisma.$transaction(async (tx) => {
        const round = await tx.round.create({
          data: {
            companyId: user.companyId,
            siteId,
            name: input.name,
            versions: {
              create: {
                versionNumber: 1,
                frequencyMinutes: input.frequencyMinutes,
                windowStartLocal: input.windowStartLocal,
                windowEndLocal: input.windowEndLocal,
                graceMinutes: input.graceMinutes,
                route,
                ...speed,
                createdById: user.userId,
                checkpoints: {
                  create: input.checkpointIds.map((checkpointId, position) => ({
                    companyId: user.companyId,
                    checkpointId,
                    position,
                  })),
                },
              },
            },
          },
        });
        const version = await tx.roundVersion.findFirstOrThrow({
          where: { roundId: round.id, versionNumber: 1 },
        });
        const updated = await tx.round.update({
          where: { id: round.id },
          data: { currentVersionId: version.id },
        });
        return { round, updated };
      });
      this.logger.log({
        action: 'round.created',
        roundId: round.id,
        userId: user.userId,
        fallbackSections: fallbackSections(route),
      });
      return updated;
    } catch (error) {
      this.handleUnique(error);
    }
  }

  async update(id: string, input: RoundInput, user: AuthenticatedUser) {
    const round = await this.resources.findOwnedOrThrow('Round', id);
    const siteId = String(round.siteId);
    const speed = roundSpeed(input);
    const points = await this.assertCheckpoints(siteId, input.checkpointIds);
    if (!input.allowShiftsWithoutWindows || !input.allowMisalignedShifts)
      await this.assertShiftsStillFit(id, input);
    const route = await this.buildRoute(siteId, input, points);
    try {
      return await this.prisma.tenantPrisma.$transaction(async (tx) => {
        const latest = await tx.roundVersion.findFirstOrThrow({
          where: { roundId: id },
          orderBy: { versionNumber: 'desc' },
        });
        const version = await tx.roundVersion.create({
          data: {
            roundId: id,
            versionNumber: latest.versionNumber + 1,
            frequencyMinutes: input.frequencyMinutes,
            windowStartLocal: input.windowStartLocal,
            windowEndLocal: input.windowEndLocal,
            graceMinutes: input.graceMinutes,
            route,
            ...speed,
            createdById: user.userId,
            checkpoints: {
              create: input.checkpointIds.map((checkpointId, position) => ({
                companyId: user.companyId,
                checkpointId,
                position,
              })),
            },
          },
        });
        const updated = await tx.round.update({
          where: { id },
          data: { name: input.name, currentVersionId: version.id },
        });
        this.logger.log({
          action: 'round.updated',
          roundId: id,
          versionId: version.id,
          userId: user.userId,
          fallbackSections: fallbackSections(route),
        });
        return updated;
      });
    } catch (error) {
      this.handleUnique(error);
    }
  }

  /** Turnos que toman la versión vigente al iniciar: los alcanza la edición. */
  private upcomingShifts() {
    return {
      roundVersionId: null,
      // Un turno sin asignar que ya pasó queda así para siempre: no lo alcanza la edición.
      shift: {
        status: { in: ['scheduled', 'unassigned'] },
        endsAt: { gte: this.clock.now() },
      },
    } satisfies Prisma.ShiftRoundWhereInput;
  }

  /**
   * Avisa qué turnos perderían las ventanas de la ronda con la franja nueva y, después, cuáles
   * pasarían de estar alineados a cortar una ventana. Cada aviso se acepta con su propio flag: el
   * bloqueo total podría no tener salida (un turno se valida contra la versión vigente).
   */
  private async assertShiftsStillFit(id: string, input: RoundInput) {
    const items = await this.prisma.tenantPrisma.shiftRound.findMany({
      where: { roundId: id, ...this.upcomingShifts() },
      select: {
        round: { select: { currentVersion: true } },
        shift: {
          select: {
            startsAt: true,
            endsAt: true,
            site: { select: { company: { select: { timezone: true } } } },
          },
        },
      },
      orderBy: { shift: { startsAt: 'asc' } },
    });
    const first = items[0];
    const current = first?.round.currentVersion;
    if (!first || !current) return;
    const { timezone } = first.shift.site.company;
    const config = ({
      windowStartLocal,
      windowEndLocal,
      frequencyMinutes,
    }: typeof current | RoundInput) => ({
      windowStartLocal,
      windowEndLocal,
      frequencyMinutes,
      timezone,
    });
    const before = config(current);
    const after = config(input);
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    // shortcut: mismo horario local y duración dan el mismo resultado; si la zona tuviera cambio de hora, calcular por día.
    // Los dos efectos son independientes: un turno puede perder ventanas y además quedar cortando una.
    const known = new Map<string, { lost: boolean; misaligned: boolean }>();
    const shifts = items.map(({ shift }) => {
      const value = { startsAt: shift.startsAt.toISOString(), endsAt: shift.endsAt.toISOString() };
      const key = `${shift.startsAt.toLocaleTimeString('en-GB', { timeZone: timezone })}|${String(shift.endsAt.getTime() - shift.startsAt.getTime())}`;
      let effect = known.get(key);
      if (!effect) {
        effect = {
          lost: hasWindowInShift(before, value) && !hasWindowInShift(after, value),
          // Solo los que pasan de alineados a desalineados: no se castiga a los que ya lo estaban.
          misaligned:
            !misalignedBorders(before, value).length && misalignedBorders(after, value).length > 0,
        };
        known.set(key, effect);
      }
      return { ...value, effect };
    });
    const affected = (effect: 'lost' | 'misaligned') => {
      const found = shifts.filter((shift) => shift.effect[effect]);
      return {
        timezone,
        total: found.length,
        shifts: found.slice(0, 5).map(({ startsAt, endsAt }) => ({ startsAt, endsAt })),
      };
    };
    const lost = affected('lost');
    if (lost.total && !input.allowShiftsWithoutWindows)
      throw new UnprocessableEntityException({
        code: 'SHIFTS_WITHOUT_WINDOWS',
        message: 'Hay turnos programados que quedarían sin ventanas de esta ronda',
        ...lost,
      } satisfies ShiftsWithoutWindows);
    const misaligned = affected('misaligned');
    if (misaligned.total && !input.allowMisalignedShifts)
      throw new UnprocessableEntityException({
        code: 'SHIFTS_MISALIGNED',
        message: 'Hay turnos programados que quedarían cortando una vuelta de esta ronda',
        ...misaligned,
      } satisfies ShiftsMisaligned);
  }

  async deactivate(id: string, user: AuthenticatedUser) {
    await this.resources.findOwnedOrThrow('Round', id);
    const result = await this.prisma.tenantPrisma.round.update({
      where: { id },
      data: { status: 'inactive' },
    });
    this.logger.log({ action: 'round.deactivated', roundId: id, userId: user.userId });
    return result;
  }

  preview(input: Omit<RoundInput, 'name' | 'checkpointIds'>) {
    return { windows: previewWindows(input) };
  }

  /** "Calcular recorrido": la ronda completa con sus fallas, sin guardar nada. */
  async previewRoute(input: RoundRoutePreviewInput): Promise<RoundRoutePreviewResponse> {
    await this.resources.findOwnedOrThrow('Site', input.siteId);
    const points = await this.assertCheckpoints(input.siteId, input.checkpointIds);
    return this.computeRoute(input.siteId, input.route, points, input.speedProfile);
  }

  /** Checks the points and returns their location in the round's order. */
  private async assertCheckpoints(siteId: string, ids: string[]): Promise<LngLat[]> {
    const checkpoints = await this.prisma.tenantPrisma.checkpoint.findMany({
      where: { id: { in: ids }, siteId, status: 'active' },
      select: { id: true, latitude: true, longitude: true },
    });
    const byId = new Map(
      checkpoints.map((c) => [c.id, [Number(c.longitude), Number(c.latitude)] as LngLat]),
    );
    const points: LngLat[] = [];
    for (const id of ids) {
      const point = byId.get(id);
      if (!point) throw new NotFoundException('Uno o más puntos no están activos en este predio');
      points.push(point);
    }
    return points;
  }

  private async siteRouting(siteId: string) {
    const site = await this.prisma.tenantPrisma.site.findFirstOrThrow({
      where: { id: siteId },
      select: { latitude: true, longitude: true, maxSpeedProfile: true },
    });
    const location: LngLat = [Number(site.longitude), Number(site.latitude)];
    return { location, profile: site.maxSpeedProfile };
  }

  /**
   * Recorrido a guardar. Si el supervisor lo armó y alguna sección no se pudo calcular, no se
   * guarda nada hasta que acepte dejarlas rectas (allowStraight). Sin recorrido (panel anterior
   * o backfill) no hay a quién preguntarle: se guarda recto.
   */
  private async buildRoute(siteId: string, input: RoundInput, points: LngLat[]) {
    const { route, failures } = await this.computeRoute(
      siteId,
      input.route ?? defaultRouteInput(points.length),
      points,
      input.speedProfile,
    );
    if (input.route && failures.length > 0 && !input.allowStraight)
      throw new UnprocessableEntityException({
        message: 'No se pudo calcular el recorrido por calles en algunos tramos.',
        failures,
      });
    return route;
  }

  private async computeRoute(
    siteId: string,
    input: RouteInput,
    points: LngLat[],
    profile?: SpeedProfile | null,
  ) {
    const site = await this.siteRouting(siteId);
    const issues = validateRouteInput(input, points, site.location);
    if (issues.length > 0)
      throw new BadRequestException(
        issues.map((issue) => ({ ...issue, path: ['route', ...issue.path] })),
      );
    return this.routes.build(input, points, profile ?? site.profile);
  }

  private handleUnique(error: unknown): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
      throw new ConflictException('Ya existe una ronda con ese nombre en el predio');
    throw error;
  }
}

function fallbackSections(route: RoundRoute): number {
  return route.legs.flatMap((leg) => leg.sections).filter((section) => section.fallback).length;
}
