import { ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TenantResourceService } from '../auth/tenant-resource.service';
import type { AuthenticatedUser } from '../auth/auth.types';
import { CLOCK, type Clock } from '../../common/clock';
import {
  GUARD_SITES_LOOKBACK_DAYS,
  searchTerms,
  type ClientAccess,
  type ClientInput,
  type GuardSite,
} from '@garita/shared';
import {
  IN_PROGRESS_SHIFT_CLOSURE_PORT,
  WEEKLY_SCHEDULE_TERMINATION_PORT,
} from './deactivation-ports';
import type {
  InProgressShiftClosurePort,
  WeeklyScheduleTerminationPort,
} from './deactivation-ports';
import { FIREBASE_IDENTITY_PROVIDER, type FirebaseIdentityProvider } from '../auth/auth.types';
import { ShiftExecutionService } from '../shift-execution/shift-execution.service';
import { UsersService } from '../users/users.service';
import { isPrismaError } from '../../common/prisma-errors';
import { sameEmail } from '../../common/same-email';

/** Datos mínimos de un supervisor visibles en las respuestas de predios. */
const SUPERVISOR_FIELDS = { id: true, firstName: true, lastName: true, status: true } as const;

function clientData(input: ClientInput) {
  return {
    ...input,
    position: input.position?.length ? input.position : null,
    taxId: input.taxId?.length ? input.taxId : null,
  };
}

function clientConflict(error: unknown): unknown {
  if (!isPrismaError(error, 'P2002')) return error;
  const fields = JSON.stringify((error as Prisma.PrismaClientKnownRequestError).meta ?? {});
  if (fields.includes('taxId')) return new ConflictException('Ya existe un cliente con ese CUIT');
  if (fields.includes('email')) return new ConflictException('Ese correo ya está en uso');
  return new ConflictException('Ya existe un cliente con ese nombre');
}

@Injectable()
export class SitesService {
  private readonly logger = new Logger(SitesService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly resources: TenantResourceService,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(WEEKLY_SCHEDULE_TERMINATION_PORT)
    private readonly weeklySchedules: WeeklyScheduleTerminationPort,
    @Inject(IN_PROGRESS_SHIFT_CLOSURE_PORT)
    private readonly inProgress: InProgressShiftClosurePort,
    private readonly shiftExecution: ShiftExecutionService,
    @Inject(FIREBASE_IDENTITY_PROVIDER) private readonly firebase: FirebaseIdentityProvider,
    private readonly users: UsersService,
  ) {}

  async listClients(
    query: {
      estado?: 'active' | 'inactive';
      buscar?: string;
      orden: 'nombre' | 'recientes' | 'contacto' | 'telefono' | 'predios' | 'estado';
      sentido?: 'asc' | 'desc';
      pagina: number;
      porPagina: number;
    },
    user?: AuthenticatedUser,
  ) {
    const supervisor = user?.role === 'supervisor';
    // Cada palabra tiene que aparecer en algún campo: "ferreyra peralta" encuentra al cliente.
    const terms = searchTerms(query.buscar);
    const base = {
      AND: terms.map((term) => ({
        OR: [
          ...(['name', 'firstName', 'lastName', 'email'] as const).map((field) => ({
            [field]: { contains: term, mode: 'insensitive' as const },
          })),
          // El CUIT se guarda sin guiones: "30-7142" tiene que encontrarlo igual.
          ...(/^[\d.-]*\d[\d.-]*$/.test(term)
            ? [{ taxId: { contains: term.replace(/\D/g, '') } }]
            : []),
        ],
      })),
    };
    const where = { ...base, status: query.estado };
    // Al supervisor no se lo ordena por el total de predios: delataría los que no supervisa.
    const dir = query.sentido ?? 'asc';
    // El nombre desempata siempre A–Z; el sentido elegido solo invierte la columna pedida.
    const byName = [{ name: 'asc' as const }, { id: 'asc' as const }];
    const orderBy =
      query.orden === 'recientes'
        ? [{ createdAt: 'desc' as const }, { id: 'asc' as const }]
        : query.orden === 'predios' && !supervisor
          ? [{ sites: { _count: dir } }, ...byName]
          : query.orden === 'contacto'
            ? [{ firstName: dir }, { lastName: dir }, ...byName]
            : query.orden === 'telefono'
              ? [{ phone: dir }, ...byName]
              : query.orden === 'estado'
                ? [{ status: dir }, ...byName]
                : query.orden === 'nombre'
                  ? [{ name: dir }, { id: 'asc' as const }]
                  : byName;
    const client = this.prisma.tenantPrisma.client;
    const [items, active, inactive] = await Promise.all([
      client.findMany({
        where,
        orderBy,
        skip: (query.pagina - 1) * query.porPagina,
        take: query.porPagina,
        include: {
          _count: {
            select: {
              sites:
                user?.role === 'supervisor'
                  ? { where: { supervisors: { some: { userId: user.userId } } } }
                  : true,
            },
          },
        },
      }),
      client.count({ where: { ...base, status: 'active' } }),
      client.count({ where: { ...base, status: 'inactive' } }),
    ]);
    const total =
      query.estado === 'active'
        ? active
        : query.estado === 'inactive'
          ? inactive
          : active + inactive;
    return {
      items,
      pagina: query.pagina,
      total,
      paginas: Math.ceil(total / query.porPagina),
      resumen: { active, inactive },
    };
  }

  /** Da de alta el cliente y, en la misma transacción, la persona que recibe la invitación. */
  async createClient(input: ClientInput, adminId: string, companyId: string) {
    const { firstName, lastName, email } = input;
    let clientId = '';
    const user = await this.users.create(
      {
        firstName,
        lastName,
        email,
        position: clientData(input).position ?? undefined,
        role: 'client',
      },
      adminId,
      companyId,
      async (tx) => {
        try {
          const client = await tx.client.create({ data: { ...clientData(input), companyId } });
          clientId = client.id;
          return client.id;
        } catch (error) {
          throw clientConflict(error);
        }
      },
    );
    const client = await this.prisma.tenantPrisma.client.findUniqueOrThrow({
      where: { id: clientId },
    });
    return { ...client, invitationStatus: user.invitationStatus };
  }

  /** El contacto del cliente es el usuario del portal con su mismo correo. */
  private findContact(client: { id: string; email: string }) {
    return this.prisma.tenantPrisma.user.findFirst({
      where: {
        clientId: client.id,
        role: 'client',
        email: sameEmail(client.email),
      },
    });
  }

  async updateClient(id: string, input: ClientInput, adminId: string) {
    await this.resources.findOwnedOrThrow('Client', id);
    const current = await this.prisma.tenantPrisma.client.findUniqueOrThrow({ where: { id } });
    const contact = await this.findContact(current);
    // Hay correos anteriores guardados con mayúsculas: para Firebase son el mismo.
    const emailChanged =
      contact !== null && contact.email.toLowerCase() !== input.email.toLowerCase();
    if (emailChanged) {
      // El correo es único entre empresas: la consulta de sistema es necesaria.
      if (
        await this.prisma.systemPrisma.user.findFirst({ where: { email: sameEmail(input.email) } })
      )
        throw new ConflictException('Ese correo ya está en uso');
      try {
        await this.firebase.setEmail(contact.firebaseUid, input.email);
      } catch (error) {
        if ((error as { code?: string }).code === 'auth/email-already-exists')
          throw new ConflictException('Ese correo ya está en uso');
        throw error;
      }
    }
    const { client, contactStatus } = await this.prisma.tenantPrisma
      .$transaction(async (tx) => {
        const updated =
          contact &&
          (await tx.user.update({
            where: { id: contact.id },
            data: {
              firstName: input.firstName,
              lastName: input.lastName,
              email: input.email,
              position: clientData(input).position,
            },
          }));
        // El enlace que salió al correo anterior deja de servir.
        if (emailChanged)
          await tx.invitation.updateMany({
            where: { userId: contact.id, usedAt: null, replacedAt: null },
            data: { replacedAt: this.clock.now() },
          });
        return {
          client: await tx.client.update({ where: { id }, data: clientData(input) }),
          // Releído acá: pudo activar su cuenta desde la consulta de arriba.
          contactStatus: updated?.status,
        };
      })
      .catch(async (error: unknown) => {
        // Compensación: sin esto la persona entraría con un correo que Garita no conoce.
        if (emailChanged)
          await this.firebase
            .setEmail(contact.firebaseUid, contact.email)
            .catch((cleanupError: unknown) => {
              this.logger.error({
                event: 'client_email_rollback_failed',
                userId: contact.id,
                error: cleanupError instanceof Error ? cleanupError.message : 'unknown',
              });
            });
        throw clientConflict(error);
      });
    this.logger.log({ event: 'client_updated', actorUserId: adminId, clientId: id, emailChanged });
    const resent =
      emailChanged && contactStatus === 'invitation_pending'
        ? await this.users.resend(contact.id, adminId)
        : null;
    return { ...client, invitationStatus: resent?.invitationStatus ?? null };
  }

  /** Vuelven el cliente, todos sus predios y su contacto; no los turnos, supervisores ni etiquetas. */
  async reactivateClient(id: string, adminId: string) {
    await this.resources.findOwnedOrThrow('Client', id);
    const client = await this.prisma.tenantPrisma.$transaction(async (tx) => {
      const updated = await tx.client.updateMany({
        where: { id, status: 'inactive' },
        data: { status: 'active' },
      });
      if (!updated.count) throw new ConflictException('El cliente ya está activo');
      await tx.site.updateMany({ where: { clientId: id }, data: { status: 'active' } });
      return tx.client.findUniqueOrThrow({ where: { id } });
    });
    this.logger.log({ event: 'client_reactivated', actorUserId: adminId, clientId: id });
    return { ...client, access: await this.restoreAccess(client, adminId) };
  }

  /** El cliente ya quedó activo: si falla el acceso se informa y se reactiva desde la ficha. */
  private async restoreAccess(
    client: { id: string; email: string },
    adminId: string,
  ): Promise<ClientAccess> {
    try {
      const contact = await this.findContact(client);
      if (!contact) return 'none';
      await this.users.reactivate(contact.id, adminId);
      if ((await this.users.detail(contact.id)).status === 'active') return 'restored';
      const invited = await this.users.resend(contact.id, adminId);
      return invited.invitationStatus === 'sent' ? 'invited' : 'failed';
    } catch (error) {
      this.logger.error({
        event: 'client_access_restore_failed',
        clientId: client.id,
        error: error instanceof Error ? error.message : 'unknown',
      });
      return 'failed';
    }
  }

  async impactClientDeactivation(id: string) {
    await this.resources.findOwnedOrThrow('Client', id);
    const sites = await this.prisma.tenantPrisma.site.findMany({
      where: { clientId: id },
      select: { id: true },
    });
    const impact = await this.deactivationImpact(sites.map((site) => site.id));
    const usersToDeactivate = await this.prisma.tenantPrisma.user.count({
      where: { clientId: id, status: { not: 'deactivated' } },
    });
    return { ...impact, usersToDeactivate };
  }

  async deactivateClient(id: string, confirm: boolean, adminId: string) {
    const impact = await this.impactClientDeactivation(id);
    this.requireConfirmation(impact, confirm);
    const siteIds = (
      await this.prisma.tenantPrisma.site.findMany({
        where: { clientId: id },
        select: { id: true },
      })
    ).map((site) => site.id);
    const guardsToNotify = await this.guardsInProgress(siteIds);
    const { client, users } = await this.prisma.tenantPrisma.$transaction(async (tx) => {
      // Antes de cancelar: el conteo de turnos de programaciones no depende del instante de la baja.
      await this.weeklySchedules.terminateForSites(tx, siteIds);
      await this.cancelShifts(tx as unknown as Prisma.TransactionClient, siteIds, adminId);
      await this.inProgress.closeForSites(tx, siteIds, adminId);
      // La actualización del cliente bloquea altas concurrentes hasta terminar la cascada.
      await tx.client.update({ where: { id }, data: { status: 'inactive' } });
      const users = await tx.user.findMany({
        where: { clientId: id, status: { not: 'deactivated' } },
        select: { id: true, firebaseUid: true },
      });
      await tx.notificationDevice.deleteMany({ where: { user: { clientId: id } } });
      await tx.user.updateMany({ where: { clientId: id }, data: { status: 'deactivated' } });
      await tx.invitation.updateMany({
        where: { user: { clientId: id }, usedAt: null, replacedAt: null },
        data: { replacedAt: this.clock.now() },
      });
      // shortcut: auditoría en logs, reemplazar por tabla de auditoría en E6.
      for (const user of users)
        this.logger.log({
          event: 'client_user_deactivated',
          actorUserId: adminId,
          userId: user.id,
          clientId: id,
        });
      await tx.siteSupervisor.deleteMany({ where: { site: { clientId: id } } });
      await tx.site.updateMany({ where: { clientId: id }, data: { status: 'inactive' } });
      await this.removeSiteTags(tx as unknown as Prisma.TransactionClient, siteIds, adminId);
      return {
        client: await tx.client.update({ where: { id }, data: { status: 'inactive' } }),
        users,
      };
    });
    for (const user of users) {
      const results = await Promise.allSettled([
        this.firebase.setDisabled(user.firebaseUid, true),
        this.firebase.revokeRefreshTokens(user.firebaseUid),
      ]);
      results.forEach((result, index) => {
        if (result.status === 'rejected')
          this.logger.error({
            event: 'client_user_firebase_deactivation_failed',
            userId: user.id,
            clientId: id,
            operation: index === 0 ? 'disable' : 'revoke_sessions',
          });
      });
    }
    await this.notifyClosedGuards(guardsToNotify);
    return client;
  }

  async getClient(id: string, user: AuthenticatedUser) {
    await this.resources.findOwnedOrThrow('Client', id);
    const client = await this.prisma.tenantPrisma.client.findFirst({
      where: { id },
      include: {
        sites: {
          where: {
            status: 'active',
            ...(user.role === 'supervisor'
              ? { supervisors: { some: { userId: user.userId } } }
              : {}),
          },
        },
      },
    });
    if (!client) throw new NotFoundException('Recurso no encontrado');
    return user.role === 'supervisor'
      ? { ...client, _count: { sites: client.sites.length } }
      : client;
  }

  /**
   * Predios donde el vigilador tiene turnos por venir o tuvo en los últimos 90 días, con lo que
   * necesita en el campo. Supervisores solo por nombre: los datos de contacto no se exponen.
   */
  async listForGuard(user: AuthenticatedUser): Promise<GuardSite[]> {
    const now = this.clock.now();
    const mine = { some: { guardId: user.userId, isCurrent: true, active: true } };
    const since = new Date(now.getTime() - GUARD_SITES_LOOKBACK_DAYS * 86_400_000);
    const sites = await this.prisma.tenantPrisma.site.findMany({
      where: { status: 'active', shifts: { some: { assignments: mine, endsAt: { gte: since } } } },
      select: {
        id: true,
        name: true,
        address: true,
        latitude: true,
        longitude: true,
        accessInstructions: true,
        supervisors: {
          where: { user: { status: 'active' } },
          select: { user: { select: { firstName: true, lastName: true } } },
          orderBy: { user: { firstName: 'asc' } },
        },
        rounds: {
          where: { status: 'active' },
          select: {
            name: true,
            currentVersion: { select: { id: true, _count: { select: { checkpoints: true } } } },
          },
          orderBy: { name: 'asc' },
        },
        shifts: {
          where: {
            assignments: mine,
            endsAt: { gte: now },
            status: { in: ['scheduled', 'in_progress'] },
          },
          select: {
            startsAt: true,
            assignments: { where: mine.some, select: { startsAt: true }, take: 1 },
          },
          orderBy: { startsAt: 'asc' },
          take: 1,
        },
      },
      orderBy: { name: 'asc' },
    });
    return sites.map(({ supervisors, rounds, shifts, latitude, longitude, ...site }) => ({
      ...site,
      latitude: latitude.toNumber(),
      longitude: longitude.toNumber(),
      supervisors: supervisors.map(({ user: u }) => `${u.firstName} ${u.lastName}`),
      rounds: rounds.map((round) => ({
        name: round.name,
        checkpoints: round.currentVersion?._count.checkpoints ?? 0,
        versionId: round.currentVersion?.id ?? null,
      })),
      // En un relevo, la hora en que entra este vigilador, no la del turno.
      nextShiftAt: shifts[0]
        ? (shifts[0].assignments[0] ?? shifts[0]).startsAt.toISOString()
        : null,
    }));
  }

  async listSites(clientId?: string, status?: 'active' | 'inactive', user?: AuthenticatedUser) {
    const sites = await this.prisma.tenantPrisma.site.findMany({
      where: { ...(clientId ? { clientId } : {}), ...(status ? { status } : {}) },
      // shortcut: lista completa del cliente, agregar paginación al implementar el portal HU-28.
      take: user?.role === 'client' ? undefined : 200,
      orderBy: { name: 'asc' },
      include: {
        client: true,
        company: { select: { timezone: true } },
        supervisors: { include: { user: { select: SUPERVISOR_FIELDS } } },
      },
    });
    return sites.map((site) => ({
      ...site,
      hasActiveSupervisor: site.supervisors.some(({ user }) => user.status === 'active'),
    }));
  }

  async getSite(id: string) {
    await this.resources.findOwnedOrThrow('Site', id);
    const site = await this.prisma.tenantPrisma.site.findFirst({
      where: { id },
      include: {
        client: true,
        company: { select: { timezone: true } },
        supervisors: { include: { user: { select: SUPERVISOR_FIELDS } } },
      },
    });
    if (!site) throw new NotFoundException('Recurso no encontrado');
    return {
      ...site,
      hasActiveSupervisor: site.supervisors.some(({ user }) => user.status === 'active'),
    };
  }

  async createSite(data: Prisma.SiteUncheckedCreateInput) {
    await this.assertActiveClient(data.clientId);
    try {
      return await this.prisma.tenantPrisma.site.create({ data });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        throw new ConflictException('Ya existe un predio con ese nombre en el cliente');
      throw error;
    }
  }

  async updateSite(id: string, data: Prisma.SiteUncheckedUpdateInput) {
    const site = await this.resources.findOwnedOrThrow('Site', id);
    await this.assertActiveClient(
      typeof data.clientId === 'string' ? data.clientId : String(site.clientId),
    );
    try {
      return await this.prisma.tenantPrisma.site.update({ where: { id }, data });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        throw new ConflictException('Ya existe un predio con ese nombre en el cliente');
      throw error;
    }
  }

  async impactSiteDeactivation(id: string) {
    await this.resources.findOwnedOrThrow('Site', id);
    return this.deactivationImpact([id]);
  }

  async deactivateSite(id: string, confirm: boolean, adminId: string) {
    const impact = await this.impactSiteDeactivation(id);
    this.requireConfirmation(impact, confirm);
    const guardsToNotify = await this.guardsInProgress([id]);
    const site = await this.prisma.tenantPrisma.$transaction(async (tx) => {
      // Antes de cancelar: el conteo de turnos de programaciones no depende del instante de la baja.
      await this.weeklySchedules.terminateForSites(tx, [id]);
      await this.cancelShifts(tx as unknown as Prisma.TransactionClient, [id], adminId);
      await this.inProgress.closeForSites(tx, [id], adminId);
      await tx.siteSupervisor.deleteMany({ where: { siteId: id } });
      await this.removeSiteTags(tx as unknown as Prisma.TransactionClient, [id], adminId);
      return tx.site.update({ where: { id }, data: { status: 'inactive' } });
    });
    await this.notifyClosedGuards(guardsToNotify);
    return site;
  }

  private async guardsInProgress(siteIds: string[]) {
    return this.prisma.tenantPrisma.shift.findMany({
      where: { siteId: { in: siteIds }, status: 'in_progress' },
      select: {
        id: true,
        assignments: { where: { isCurrent: true }, select: { guardId: true }, take: 1 },
      },
    });
  }

  private async notifyClosedGuards(shifts: Awaited<ReturnType<SitesService['guardsInProgress']>>) {
    for (const shift of shifts)
      await this.shiftExecution.notifyGuardToLeaveAfterCommit(
        shift.id,
        shift.assignments[0]?.guardId ?? null,
      );
  }

  private async deactivationImpact(siteIds: string[]) {
    const shifts = siteIds.length
      ? await this.prisma.tenantPrisma.shift.findMany({
          where: {
            siteId: { in: siteIds },
            status: { in: ['scheduled', 'unassigned', 'uncovered'] },
          },
          select: { id: true, siteId: true, startsAt: true, endsAt: true, status: true },
          orderBy: { startsAt: 'asc' },
        })
      : [];
    const [weeklySchedulesToEnd, inProgressShiftsToClose] = await Promise.all([
      this.weeklySchedules.countForSite(siteIds),
      siteIds.length
        ? this.prisma.tenantPrisma.shift.count({
            where: {
              siteId: { in: siteIds },
              status: 'in_progress',
            },
          })
        : Promise.resolve(0),
    ]);
    return { shiftsToCancel: shifts.length, weeklySchedulesToEnd, inProgressShiftsToClose, shifts };
  }

  private requireConfirmation(
    impact: Awaited<ReturnType<SitesService['deactivationImpact']>> & {
      usersToDeactivate?: number;
    },
    confirm: boolean,
  ) {
    const affected =
      impact.shiftsToCancel +
      impact.weeklySchedulesToEnd +
      impact.inProgressShiftsToClose +
      (impact.usersToDeactivate ?? 0);
    if (affected > 0 && !confirm)
      throw new ConflictException({ code: 'DEACTIVATION_CONFIRMATION_REQUIRED', ...impact });
  }

  private async cancelShifts(
    transaction: Prisma.TransactionClient,
    siteIds: string[],
    adminId: string,
  ): Promise<void> {
    if (!siteIds.length) return;
    const shifts = await transaction.shift.findMany({
      where: {
        siteId: { in: siteIds },
        status: { in: ['scheduled', 'unassigned', 'uncovered'] },
      },
      select: { id: true },
    });
    const shiftIds = shifts.map(({ id }) => id);
    if (!shiftIds.length) return;
    await transaction.shiftAssignment.updateMany({
      where: { shiftId: { in: shiftIds }, active: true },
      data: { active: false },
    });
    await transaction.shift.updateMany({
      where: { id: { in: shiftIds } },
      data: {
        status: 'cancelled',
        cancelledAt: this.clock.now(),
        cancelledById: adminId,
        cancellationReason: 'Baja del predio',
      },
    });
  }

  private async assertActiveClient(id: string) {
    const client = await this.resources.findOwnedOrThrow('Client', id);
    if (client.status !== 'active') throw new ConflictException('El cliente está dado de baja');
  }

  private async removeSiteTags(tx: Prisma.TransactionClient, siteIds: string[], adminId: string) {
    await tx.nfcTag.updateMany({
      where: { checkpoint: { siteId: { in: siteIds } }, status: 'active' },
      data: { status: 'removed', endedAt: this.clock.now(), endedById: adminId },
    });
  }

  async assertSiteIsActive(siteId: string, user: AuthenticatedUser) {
    const site = await this.prisma.tenantPrisma.site.findFirst({
      where: { id: siteId, status: 'active' },
    });
    if (
      !site ||
      (user.role === 'supervisor' &&
        !(await this.prisma.tenantPrisma.siteSupervisor.findFirst({
          where: { siteId, userId: user.userId },
        })))
    )
      throw new NotFoundException('Recurso no encontrado');
    return site;
  }

  async getSupervisors(siteId: string) {
    await this.resources.findOwnedOrThrow('Site', siteId);
    return this.prisma.tenantPrisma.siteSupervisor.findMany({
      where: { siteId },
      include: { user: { select: SUPERVISOR_FIELDS } },
    });
  }

  async replaceSupervisors(siteId: string, userIds: string[]) {
    const uniqueUserIds = [...new Set(userIds)];
    await this.resources.findOwnedOrThrow('Site', siteId);
    const site = await this.prisma.tenantPrisma.site.findFirst({
      where: { id: siteId, status: 'active' },
    });
    if (!site) throw new NotFoundException('Recurso no encontrado');
    const users = await this.prisma.tenantPrisma.user.findMany({
      where: {
        id: { in: uniqueUserIds },
        role: 'supervisor',
        status: { in: ['active', 'invitation_pending'] },
      },
      select: { id: true },
    });
    if (users.length !== uniqueUserIds.length)
      throw new NotFoundException('Supervisor no encontrado');
    return this.prisma.tenantPrisma.$transaction(async (tx) => {
      await tx.siteSupervisor.deleteMany({ where: { siteId } });
      if (uniqueUserIds.length)
        await tx.siteSupervisor.createMany({
          data: uniqueUserIds.map((userId) => ({ companyId: site.companyId, siteId, userId })),
        });
      this.logger.log({
        siteId,
        supervisorIds: uniqueUserIds,
        reason: 'asignación de supervisores reemplazada',
      });
      return tx.siteSupervisor.findMany({
        where: { siteId },
        include: { user: { select: SUPERVISOR_FIELDS } },
      });
    });
  }

  async activeSupervisors(siteId: string) {
    return this.prisma.tenantPrisma.siteSupervisor.findMany({
      where: { siteId, user: { status: 'active' } },
      include: { user: { select: SUPERVISOR_FIELDS } },
    });
  }

  async availableSupervisors() {
    return this.prisma.tenantPrisma.user.findMany({
      where: { role: 'supervisor', status: { in: ['active', 'invitation_pending'] } },
      select: { id: true, firstName: true, lastName: true, status: true },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
    });
  }

  async findSitesLeftWithoutActiveSupervisor(supervisorId: string) {
    const records = await this.prisma.tenantPrisma.siteSupervisor.findMany({
      where: { userId: supervisorId },
      include: {
        site: { include: { supervisors: { include: { user: { select: SUPERVISOR_FIELDS } } } } },
      },
    });
    return records
      .filter(({ site }) => !site.supervisors.some(({ user }) => user.status === 'active'))
      .map(({ site }) => site);
  }

  async sitesForSupervisor(userId: string) {
    await this.resources.findOwnedOrThrow('User', userId);
    const sites = await this.prisma.tenantPrisma.site.findMany({
      where: { supervisors: { some: { userId } } },
      include: { supervisors: { include: { user: { select: SUPERVISOR_FIELDS } } } },
    });
    return sites.map((site) => ({
      ...site,
      hasOtherActiveSupervisor: site.supervisors.some(
        ({ user }) => user.id !== userId && user.status === 'active',
      ),
    }));
  }
}
