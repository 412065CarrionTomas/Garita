import { ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  localDateTimeToUtc,
  type ResolvePanicAlertRequest,
  type panicAlertsQuerySchema,
} from '@garita/shared';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock';
import { REALTIME_PORT, type RealtimePort } from '../../common/ports/realtime.port';
import type { Prisma } from '../../generated/prisma/client';
import type { AuthenticatedUser } from '../auth/auth.types';
import { suspendedVisiblePanicWhere } from '../auth/account-suspension.policy';
import { TenantResourceService } from '../auth/tenant-resource.service';
import { PrismaService } from '../prisma/prisma.service';

const summaryInclude = {
  site: { select: { id: true, name: true } },
  guard: { select: { firstName: true, lastName: true, phone: true } },
  confirmedBy: { select: { id: true, firstName: true, lastName: true } },
} satisfies Prisma.PanicAlertInclude;
type Summary = Prisma.PanicAlertGetPayload<{ include: typeof summaryInclude }>;
const person = (user: { id: string; firstName: string; lastName: string } | null) =>
  user ? { id: user.id, name: `${user.firstName} ${user.lastName}` } : null;

@Injectable()
export class PanicAttentionService {
  private readonly logger = new Logger(PanicAttentionService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly resources: TenantResourceService,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(REALTIME_PORT) private readonly realtime: RealtimePort,
  ) {}

  async list(filters: z.infer<typeof panicAlertsQuerySchema>, user: AuthenticatedUser) {
    const visible = suspendedVisiblePanicWhere(user);
    const where: Prisma.PanicAlertWhereInput = {
      ...visible,
      ...(filters.estado
        ? { status: filters.estado === 'open' ? { not: 'resolved' } : filters.estado }
        : {}),
      ...(filters.predio ? { siteId: filters.predio } : {}),
      ...(filters.vigilador ? { guardId: filters.vigilador } : {}),
      ...(filters.desde || filters.hasta
        ? { triggeredAt: await this.dayRange(filters.desde, filters.hasta, user) }
        : {}),
    };
    const [items, total, activeCount, openCount] = await Promise.all([
      this.prisma.tenantPrisma.panicAlert.findMany({
        where,
        include: summaryInclude,
        // Primero lo que hay que atender: activas, confirmadas y resueltas (el orden del enum).
        orderBy: [{ status: 'asc' }, { receivedAt: 'desc' }, { id: 'desc' }],
        skip: (filters.pagina - 1) * filters.porPagina,
        take: filters.porPagina,
      }),
      this.prisma.tenantPrisma.panicAlert.count({ where }),
      this.prisma.tenantPrisma.panicAlert.count({ where: { ...visible, status: 'active' } }),
      this.prisma.tenantPrisma.panicAlert.count({
        where: { ...visible, status: { not: 'resolved' } },
      }),
    ]);
    return {
      items: items.map((row) => this.summary(row)),
      total,
      activeCount,
      openCount,
      page: filters.pagina,
      pageSize: filters.porPagina,
    };
  }

  /** Días de calendario (los dos incluidos) en la zona de la empresa. */
  private async dayRange(
    desde: string | undefined,
    hasta: string | undefined,
    user: AuthenticatedUser,
  ) {
    const company = await this.prisma.tenantPrisma.company.findUniqueOrThrow({
      where: { id: user.companyId },
      select: { timezone: true },
    });
    return {
      ...(desde ? { gte: localDateTimeToUtc(desde, 0, company.timezone) } : {}),
      ...(hasta ? { lt: localDateTimeToUtc(hasta, 1440, company.timezone) } : {}),
    };
  }

  async detail(id: string) {
    await this.resources.findOwnedOrThrow('PanicAlert', id);
    const row = await this.prisma.tenantPrisma.panicAlert.findUnique({
      where: { id },
      include: {
        ...summaryInclude,
        company: { select: { timezone: true } },
        resolvedBy: { select: { id: true, firstName: true, lastName: true } },
        smsDeliveries: {
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: { id: true, userId: true, reason: true, status: true, createdAt: true },
        },
      },
    });
    if (!row) throw new NotFoundException('Alerta no encontrada');
    return {
      ...this.summary(row),
      timezone: row.company.timezone,
      latitude: row.latitude === null ? null : Number(row.latitude),
      longitude: row.longitude === null ? null : Number(row.longitude),
      accuracyMeters: row.accuracyMeters === null ? null : Number(row.accuracyMeters),
      resolvedBy: person(row.resolvedBy),
      resolutionComment: row.resolutionComment,
      smsDeliveries: row.smsDeliveries.map((delivery) => ({
        ...delivery,
        createdAt: delivery.createdAt.toISOString(),
      })),
    };
  }

  async confirm(id: string, user: AuthenticatedUser) {
    return this.transition(id, user);
  }

  async resolve(id: string, user: AuthenticatedUser, input: ResolvePanicAlertRequest) {
    return this.transition(id, user, input);
  }

  private async transition(
    id: string,
    user: AuthenticatedUser,
    resolution?: ResolvePanicAlertRequest,
  ) {
    await this.resources.findOwnedOrThrow('PanicAlert', id);
    const now = this.clock.now();
    const type = resolution ? 'resolved' : 'confirmed';
    await this.prisma.tenantPrisma.$transaction(async (tx) => {
      const result = await tx.panicAlert.updateMany({
        where: { id, status: resolution ? 'confirmed' : 'active' },
        data: resolution
          ? {
              status: 'resolved',
              resolvedAt: now,
              resolvedById: user.userId,
              outcome: resolution.outcome,
              resolutionComment: resolution.comment,
            }
          : { status: 'confirmed', confirmedAt: now, confirmedById: user.userId },
      });
      if (!result.count)
        throw new ConflictException(
          resolution
            ? 'Primero confirmá la alerta; solo se puede resolver una alerta confirmada'
            : 'La alerta ya fue confirmada o resuelta',
        );
      await tx.panicAlertEvent.create({
        data: { alertId: id, type, occurredAt: now, data: { userId: user.userId } },
      });
    });
    const alert = await this.detail(id);
    this.realtime.emitToSite(user.companyId, alert.site.id, 'panico.actualizado', {
      alertId: id,
      siteId: alert.site.id,
    });
    this.logger.log({ event: `panic.${type}`, alertId: id, userId: user.userId, occurredAt: now });
    return alert;
  }

  private summary(row: Summary) {
    return {
      id: row.id,
      status: row.status,
      channel: row.channel,
      authenticated: !row.unverified,
      phoneMismatch: row.phoneMismatch,
      triggeredAt: row.triggeredAt.toISOString(),
      receivedAt: row.receivedAt.toISOString(),
      confirmedAt: row.confirmedAt?.toISOString() ?? null,
      confirmedBy: person(row.confirmedBy),
      escalatedAt: row.escalatedAt?.toISOString() ?? null,
      resolvedAt: row.resolvedAt?.toISOString() ?? null,
      outcome: row.outcome,
      site: row.site,
      guard: { name: `${row.guard.firstName} ${row.guard.lastName}`, phone: row.guard.phone },
    };
  }
}
