import { Logger } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { Prisma } from '../../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import type { SubscriptionsService } from './subscriptions.service';
import type { GuardSelectionService } from './guard-selection';
import type { MercadoPagoWebhookService } from './mercadopago-webhook.service';
import { MercadoPagoReconciliationProcessor } from './mercadopago-reconciliation.processor';

describe('MercadoPagoReconciliationProcessor', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  function setup() {
    const row = {
      id: 'sub',
      status: 'authorized',
      companyId: 'company',
      mpPreapprovalId: 'mp',
      guardSelection: null,
    };
    const db = {
      subscription: {
        findMany: jest.fn().mockResolvedValue([row]),
        findUniqueOrThrow: jest.fn().mockResolvedValue(row),
      },
      mercadoPagoNotification: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const queue = { add: jest.fn(), upsertJobScheduler: jest.fn() };
    const subscriptions = { syncPreapproval: jest.fn(), finishDueCancellation: jest.fn() };
    const selection = { apply: jest.fn() };
    const webhook = { receive: jest.fn().mockResolvedValue(undefined) };
    const processor = new MercadoPagoReconciliationProcessor(
      { systemPrisma: db } as unknown as PrismaService,
      subscriptions as unknown as SubscriptionsService,
      selection as unknown as GuardSelectionService,
      webhook as unknown as MercadoPagoWebhookService,
      queue as unknown as Queue,
    );
    return { processor, subscriptions, row, queue, db, selection, webhook };
  }
  it('schedules 03:00 Buenos Aires and the five minute pending sweep with fixed identities', async () => {
    const { processor, queue } = setup();
    await processor.onModuleInit();
    expect(queue.upsertJobScheduler).toHaveBeenCalledWith(
      'mercadopago-daily',
      { pattern: '0 3 * * *', tz: 'America/Argentina/Buenos_Aires' },
      expect.anything(),
    );
    expect(queue.upsertJobScheduler).toHaveBeenCalledWith(
      'mercadopago-pending-guards',
      { every: 300_000 },
      expect.anything(),
    );
  });
  it('enqueues independent retryable jobs so a remote failure cannot block remaining subscriptions', async () => {
    const { processor, queue } = setup();
    await processor.process({ id: 'daily', data: { kind: 'daily' } } as Job);
    expect(queue.add).toHaveBeenCalledWith(
      'subscription',
      { kind: 'subscription', id: 'sub' },
      expect.objectContaining({ attempts: 6, backoff: { type: 'custom' } }),
    );
  });
  it('uses exactly the webhook synchronizer with difference logging enabled', async () => {
    const { processor, subscriptions } = setup();
    await processor.process({ id: 'daily-sub', data: { kind: 'subscription', id: 'sub' } } as Job);
    expect(subscriptions.syncPreapproval).toHaveBeenCalledWith('mp', 'daily-sub', undefined, true);
    expect(subscriptions.finishDueCancellation).toHaveBeenCalled();
  });

  it('registra el fin de un cierre programado que cambió el estado de la suscripción', async () => {
    const { processor, subscriptions, row } = setup();
    subscriptions.finishDueCancellation.mockImplementationOnce(() => {
      row.status = 'cancelled';
      return Promise.resolve();
    });
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);

    await processor.process({ id: 'end', data: { kind: 'subscription', id: 'sub' } } as Job);

    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'subscription.cancellation_finished',
        subscriptionId: 'sub',
        before: 'authorized',
      }),
    );
    // Ya cancelada: no se vuelve a sincronizar con Mercado Pago.
    expect(subscriptions.syncPreapproval).not.toHaveBeenCalled();
  });

  it('en la barrida de pendientes aplica la selección de guardias y reprocesa notificaciones recibidas', async () => {
    const { processor, db, selection, webhook } = setup();
    const notification = { id: 'n1', status: 'received' };
    db.mercadoPagoNotification.findMany.mockResolvedValueOnce([notification]);
    db.subscription.findMany.mockResolvedValueOnce([
      { id: 'pausada', status: 'paused', companyId: 'c', guardSelection: { guards: [] } },
      { id: 'activa', status: 'authorized', companyId: 'c', guardSelection: { guards: [] } },
    ]);
    selection.apply.mockRejectedValueOnce('sin detalle');
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    await processor.process({ id: 'pending', data: { kind: 'pending' } } as Job);

    expect(db.subscription.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: 'authorized', guardSelection: { not: Prisma.DbNull } },
      }),
    );
    // Solo la suscripción autorizada recibe la selección; el fallo se registra sin cortar la barrida.
    expect(selection.apply).toHaveBeenCalledTimes(1);
    expect(selection.apply).toHaveBeenCalledWith('activa', 'c', { guards: [] });
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'subscription.guard_selection_failed',
        subscriptionId: 'activa',
        error: 'Error desconocido',
      }),
    );
    expect(webhook.receive).toHaveBeenCalledWith(notification);
  });

  it('en la barrida diaria pagina de a 50 suscripciones con cursor', async () => {
    const { processor, db, queue } = setup();
    const page = (from: number, count: number) =>
      Array.from({ length: count }, (_, i) => ({
        id: `sub-${String(from + i).padStart(3, '0')}`,
        status: 'authorized',
        companyId: 'c',
        mpPreapprovalId: 'mp',
        guardSelection: null,
      }));
    db.subscription.findMany.mockResolvedValueOnce(page(0, 50)).mockResolvedValueOnce(page(50, 3));

    await processor.process({ id: 'daily-paged', data: { kind: 'daily' } } as Job);

    expect(queue.add).toHaveBeenCalledTimes(53);
    const second = (db.subscription.findMany.mock.calls as unknown[][])[1]?.[0] as {
      cursor: { id: string };
      skip: number;
    };
    expect(second).toMatchObject({ cursor: { id: 'sub-049' }, skip: 1 });
  });

  it('rechaza un trabajo con un tipo desconocido', async () => {
    const { processor } = setup();

    await expect(processor.process({ id: 'x', data: { kind: 'otro' } } as Job)).rejects.toThrow();
  });
});
