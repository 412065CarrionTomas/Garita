import { PlanChangeService } from './plan-change.service';
import { ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  OPEN_SUBSCRIPTION_STATUSES,
  SUBSCRIPTION_STATUSES,
  type CreateSubscriptionRequest,
  type CreateSubscriptionResponse,
  type PlanResponse,
  type SubscriptionChargeStatus,
  type SubscriptionResponse,
  type SubscriptionStatus,
} from '@garita/shared';
import { ACCOUNT_STATE_PORT, type AccountStatePort } from '../../common/ports/account-state.port';
import {
  SUBSCRIPTION_EFFECTS_PORT,
  type SubscriptionEffectsPort,
} from './subscription-effects.port';
import { GuardSelectionService } from './guard-selection';
import { CLOCK, type Clock } from '../../common/clock';
import type { Env } from '../../config/env';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { MercadoPagoClient, type MercadoPagoAuthorizedPayment } from './mercadopago.client';

const OPEN_STATUSES = [...OPEN_SUBSCRIPTION_STATUSES];

interface PlanRow {
  id: string;
  name: string;
  monthlyPrice: Prisma.Decimal;
  maxGuards: number;
}

function toPlanResponse(plan: PlanRow): PlanResponse {
  return {
    id: plan.id,
    name: plan.name,
    monthlyPrice: plan.monthlyPrice.toFixed(2),
    maxGuards: plan.maxGuards,
  };
}

/** Mercado Pago may add statuses; anything unknown keeps the stored one. */
function toSubscriptionStatus(status: string): SubscriptionStatus | undefined {
  return (SUBSCRIPTION_STATUSES as readonly string[]).includes(status)
    ? (status as SubscriptionStatus)
    : undefined;
}

function toChargeStatus(
  payment: MercadoPagoAuthorizedPayment['payment'],
): SubscriptionChargeStatus {
  if (payment?.status === 'approved') return 'approved';
  if (payment?.status === 'rejected' || payment?.status === 'cancelled') return 'rejected';
  return 'pending';
}

const CHARGES_LIMIT = 200;

@Injectable()
export class SubscriptionsService {
  private readonly logger = new Logger(SubscriptionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mercadoPago: MercadoPagoClient,
    private readonly config: ConfigService<Env, true>,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ACCOUNT_STATE_PORT) private readonly account: AccountStatePort,
    @Inject(SUBSCRIPTION_EFFECTS_PORT) private readonly effects: SubscriptionEffectsPort,
    private readonly guardSelection: GuardSelectionService,
    private readonly planChanges: PlanChangeService,
  ) {}

  async listPlans(): Promise<PlanResponse[]> {
    const plans = await this.prisma.tenantPrisma.plan.findMany({
      where: { active: true },
      orderBy: { maxGuards: 'asc' },
    });
    return plans.map(toPlanResponse);
  }

  async create(
    companyId: string,
    input: CreateSubscriptionRequest,
    adminId: string,
  ): Promise<CreateSubscriptionResponse> {
    const db = this.prisma.tenantPrisma;
    const plan = await db.plan.findFirst({ where: { id: input.planId, active: true } });
    if (!plan) throw new NotFoundException('El plan no existe');

    const findOpen = () =>
      db.subscription.findFirst({ where: { companyId, status: { in: OPEN_STATUSES } } });
    let open = await findOpen();
    if (open?.status === 'pending' && open.mpPreapprovalId) {
      // It may have been paid without us knowing: never cancel it without checking first.
      await this.syncPreapproval(open.mpPreapprovalId);
      open = await findOpen();
    }
    if (open && open.status !== 'pending') {
      throw new ConflictException('La empresa ya tiene una suscripción activa');
    }
    const selection = await this.guardSelection.validate(
      plan.maxGuards,
      input.guardSelection,
      adminId,
    );
    // An abandoned checkout is replaced so the admin can pick another plan or payer.
    if (open) await this.cancelPending(open.id, open.mpPreapprovalId);

    const now = this.clock.now();
    const company = await db.company.findUniqueOrThrow({
      where: { id: companyId },
      select: { trialEndsAt: true },
    });
    const trialEndsAt = company.trialEndsAt;
    const deferred = input.keepTrial && trialEndsAt !== null && trialEndsAt > now;
    const startsAt = deferred ? trialEndsAt : now;

    const subscription = await db.subscription
      .create({
        data: {
          companyId,
          planId: plan.id,
          payerEmail: input.payerEmail,
          startsAt,
          guardSelection: selection ?? Prisma.DbNull,
        },
      })
      .catch((error: unknown) => {
        // Partial unique index: another request opened a subscription at the same time.
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          throw new ConflictException('La empresa ya tiene una suscripción en curso');
        }
        throw error;
      });

    try {
      const preapproval = await this.mercadoPago.createPreapproval({
        reason: `Garita - ${plan.name}`,
        externalReference: subscription.id,
        payerEmail: input.payerEmail,
        backUrl: `${this.config.get('WEB_APP_URL', { infer: true })}/suscripcion`,
        amount: plan.monthlyPrice.toNumber(),
        startDate: deferred ? startsAt : undefined,
      });
      await db.subscription.update({
        where: { id: subscription.id },
        data: { mpPreapprovalId: preapproval.id },
      });
      if (!preapproval.init_point) throw new Error('Mercado Pago no devolvió el enlace de pago');
      return { initPoint: preapproval.init_point };
    } catch (error) {
      // Never leave an open row without its Mercado Pago counterpart: it would block retries.
      await db.subscription.update({
        where: { id: subscription.id },
        data: { status: 'cancelled', lastFailureReason: 'No se pudo crear en Mercado Pago' },
      });
      throw error;
    }
  }

  async get(companyId: string): Promise<SubscriptionResponse> {
    const db = this.prisma.tenantPrisma;
    const company = await db.company.findUniqueOrThrow({
      where: { id: companyId },
      select: { trialEndsAt: true },
    });
    const latest = await db.subscription.findFirst({
      where: { companyId },
      orderBy: { createdAt: 'desc' },
    });
    if (latest) await this.finishDueCancellation(latest);
    // Pull from Mercado Pago on read so the screen is right even if a webhook was missed.
    if (latest?.mpPreapprovalId && latest.status !== 'cancelled') {
      await this.syncPreapproval(latest.mpPreapprovalId).catch((error: unknown) => {
        this.logger.warn(`No se pudo sincronizar ${latest.mpPreapprovalId}: ${String(error)}`);
      });
    }
    const subscription = await db.subscription.findFirst({
      where: {
        companyId,
        // Leaving the checkout without paying is not a subscription: show what there was before.
        NOT: {
          status: { in: ['pending', 'cancelled'] },
          lastFailureReason: null,
          cancelRequestedAt: null,
          charges: { none: {} },
        },
      },
      orderBy: { createdAt: 'desc' },
      include: {
        plan: true,
        _count: { select: { charges: { where: { status: 'approved' } } } },
        charges: {
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          // Los más recientes. Un mes con reintentos rechazados suma más de un cobro: el tope cubre menos de 16 años.
          take: CHARGES_LIMIT,
        },
      },
    });
    return {
      trialEndsAt: company.trialEndsAt?.toISOString() ?? null,
      subscription: subscription && {
        id: subscription.id,
        status: subscription.status,
        plan: toPlanResponse(subscription.plan),
        payerEmail: subscription.payerEmail,
        startsAt: subscription.startsAt.toISOString(),
        nextChargeAt: subscription.nextChargeAt?.toISOString() ?? null,
        lastFailureReason: subscription.lastFailureReason,
        cancelAt: subscription.cancelAt?.toISOString() ?? null,
        hasApprovedCharge: subscription._count.charges > 0,
        charges: subscription.charges.map((charge) => ({
          id: charge.id,
          amount: charge.amount.toFixed(2),
          status: charge.status,
          statusDetail: charge.statusDetail,
          chargedAt: charge.chargedAt?.toISOString() ?? null,
          createdAt: charge.createdAt.toISOString(),
        })),
      },
    };
  }

  /**
   * Copies the real state of a preapproval and its charges from Mercado Pago. Idempotent:
   * running it twice with the same remote state changes nothing. Used by reads and webhooks.
   */
  async syncPreapproval(
    mpPreapprovalId: string,
    correlationId = mpPreapprovalId,
    paymentId?: string,
    reconciliation = false,
  ): Promise<void> {
    // Webhooks/jobs have no authenticated tenant; serialize all reads and writes for this MP resource.
    this.logger.log({ event: 'subscription.sync_system_query', correlationId, mpPreapprovalId });
    // Only charges copied by this sync get their effects delivered, never older rows.
    const syncedChargeIds: string[] = [];
    const justAuthorized = await this.prisma.systemPrisma.$transaction(
      async (db) => {
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${mpPreapprovalId}, 0))`;
        return this.syncLocked(
          db,
          mpPreapprovalId,
          correlationId,
          paymentId,
          reconciliation,
          syncedChargeIds,
        );
      },
      { timeout: 120_000 },
    );
    const subscription = await this.prisma.systemPrisma.subscription.findUnique({
      where: { mpPreapprovalId },
    });
    if (!subscription) return;
    // The account port uses its own connection: it runs after the commit so it sees the
    // authorized subscription and never waits for a connection while this one holds another.
    // shortcut: a crash between the commit and this call loses the activation; store the pending
    // activation in the row if that ever happens.
    if (justAuthorized) {
      const account = await this.account.get(subscription.companyId);
      if (!(account.status === 'trial' && subscription.startsAt > this.clock.now())) {
        await this.account.transition({ companyId: subscription.companyId, to: 'active' });
      }
    }
    // Charge effects run after the first activation: a first charge rejected in the same sync
    // must find the account already active to start the grace.
    const charges = await this.prisma.systemPrisma.subscriptionCharge.findMany({
      where: { id: { in: syncedChargeIds }, status: { not: 'pending' } },
      orderBy: [{ chargedAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    // The first failure stops the later charges (their order matters) but not the guard selection.
    let failure: Error | undefined;
    try {
      for (const charge of charges) {
        if (charge.effectsAppliedStatus === charge.status) continue;
        if (charge.status === 'approved') await this.effects.onChargeApproved(charge);
        else await this.effects.onChargeRejected(charge);
        await this.prisma.systemPrisma.subscriptionCharge.updateMany({
          where: { id: charge.id, status: charge.status },
          data: { effectsAppliedStatus: charge.status },
        });
      }
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error));
    }
    if (subscription.status === 'authorized')
      await this.guardSelection.apply(
        subscription.id,
        subscription.companyId,
        subscription.guardSelection,
      );
    if (failure) throw failure;
  }

  private async syncLocked(
    db: Prisma.TransactionClient,
    mpPreapprovalId: string,
    correlationId: string,
    paymentId: string | undefined,
    reconciliation: boolean,
    syncedChargeIds: string[],
  ): Promise<boolean> {
    const [remote, searched] = await Promise.all([
      this.mercadoPago.getPreapproval(mpPreapprovalId),
      this.mercadoPago.searchAuthorizedPayments(mpPreapprovalId),
    ]);
    let subscription = await db.subscription.findUnique({ where: { mpPreapprovalId } });
    if (!subscription && remote.external_reference) {
      // The first webhook can arrive before create() stores the preapproval id: link the row by
      // the reference we sent, instead of dropping the notification as unknown.
      await db.subscription.updateMany({
        where: { id: remote.external_reference, mpPreapprovalId: null },
        data: { mpPreapprovalId },
      });
      subscription = await db.subscription.findUnique({ where: { mpPreapprovalId } });
    }
    if (!subscription) {
      this.logger.warn(`Suscripción de Mercado Pago desconocida: ${mpPreapprovalId}`);
      return false;
    }
    const payments = [...searched];
    if (paymentId) {
      const current = await this.mercadoPago.getAuthorizedPayment(paymentId);
      const index = payments.findIndex((payment) => payment.id === paymentId);
      if (index < 0) payments.push(current);
      else payments[index] = current;
    }
    if (subscription.status === 'cancelled' && remote.status !== 'cancelled') {
      // A replaced checkout was completed in an old tab: stop it instead of charging twice.
      this.logger.warn(`Se cancela ${mpPreapprovalId}: fue reemplazada por otra suscripción`);
      await this.mercadoPago.cancelPreapproval(mpPreapprovalId);
      return false;
    }
    for (const payment of payments) {
      if (payment.preapproval_id !== mpPreapprovalId)
        throw new Error('El cobro pertenece a otra suscripción');
      const before = await db.subscriptionCharge.findUnique({
        where: { mpAuthorizedPaymentId: payment.id },
      });
      const data = {
        mpPaymentId: payment.payment?.id ?? null,
        amount: new Prisma.Decimal(payment.transaction_amount),
        status: toChargeStatus(payment.payment),
        statusDetail: payment.payment?.status_detail ?? null,
        retryAttempt: payment.retry_attempt ?? 0,
        chargedAt: payment.date_created ? new Date(payment.date_created) : null,
      };
      const charge = await db.subscriptionCharge.upsert({
        where: { mpAuthorizedPaymentId: payment.id },
        create: {
          ...data,
          mpAuthorizedPaymentId: payment.id,
          companyId: subscription.companyId,
          subscriptionId: subscription.id,
        },
        update: data,
      });
      syncedChargeIds.push(charge.id);
      if (
        reconciliation &&
        (before?.status !== charge.status ||
          before.retryAttempt !== charge.retryAttempt ||
          !before.amount.equals(charge.amount) ||
          before.statusDetail !== charge.statusDetail ||
          before.mpPaymentId !== charge.mpPaymentId ||
          before.chargedAt?.getTime() !== charge.chargedAt?.getTime())
      ) {
        this.logger.error({
          event: 'subscription.reconciliation_diff',
          correlationId,
          subscriptionId: subscription.id,
          chargeId: charge.id,
          before: before?.status ?? null,
          corrected: charge.status,
        });
      }
      if (before?.status !== charge.status && charge.status !== 'pending') {
        this.logger.log({
          event: 'subscription.metric',
          correlationId,
          metric: 'charges',
          status: charge.status,
          value: 1,
        });
      }
    }
    // The search has no guaranteed order: the reason shown is the one of the latest settled charge.
    const latest = payments
      .filter((payment) => toChargeStatus(payment.payment) !== 'pending')
      .sort(
        (a, b) => (Date.parse(b.date_created ?? '') || 0) - (Date.parse(a.date_created ?? '') || 0),
      )[0];
    const lastRejected = latest && toChargeStatus(latest.payment) === 'rejected' ? latest : null;
    const status = toSubscriptionStatus(remote.status) ?? subscription.status;
    // Pausada, Mercado Pago puede no informar el próximo cobro: se conserva el anterior (HU-43, CA7).
    const nextChargeAt = remote.next_payment_date
      ? new Date(remote.next_payment_date)
      : status === 'paused'
        ? (subscription.nextChargeAt ?? null)
        : null;
    await db.subscription.update({
      where: { id: subscription.id },
      data: {
        status,
        nextChargeAt,
        lastFailureReason:
          status === 'authorized' ? null : (lastRejected?.payment?.status_detail ?? null),
        // Cancelled on Mercado Pago's side after being active: not an abandoned checkout, get() shows it.
        ...(status === 'cancelled' &&
        (subscription.status === 'authorized' || subscription.status === 'paused') &&
        !subscription.cancelRequestedAt
          ? { cancelRequestedAt: this.clock.now() }
          : {}),
      },
    });
    if (
      reconciliation &&
      (status !== subscription.status ||
        subscription.nextChargeAt?.toISOString() !== nextChargeAt?.toISOString())
    ) {
      this.logger.error({
        event: 'subscription.reconciliation_diff',
        correlationId,
        subscriptionId: subscription.id,
        before: { status: subscription.status, nextChargeAt: subscription.nextChargeAt },
        corrected: { status, nextChargeAt: remote.next_payment_date ?? null },
      });
    }
    if (status !== subscription.status) {
      this.logger.log({
        event: 'subscription.metric',
        correlationId,
        metric: 'subscriptions',
        status,
        value: 1,
      });
    }
    return status === 'authorized' && subscription.status === 'pending';
  }

  /**
   * HU-42: the service keeps running until the end of the paid cycle. The debit is paused (not
   * cancelled) in Mercado Pago so the admin can still revert; a pending checkout has no paid
   * cycle and is dropped right away.
   */
  async cancel(
    companyId: string,
    userId: string,
    reason: string | undefined,
  ): Promise<SubscriptionResponse> {
    const db = this.prisma.tenantPrisma;
    const open = await db.subscription.findFirst({
      where: { companyId, status: { in: OPEN_STATUSES } },
    });
    if (!open) throw new NotFoundException('No hay una suscripción para cancelar');
    if (open.cancelAt) throw new ConflictException('La suscripción ya está cancelada');
    if (open.status === 'pending') {
      await this.cancelPending(open.id, open.mpPreapprovalId, {
        create: {
          companyId,
          type: 'cancellation',
          planId: open.planId,
          adminId: userId,
          effectiveAt: this.clock.now(),
          reason,
        },
      });
      return this.get(companyId);
    }
    if (open.status !== 'authorized' || !open.mpPreapprovalId) {
      throw new ConflictException('La suscripción no se puede cancelar en este estado');
    }
    // The next charge date is where the paid cycle ends; refresh it before relying on it.
    await this.syncPreapproval(open.mpPreapprovalId);
    await db.$transaction(
      async (tx) => {
        // Serialize cancellation with plan changes and guard-slot mutations.
        await tx.company.update({ where: { id: companyId }, data: { id: companyId } });
        const fresh = await tx.subscription.findUniqueOrThrow({ where: { id: open.id } });
        if (fresh.cancelAt) throw new ConflictException('La suscripción ya está cancelada');
        const now = this.clock.now();
        const cancelAt = fresh.nextChargeAt && fresh.nextChargeAt > now ? fresh.nextChargeAt : now;
        await this.planChanges.clearDowngrade(fresh, tx as unknown as Prisma.TransactionClient);
        // A pending upgrade payment can no longer be applied once the subscription is cancelled.
        await tx.planChangePayment.updateMany({
          where: { subscriptionId: open.id, status: 'pending' },
          data: { status: 'rejected', rejectionReason: 'La suscripción fue cancelada.' },
        });
        if (!fresh.mpPreapprovalId)
          throw new ConflictException('Falta la suscripción en Mercado Pago.');
        await this.mercadoPago.setPreapprovalStatus(fresh.mpPreapprovalId, 'paused');
        await tx.subscription.update({
          where: { id: open.id },
          data: {
            status: 'paused',
            cancelAt,
            cancelReason: reason ?? null,
            cancelRequestedAt: now,
            cancelRequestedById: userId,
            changes: {
              create: {
                companyId,
                type: 'cancellation',
                planId: fresh.planId,
                adminId: userId,
                effectiveAt: cancelAt,
                reason,
              },
            },
          },
        });
      },
      { timeout: 120_000 },
    );
    return this.get(companyId);
  }

  async revertCancellation(companyId: string, adminId: string): Promise<SubscriptionResponse> {
    const db = this.prisma.tenantPrisma;
    const scheduled = await db.subscription.findFirst({
      where: { companyId, status: 'paused', cancelAt: { not: null } },
    });
    if (!scheduled?.cancelAt || !scheduled.mpPreapprovalId) {
      throw new NotFoundException('No hay una cancelación para revertir');
    }
    if (scheduled.cancelAt <= this.clock.now()) {
      throw new ConflictException('El ciclo pagado ya terminó: volvé a suscribirte');
    }
    await this.mercadoPago.setPreapprovalStatus(scheduled.mpPreapprovalId, 'authorized');
    await db.subscription.update({
      where: { id: scheduled.id },
      data: {
        status: 'authorized',
        cancelAt: null,
        cancelReason: null,
        cancelRequestedAt: null,
        cancelRequestedById: null,
        changes: {
          create: {
            companyId,
            type: 'cancellation_reverted',
            planId: scheduled.planId,
            adminId,
            effectiveAt: this.clock.now(),
          },
        },
      },
    });
    return this.get(companyId);
  }

  async finishDueCancellation(subscription: {
    id: string;
    companyId: string;
    status: SubscriptionStatus;
    cancelAt: Date | null;
    mpPreapprovalId: string | null;
  }): Promise<void> {
    if (!subscription.cancelAt || subscription.status === 'cancelled') return;
    if (subscription.cancelAt > this.clock.now()) return;
    if (subscription.mpPreapprovalId) {
      // If Mercado Pago fails, the row stays paused and the next read retries.
      await this.mercadoPago.cancelPreapproval(subscription.mpPreapprovalId);
    }
    // Only an active account is suspended by the cancellation: a trial keeps running until it
    // ends and a grace until it expires, and each has its own sweep to suspend the account.
    if ((await this.account.get(subscription.companyId)).status === 'active')
      await this.account.transition({
        companyId: subscription.companyId,
        to: 'suspended',
        reason: 'cancelled',
      });
    await this.prisma.systemPrisma.subscription.update({
      where: { id: subscription.id, companyId: subscription.companyId },
      data: { status: 'cancelled' },
    });
    subscription.status = 'cancelled';
  }

  private async cancelPending(
    id: string,
    mpPreapprovalId: string | null,
    history?: { create: Prisma.SubscriptionChangeUncheckedCreateWithoutSubscriptionInput },
  ): Promise<void> {
    if (mpPreapprovalId) {
      await this.mercadoPago.cancelPreapproval(mpPreapprovalId).catch((error: unknown) => {
        this.logger.warn(
          `No se pudo cancelar ${mpPreapprovalId} en Mercado Pago: ${String(error)}`,
        );
      });
    }
    await this.prisma.tenantPrisma.subscription.update({
      where: { id },
      data: { status: 'cancelled', ...(history ? { changes: history } : {}) },
    });
  }
}
