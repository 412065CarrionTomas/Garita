import { ConflictException, Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Prisma, type SubscriptionCharge } from '../../generated/prisma/client';
import type { Env } from '../../config/env';
import type { AccountStatePort } from '../../common/ports/account-state.port';
import type { PrismaService } from '../prisma/prisma.service';
import type { ResendInvitationMailer } from '../users/email.service';
import {
  MercadoPagoRejectedError,
  type MercadoPagoClient,
  type MercadoPagoPayment,
} from './mercadopago.client';
import { GraceService } from './grace.service';

function fixture(status = 'active') {
  let now = new Date('2030-12-01T15:00:00Z');
  const company = {
    id: 'company',
    accountStatus: status,
    graceChargeId: null as string | null,
    suspensionReason: null as string | null,
    graceEndsAt: null as Date | null,
    graceRemindersSent: [] as number[],
    timezone: 'America/Argentina/Buenos_Aires',
  };
  const charge = {
    id: 'charge',
    companyId: 'company',
    subscriptionId: 'sub',
    status: 'rejected',
    mpAuthorizedPaymentId: 'invoice',
    amount: new Prisma.Decimal('45000.00'),
    gracePaidPaymentId: null as string | null,
    gracePreferenceId: null as string | null,
    graceInitPoint: null as string | null,
    gracePreferenceExpiresAt: null as Date | null,
    mpPaymentId: 'debit',
  };
  const db = {
    company: {
      findUniqueOrThrow: jest.fn().mockImplementation(() => Promise.resolve(company)),
      findMany: jest.fn().mockResolvedValue([company]),
      update: jest.fn().mockImplementation(({ data }: { data: Record<string, unknown> }) => {
        const { graceRemindersSent, ...rest } = data;
        Object.assign(company, rest);
        if (Array.isArray(graceRemindersSent))
          company.graceRemindersSent = graceRemindersSent as number[];
        else if (graceRemindersSent)
          company.graceRemindersSent.push((graceRemindersSent as { push: number }).push);
        return Promise.resolve(company);
      }),
    },
    subscriptionCharge: {
      findUniqueOrThrow: jest.fn().mockImplementation(() => Promise.resolve(charge)),
      findFirstOrThrow: jest.fn().mockImplementation(() => Promise.resolve(charge)),
      findUnique: jest.fn().mockImplementation(() => Promise.resolve(charge)),
      update: jest
        .fn()
        .mockImplementation(({ data }: { data: object }) =>
          Promise.resolve(Object.assign(charge, data)),
        ),
    },
    subscription: { findUniqueOrThrow: jest.fn().mockResolvedValue({ status: 'authorized' }) },
    user: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ id: 'admin', firstName: 'Ana', email: 'ana@example.invalid' }]),
    },
    $executeRaw: jest.fn(),
  };
  const prisma = {
    tenantPrisma: db,
    systemPrisma: {
      ...db,
      $transaction: async (run: (tx: typeof db) => Promise<unknown>) => run(db),
    },
  };
  const account = {
    get: jest.fn().mockImplementation(() => Promise.resolve({ status: company.accountStatus })),
    transition: jest.fn().mockImplementation((input: { to: string; graceEndsAt?: Date }) => {
      company.accountStatus = input.to;
      company.graceEndsAt = input.graceEndsAt ?? null;
      return Promise.resolve();
    }),
  };
  const mailer = { sendGraceReminder: jest.fn().mockResolvedValue({ id: 'mail' }) };
  const mp = {
    getAuthorizedPayment: jest.fn().mockResolvedValue({
      id: 'invoice',
      preapproval_id: 'mp',
      transaction_amount: '45000.00',
      payment: { status: 'rejected' },
    }),
    searchGracePayments: jest.fn().mockResolvedValue([]),
    createPreference: jest.fn().mockResolvedValue({ id: 'pref', initPoint: 'https://mp.test/pay' }),
  };
  const service = new GraceService(
    prisma as unknown as PrismaService,
    account as unknown as AccountStatePort,
    mailer as unknown as ResendInvitationMailer,
    mp as unknown as MercadoPagoClient,
    { get: () => 'https://web.test' } as unknown as ConfigService<Env, true>,
    { now: () => now },
  );
  const reject = () => service.rejected(charge as unknown as SubscriptionCharge);
  const approve = () => service.approved(charge as unknown as SubscriptionCharge);
  const payment: MercadoPagoPayment = {
    id: 'one-time',
    external_reference: 'grace:charge',
    status: 'approved',
    transaction_amount: '45000.00',
    currency_id: 'ARS',
  };
  return {
    service,
    company,
    charge,
    db,
    account,
    mailer,
    mp,
    payment,
    reject,
    approve,
    setNow: (date: string) => {
      now = new Date(date);
    },
  };
}

describe('HU-30 gracia', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('HU-43 reuses the complete rejected cycle after grace expiry and reactivates idempotently', async () => {
    const f = fixture();
    await f.reject();
    f.company.accountStatus = 'suspended';
    f.company.suspensionReason = 'grace_expired';
    f.setNow('2030-12-20T12:00:00Z');
    await f.service.retry('company');
    expect(f.mp.createPreference).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: '45000.00',
        externalReference: 'grace:charge',
        expiresAt: new Date('2030-12-21T12:00:00Z'),
      }),
    );
    await f.service.oneTimePayment(f.payment);
    await f.service.oneTimePayment(f.payment);
    expect(f.company.accountStatus).toBe('active');
    expect(f.account.transition).toHaveBeenCalledTimes(2);
    expect(f.account.transition).toHaveBeenLastCalledWith({ companyId: 'company', to: 'active' });
  });
  it('CA1/CA2: 1/12 hasta 8/12 a las 23:59 locales; repetición y segundo rechazo no reinician', async () => {
    const f = fixture();
    await f.reject();
    expect(f.company.graceEndsAt?.toISOString()).toBe('2030-12-09T02:59:00.000Z');
    await f.reject();
    f.charge.id = 'second';
    await f.reject();
    expect(f.account.transition).toHaveBeenCalledTimes(1);
    expect(f.mailer.sendGraceReminder).toHaveBeenCalledTimes(1);
    expect(f.mailer.sendGraceReminder).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: '45000.00',
        endsAt: new Date('2030-12-09T02:59:00Z'),
        daysLeft: 0,
      }),
    );
  });
  it.each(['trial', 'suspended'])('no modifica %s ante un rechazo', async (state) => {
    const f = fixture(state);
    await f.reject();
    expect(f.account.transition).not.toHaveBeenCalled();
    expect(f.mailer.sendGraceReminder).not.toHaveBeenCalled();
  });
  it('CA2: 3 días y último día se envían una sola vez a administradores activos', async () => {
    const f = fixture();
    await f.reject();
    for (const date of ['2030-12-06T15:00:00Z', '2030-12-08T15:00:00Z']) {
      f.setNow(date);
      await f.service.sweep();
      await f.service.sweep();
    }
    expect(
      f.mailer.sendGraceReminder.mock.calls.map(
        ([input]: [{ daysLeft: number }]) => input.daysLeft,
      ),
    ).toEqual([0, 3, 1]);
    expect(f.db.user.findMany).toHaveBeenCalledWith({
      where: { companyId: 'company', role: 'admin', status: 'active' },
    });
  });
  it('CA3: aprobación automática limpia la gracia; una entrega repetida no activa dos veces', async () => {
    const f = fixture();
    await f.reject();
    f.charge.status = 'approved';
    await f.approve();
    await f.approve();
    expect(f.company.accountStatus).toBe('active');
    expect(f.company.graceRemindersSent).toEqual([]);
    expect(f.account.transition).toHaveBeenCalledTimes(2);
  });
  it('CA4: no vence antes de las 23:59 y vence con grace_expired', async () => {
    const f = fixture();
    await f.reject();
    f.setNow('2030-12-09T02:58:59Z');
    await f.service.sweep();
    expect(f.company.accountStatus).toBe('grace');
    f.setNow('2030-12-09T02:59:00Z');
    await f.service.sweep();
    expect(f.account.transition).toHaveBeenLastCalledWith({
      companyId: 'company',
      to: 'suspended',
      reason: 'grace_expired',
    });
    expect(f.company.graceRemindersSent).toEqual([]);
  });
  it('reutiliza enlace sin pago iniciado, vence en 24 horas y consulta el estado remoto', async () => {
    const f = fixture();
    await f.reject();
    const first = await f.service.retry('company');
    expect(first.expiresAt).toBe('2030-12-02T15:00:00.000Z');
    expect(await f.service.retry('company')).toEqual(first);
    expect(f.mp.createPreference).toHaveBeenCalledTimes(1);
    expect(f.mp.getAuthorizedPayment).toHaveBeenCalledTimes(2);
  });
  it('limita preferencia al fin de gracia y no reintenta después', async () => {
    const f = fixture();
    await f.reject();
    f.setNow('2030-12-08T23:00:00Z');
    expect((await f.service.retry('company')).expiresAt).toBe('2030-12-09T02:59:00.000Z');
    f.setNow('2030-12-09T03:00:00Z');
    await expect(f.service.retry('company')).rejects.toBeInstanceOf(ConflictException);
  });
  it.each(['pending', 'in_process', 'authorized'])(
    '409 con débito remoto %s aunque lo guardado diga rechazado',
    async (status) => {
      const f = fixture();
      await f.reject();
      f.mp.getAuthorizedPayment.mockResolvedValue({ payment: { status } });
      await expect(f.service.retry('company')).rejects.toBeInstanceOf(ConflictException);
      expect(f.mp.createPreference).not.toHaveBeenCalled();
    },
  );
  it('409 con pago único pendiente y ante resultado desconocido de creación', async () => {
    const f = fixture();
    await f.reject();
    f.mp.searchGracePayments.mockResolvedValueOnce([{ status: 'pending' }]);
    await expect(f.service.retry('company')).rejects.toThrow('pendiente');
    f.mp.createPreference.mockRejectedValueOnce(new Error('timeout'));
    await expect(f.service.retry('company')).rejects.toThrow('timeout');
    await expect(f.service.retry('company')).rejects.toThrow('confirmando');
    expect(f.mp.createPreference).toHaveBeenCalledTimes(1);
  });
  it('un rechazo definitivo de Mercado Pago libera el intento y permite reintentar de inmediato', async () => {
    const f = fixture();
    await f.reject();
    f.mp.createPreference.mockRejectedValueOnce(new MercadoPagoRejectedError());
    await expect(f.service.retry('company')).rejects.toBeInstanceOf(MercadoPagoRejectedError);
    expect((await f.service.retry('company')).expiresAt).toBe('2030-12-02T15:00:00.000Z');
    expect(f.mp.createPreference).toHaveBeenCalledTimes(2);
    expect(f.mp.createPreference).toHaveBeenLastCalledWith(
      expect.objectContaining({ expiresAt: new Date('2030-12-02T15:00:00.000Z') }),
    );
  });
  it('pago único aprobado es idempotente; pago rechazado no modifica la cuenta', async () => {
    const f = fixture();
    await f.reject();
    await f.service.retry('company');
    await f.service.oneTimePayment({ ...f.payment, status: 'rejected' });
    expect(f.company.accountStatus).toBe('grace');
    await f.service.oneTimePayment(f.payment);
    await f.service.oneTimePayment(f.payment);
    expect(f.company.accountStatus).toBe('active');
    expect(f.charge.gracePaidPaymentId).toBe('one-time');
    expect(f.account.transition).toHaveBeenCalledTimes(2);
  });
  it.each(['automatic-first', 'one-time-first'])(
    'doble cobro %s registra ambos ids sin otra transición',
    async (order) => {
      const log = jest.spyOn(Logger.prototype, 'error').mockImplementation();
      const f = fixture();
      await f.reject();
      await f.service.retry('company');
      if (order === 'automatic-first') {
        f.charge.status = 'approved';
        await f.approve();
        await f.service.oneTimePayment(f.payment);
      } else {
        await f.service.oneTimePayment(f.payment);
        f.charge.status = 'approved';
        await f.approve();
      }
      expect(log).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'subscription.double_charge',
          companyId: 'company',
          chargeId: 'charge',
          debitPaymentId: 'debit',
          oneTimePaymentId: 'one-time',
        }),
      );
      expect(f.account.transition).toHaveBeenCalledTimes(2);
    },
  );
  it.each([{ transaction_amount: '1.00' }, { currency_id: 'USD' }])(
    'rechaza monto o moneda distintos',
    async (invalid) => {
      const f = fixture();
      await f.reject();
      await f.service.retry('company');
      await expect(f.service.oneTimePayment({ ...f.payment, ...invalid })).rejects.toThrow(
        'monto o moneda',
      );
      expect(f.company.accountStatus).toBe('grace');
    },
  );
  it('correo fallido se reintenta sin reiniciar la gracia y el barrido propaga el error', async () => {
    const f = fixture();
    f.mailer.sendGraceReminder.mockRejectedValueOnce(new Error('mail'));
    await expect(f.reject()).rejects.toThrow('mail');
    const end = f.company.graceEndsAt;
    await f.reject();
    expect(f.company.graceEndsAt).toBe(end);
    expect(f.company.graceRemindersSent).toEqual([0]);
    f.setNow('2030-12-06T15:00:00Z');
    f.mailer.sendGraceReminder.mockRejectedValueOnce(new Error('mail'));
    await expect(f.service.sweep()).rejects.toThrow('barrido');
    await f.service.sweep();
    expect(f.company.graceRemindersSent).toEqual([0, 3]);
  });
});

describe('HU-30 ramas de rechazo, pagos únicos, reintento y barrido', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const graceEndsAt = new Date('2030-12-05T02:59:59.000Z');
  const futureExpiry = '2030-12-02T12:00:00.000Z';
  const oneTime = (overrides: Partial<MercadoPagoPayment> = {}): MercadoPagoPayment => ({
    id: 'one-time',
    external_reference: 'grace:charge',
    status: 'approved',
    transaction_amount: '45000.00',
    currency_id: 'ARS',
    ...overrides,
  });
  const inGrace = (f: ReturnType<typeof fixture>) => {
    f.company.accountStatus = 'grace';
    f.company.graceEndsAt = graceEndsAt;
    f.company.graceChargeId = 'charge';
    f.charge.status = 'rejected';
  };

  it('un cobro que ya no está rechazado, pagado o de una suscripción cerrada no abre la gracia', async () => {
    const f = fixture();
    f.charge.status = 'approved';
    await f.reject();
    f.charge.status = 'rejected';
    f.charge.gracePaidPaymentId = 'paid';
    await f.reject();
    f.charge.gracePaidPaymentId = null;
    Object.assign(f.db.subscription, {
      findUniqueOrThrow: jest.fn().mockResolvedValue({ status: 'cancelled' }),
    });
    await f.reject();

    expect(f.db.company.update).not.toHaveBeenCalled();
    expect(f.account.transition).not.toHaveBeenCalled();
  });

  it('una aprobación de un cobro que no está aprobado no activa la cuenta', async () => {
    const f = fixture();
    inGrace(f);
    await f.approve();

    expect(f.account.transition).not.toHaveBeenCalled();
  });

  it('un pago único de un cobro inexistente responde 404', async () => {
    const f = fixture();
    Object.assign(f.db.subscriptionCharge, { findUnique: jest.fn().mockResolvedValue(null) });

    await expect(f.service.oneTimePayment(oneTime())).rejects.toThrow(
      'El cobro de gracia no existe',
    );
  });

  it('repetir el mismo pago ya aplicado no vuelve a activar una cuenta con el cobro aprobado', async () => {
    const f = fixture();
    inGrace(f);
    f.charge.gracePreferenceId = 'pref';
    f.charge.gracePaidPaymentId = 'one-time';
    f.charge.status = 'approved';
    Object.assign(f.db.subscriptionCharge, { findUnique: jest.fn().mockResolvedValue(f.charge) });

    await f.service.oneTimePayment(oneTime());

    expect(f.account.transition).not.toHaveBeenCalled();
  });

  it('un segundo pago distinto sobre un cobro ya pagado se registra como doble cobro', async () => {
    const f = fixture();
    f.charge.gracePreferenceId = 'pref';
    f.charge.gracePaidPaymentId = 'first';
    Object.assign(f.db.subscriptionCharge, { findUnique: jest.fn().mockResolvedValue(f.charge) });
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    await f.service.oneTimePayment(oneTime());

    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'subscription.double_charge' }),
    );
    expect(f.account.transition).not.toHaveBeenCalled();
  });

  it('un pago aplicado a una cuenta suspendida por otra causa lo informa y no la activa', async () => {
    const f = fixture();
    f.company.accountStatus = 'suspended';
    f.company.suspensionReason = 'cancelled';
    f.company.graceChargeId = 'charge';
    f.charge.gracePreferenceId = 'pref';
    Object.assign(f.db.subscriptionCharge, { findUnique: jest.fn().mockResolvedValue(f.charge) });
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    await f.service.oneTimePayment(oneTime());

    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'subscription.grace_payment_after_suspension' }),
    );
    expect(f.account.transition).not.toHaveBeenCalled();
  });

  it('la consulta de método de pago solo responde con la suscripción de la empresa', async () => {
    const f = fixture();
    Object.assign(f.db.subscription, {
      findFirst: jest.fn().mockResolvedValue({ companyId: 'company' }),
    });

    await expect(f.service.paymentMethod('company')).resolves.toEqual({
      url: expect.any(String) as unknown,
    });
    Object.assign(f.db.subscription, {
      findFirst: jest.fn().mockResolvedValue({ companyId: 'otra' }),
    });
    await expect(f.service.paymentMethod('company')).rejects.toThrow(
      'No hay una suscripción abierta',
    );
  });

  it('reintentar cuando Mercado Pago ya aprobó el cobro responde conflicto', async () => {
    const f = fixture();
    inGrace(f);
    f.mp.getAuthorizedPayment.mockResolvedValueOnce({
      id: 'invoice',
      payment: { status: 'approved' },
    });

    await expect(f.service.retry('company')).rejects.toThrow('El cobro ya fue aprobado');
  });

  it('reintentar sin datos del pago en Mercado Pago lo trata como cobro en proceso', async () => {
    const f = fixture();
    inGrace(f);
    f.mp.getAuthorizedPayment.mockResolvedValueOnce({ id: 'invoice' });

    await expect(f.service.retry('company')).rejects.toThrow('está en proceso');
  });

  it('reintentar con un pago único ya aprobado lo aplica y responde conflicto', async () => {
    const f = fixture();
    inGrace(f);
    f.charge.gracePreferenceId = 'pref';
    f.mp.searchGracePayments.mockResolvedValueOnce([oneTime({ id: 'one-time' })]);

    await expect(f.service.retry('company')).rejects.toThrow(
      'ya fue aprobado; actualizá la cuenta',
    );
    expect(f.account.transition).toHaveBeenCalledWith({ companyId: 'company', to: 'active' });
  });

  it('reintentar con un pago único pendiente que todavía vence espera su resultado', async () => {
    const f = fixture();
    inGrace(f);
    f.mp.searchGracePayments.mockResolvedValueOnce([
      oneTime({ status: 'pending', date_of_expiration: futureExpiry }),
    ]);

    await expect(f.service.retry('company')).rejects.toThrow('pago único pendiente');
  });

  it('un pago único pendiente ya vencido no bloquea el reintento', async () => {
    const f = fixture();
    inGrace(f);
    f.mp.searchGracePayments.mockResolvedValueOnce([
      oneTime({ status: 'pending', date_of_expiration: '2030-11-01T00:00:00.000Z' }),
    ]);

    await expect(f.service.retry('company')).resolves.toMatchObject({
      initPoint: 'https://mp.test/pay',
    });
    expect(f.mp.createPreference).toHaveBeenCalledTimes(1);
  });

  it('reintentar un cobro ya regularizado responde conflicto', async () => {
    const f = fixture();
    inGrace(f);
    f.charge.gracePaidPaymentId = 'paid';

    await expect(f.service.retry('company')).rejects.toThrow('ya fue regularizado');
  });

  it('un enlace vigente sin identificador o sin enlace de pago avisa que se está confirmando', async () => {
    const f = fixture();
    inGrace(f);
    f.charge.gracePreferenceExpiresAt = new Date('2030-12-02T12:00:00.000Z');
    f.charge.gracePreferenceId = null;

    await expect(f.service.retry('company')).rejects.toThrow('Se está confirmando');
  });

  it('el barrido de gracia suspende una cuenta cuyo plazo venció', async () => {
    const f = fixture();
    inGrace(f);
    f.setNow('2030-12-06T12:00:00Z');

    await f.service.sweep();

    expect(f.account.transition).toHaveBeenCalledWith(
      expect.objectContaining({ companyId: 'company', to: 'suspended', reason: 'grace_expired' }),
    );
  });

  it('el barrido omite una empresa que ya no está en gracia', async () => {
    const f = fixture();
    f.company.accountStatus = 'active';

    await f.service.sweep();

    expect(f.account.transition).not.toHaveBeenCalled();
  });

  it('el barrido activa la cuenta cuando el cobro de gracia ya quedó aprobado', async () => {
    const f = fixture();
    inGrace(f);
    f.charge.status = 'approved';

    await f.service.sweep();

    expect(f.account.transition).toHaveBeenCalledWith({ companyId: 'company', to: 'active' });
  });

  it('un día sin recordatorio programado no envía correo al administrador', async () => {
    const f = fixture();
    inGrace(f);
    f.company.graceEndsAt = new Date('2030-12-20T02:59:59.000Z');
    // El aviso de daysLeft 0 sale al rechazar el cobro; sin él pendiente, el barrido lo reenvía.
    f.company.graceRemindersSent = [0];

    await f.service.sweep();

    expect(f.mailer.sendGraceReminder).not.toHaveBeenCalled();
  });

  it('una falla del barrido que no es Error queda registrada y el barrido informa el fallo', async () => {
    const f = fixture();
    inGrace(f);
    Object.assign(f.db.company, {
      findUniqueOrThrow: jest.fn().mockRejectedValueOnce('base caída'),
    });
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    await expect(f.service.sweep()).rejects.toThrow('Falló el barrido de gracia');
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'subscription.grace.failed', error: 'unknown' }),
    );
  });
});
