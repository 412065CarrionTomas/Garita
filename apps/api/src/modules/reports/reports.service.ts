import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  complianceOwner,
  computeCompliance,
  computeSiteDayGrid,
  localReportDay,
  type ComplianceWindow,
  type ReportDetailQuery,
  type ReportQuery,
  type SiteDayGridQuery,
} from '@garita/shared';
import { PrismaService } from '../prisma/prisma.service';
import { ReportScopeService, type ReportScope } from './incident-reports-scope.service';
import type { AuthenticatedUser } from '../auth/auth.types';
import { CLOCK, type Clock } from '../../common/clock';

@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scopes: ReportScopeService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  private async windows(scope: ReportScope) {
    const rows = await this.prisma.tenantPrisma.roundWindowState.findMany({
      where: {
        startsAt: scope.dateRange,
        shift: {
          siteId: { in: scope.siteIds },
          status: { notIn: ['cancelled', 'cancelled_by_suspension'] },
        },
      },
      select: {
        id: true,
        shiftId: true,
        status: true,
        severityLevel: true,
        startsAt: true,
        endsAt: true,
        round: { select: { name: true } },
      },
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
    });
    // Cargar la historia una vez por turno evita repetirla en cada ventana del mes.
    const shifts = await this.prisma.tenantPrisma.shift.findMany({
      where: { id: { in: [...new Set(rows.map((row) => row.shiftId))] } },
      select: {
        id: true,
        status: true,
        site: { select: { id: true, name: true } },
        assignments: {
          select: {
            id: true,
            startsAt: true,
            result: true,
            guard: { select: { id: true, firstName: true, lastName: true, status: true } },
          },
        },
      },
    });
    const byShift = new Map(
      shifts.map((shift) => [
        shift.id,
        {
          ...shift,
          assignments: shift.assignments.map((assignment) => ({
            id: assignment.id,
            startsAt: assignment.startsAt.toISOString(),
            result: assignment.result,
            guard: assignment.guard
              ? {
                  id: assignment.guard.id,
                  name: `${assignment.guard.firstName} ${assignment.guard.lastName}`,
                  status: assignment.guard.status,
                }
              : null,
          })),
        },
      ]),
    );
    return rows.map((row) => {
      const shift = byShift.get(row.shiftId);
      if (!shift) throw new NotFoundException('Turno no encontrado');
      return {
        id: row.id,
        shiftId: row.shiftId,
        roundName: row.round.name,
        status: row.status,
        severityLevel: row.severityLevel,
        startsAt: row.startsAt.toISOString(),
        endsAt: row.endsAt.toISOString(),
        shiftStatus: shift.status,
        site: shift.site,
        assignments: shift.assignments,
      };
    });
  }

  private matchesGuard(window: ComplianceWindow, guardId?: string) {
    if (!guardId) return true;
    return (complianceOwner(window)?.id ?? 'unassigned') === guardId;
  }

  report(input: ReportQuery, user: AuthenticatedUser) {
    return this.scopes.measured('rounds', input, user, async (scope) => {
      const windows = await this.windows(scope);
      const guards = new Map(
        windows.flatMap((window) =>
          window.assignments.flatMap((assignment) =>
            assignment.guard
              ? [
                  [
                    assignment.guard.id,
                    {
                      id: assignment.guard.id,
                      name: `${assignment.guard.name}${assignment.guard.status !== 'active' ? ' (desactivado)' : ''}`,
                    },
                  ] as const,
                ]
              : [],
          ),
        ),
      );
      return {
        desde: scope.desde,
        hasta: scope.hasta,
        timezone: scope.timezone,
        ...computeCompliance(
          windows.filter((window) => this.matchesGuard(window, input.vigilador)),
          scope.timezone,
          scope,
        ),
        filters: {
          sites: scope.sites.map(({ id, name }) => ({ id, name })),
          clients: [...new Map(scope.sites.map((site) => [site.client.id, site.client])).values()],
          guards: [...guards.values()].sort((a, b) => a.name.localeCompare(b.name)),
        },
      };
    });
  }

  /** Casilleros: el cumplimiento de cada predio visible, día por día, en el período pedido. */
  siteDayGrid(input: SiteDayGridQuery, user: AuthenticatedUser) {
    return this.scopes.measured('site_day_grid', input, user, async (scope) => ({
      desde: scope.desde,
      hasta: scope.hasta,
      timezone: scope.timezone,
      ...computeSiteDayGrid(await this.windows(scope), scope.timezone, scope),
    }));
  }

  detail(input: ReportDetailQuery, user: AuthenticatedUser) {
    return this.scopes.measured('detail', input, user, async (scope) => {
      const windows = (await this.windows(scope)).filter(
        (window) =>
          !['pending', 'in_progress', 'late'].includes(window.status) &&
          this.matchesGuard(window, input.vigilador) &&
          (!input.estado || window.status === input.estado) &&
          (!input.dia || localReportDay(window.startsAt, scope.timezone) === input.dia),
      );
      if (input.orden === 'desc') windows.reverse();
      return {
        total: windows.length,
        page: input.page,
        pageSize: input.pageSize,
        items: windows
          .slice((input.page - 1) * input.pageSize, input.page * input.pageSize)
          .map((window) => {
            const owner = complianceOwner(window);
            return {
              id: window.id,
              shiftId: window.shiftId,
              roundName: window.roundName,
              site: window.site,
              guard: owner
                ? { id: owner.id, name: owner.name, deactivated: owner.status !== 'active' }
                : null,
              startsAt: window.startsAt,
              endsAt: window.endsAt,
              status: window.status,
            };
          }),
      };
    });
  }

  pending(input: { predio?: string }, user: AuthenticatedUser) {
    return this.scopes.measured('pending', input, user, async (scope) => {
      const db = this.prisma.tenantPrisma;
      const sites = { in: scope.siteIds };
      const [reviews, incidents, unsynced, unassigned] = await Promise.all([
        db.roundWindowState.aggregate({
          where: {
            status: 'in_review',
            shift: { siteId: sites, status: { notIn: ['cancelled', 'cancelled_by_suspension'] } },
          },
          _count: true,
          _min: { inReviewSince: true },
        }),
        db.incident.aggregate({
          where: { siteId: sites, classificationStatus: 'pending' },
          _count: true,
          _min: { createdAt: true },
        }),
        db.notice.aggregate({
          where: { siteId: sites, kind: 'shift_unsynced', status: 'open' },
          _count: true,
          _min: { createdAt: true },
        }),
        db.shift.aggregate({
          where: { siteId: sites, status: 'unassigned', startsAt: { gt: this.clock.now() } },
          _count: true,
          _min: { startsAt: true },
        }),
      ]);
      return {
        inReview: {
          count: reviews._count,
          oldestAt: reviews._min.inReviewSince?.toISOString() ?? null,
        },
        incidents: {
          count: incidents._count,
          oldestAt: incidents._min.createdAt?.toISOString() ?? null,
        },
        unsynced: {
          count: unsynced._count,
          oldestAt: unsynced._min.createdAt?.toISOString() ?? null,
        },
        unassigned: {
          count: unassigned._count,
          nextAt: unassigned._min.startsAt?.toISOString() ?? null,
        },
        message: 'El cliente ve las rondas en revisión como en verificación',
      };
    });
  }

  points(input: ReportQuery, user: AuthenticatedUser) {
    return this.scopes.measured('frequent_flags', input, user, async (scope) => {
      const db = this.prisma.tenantPrisma;
      const where = {
        invalidatedAt: null,
        countsForCompliance: true,
        OR: [
          { trustedAt: scope.dateRange },
          { trustedAt: null, occurredAtDevice: scope.dateRange },
        ],
        shift: {
          siteId: { in: scope.siteIds },
          status: { notIn: ['cancelled' as const, 'cancelled_by_suspension' as const] },
        },
      };
      // Agrupado en la base: traer los registros de un mes con sus relaciones supera el tope de
      // parámetros de PostgreSQL (P2029).
      const [valid, marked] = await Promise.all([
        db.checkpointRecord.groupBy({ by: ['checkpointId'], where, _count: { _all: true } }),
        db.checkpointRecord.groupBy({
          by: ['checkpointId', 'assignmentId'],
          where: { ...where, flags: { some: {} } },
          _count: { _all: true },
        }),
      ]);
      const validByPoint = new Map(valid.map((row) => [row.checkpointId, row._count._all]));
      const markedByPoint = new Map<string, typeof marked>();
      for (const row of marked) {
        const rows = markedByPoint.get(row.checkpointId);
        if (rows) rows.push(row);
        else markedByPoint.set(row.checkpointId, [row]);
      }
      const top = [...markedByPoint]
        .map(([id, rows]) => {
          const markedRecords = rows.reduce((sum, row) => sum + row._count._all, 0);
          // Las dos consultas no comparten instante: un registro nuevo no puede dar más de 100 %.
          const validRecords = Math.max(validByPoint.get(id) ?? 0, markedRecords);
          return {
            id,
            rows,
            markedRecords,
            validRecords,
            proportion: markedRecords / validRecords,
          };
        })
        .filter((point) => point.markedRecords >= 3)
        .sort(
          (a, b) =>
            b.proportion - a.proportion ||
            b.markedRecords - a.markedRecords ||
            a.id.localeCompare(b.id),
        )
        .slice(0, 10);
      if (top.length === 0) return { items: [] };
      const [checkpoints, assignments] = await Promise.all([
        db.checkpoint.findMany({
          where: { id: { in: top.map((point) => point.id) } },
          select: { id: true, name: true, site: { select: { id: true, name: true } } },
        }),
        db.shiftAssignment.findMany({
          where: {
            id: {
              in: [...new Set(top.flatMap((point) => point.rows.map((row) => row.assignmentId)))],
            },
          },
          select: { id: true, guardId: true },
        }),
      ]);
      const checkpointById = new Map(checkpoints.map((checkpoint) => [checkpoint.id, checkpoint]));
      const guardByAssignment = new Map(assignments.map(({ id, guardId }) => [id, guardId]));
      return {
        items: top.flatMap(({ rows, ...point }) => {
          const checkpoint = checkpointById.get(point.id);
          if (!checkpoint) return [];
          const guards = new Map<string, number>();
          for (const row of rows) {
            const guardId = guardByAssignment.get(row.assignmentId);
            if (guardId) guards.set(guardId, (guards.get(guardId) ?? 0) + row._count._all);
          }
          return [
            {
              ...point,
              name: checkpoint.name,
              site: checkpoint.site,
              guardCount: guards.size,
              distribution: [...guards.values()].some((count) => count / point.markedRecords >= 0.7)
                ? ('concentrated' as const)
                : ('distributed' as const),
            },
          ];
        }),
      };
    });
  }
}
