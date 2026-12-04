import type { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env';
import { ServiceUnavailableException } from '@nestjs/common';
import {
  MercadoPagoClient,
  MercadoPagoRejectedError,
  MercadoPagoRetryableError,
} from './mercadopago.client';

describe('MercadoPagoClient (HTTP simulado)', () => {
  const client = new MercadoPagoClient({ get: () => 'test-token' } as unknown as ConfigService<
    Env,
    true
  >);
  afterEach(() => jest.restoreAllMocks());
  it('crea preferencia y actualiza importe/expiración con decimales JSON exactos', async () => {
    const fetch = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'pref', init_point: 'https://mp.example.invalid/pay' })),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'mp', status: 'authorized' })));
    await expect(
      client.createPreference({
        externalReference: 'plan-change:p',
        title: 'Diferencia',
        amount: '26666.67',
        backUrl: 'https://garita.example.invalid/suscripcion',
        expiresAt: new Date('2030-11-12T12:00:00Z'),
        excludeOffline: true,
      }),
    ).resolves.toEqual({ id: 'pref', initPoint: 'https://mp.example.invalid/pay' });
    expect(fetch.mock.calls[0]?.[1]?.body).toEqual(
      expect.stringContaining('"unit_price":26666.67'),
    );
    expect(fetch.mock.calls[0]?.[1]?.body).toEqual(
      expect.stringContaining('"expiration_date_to":"2030-11-12T12:00:00.000Z"'),
    );
    expect(fetch.mock.calls[0]?.[1]?.body).toEqual(expect.stringContaining('"ticket"'));
    await client.updatePreapprovalAmount('mp', '90000.00');
    expect(fetch.mock.calls[1]?.[1]?.body).toBe(
      '{"auto_recurring":{"transaction_amount":90000,"currency_id":"ARS"}}',
    );
    expect(fetch.mock.calls[1]?.[1]?.method).toBe('PUT');
  });
  it('reads all invoice pages and preserves exact decimal strings', async () => {
    const payment = (id: number) => ({ id, preapproval_id: 'mp', transaction_amount: '123.45' });
    const fetch = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ paging: { total: 2, offset: 0, limit: 1 }, results: [payment(1)] }),
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ paging: { total: 2, offset: 1, limit: 1 }, results: [payment(2)] }),
        ),
      );
    expect(await client.searchAuthorizedPayments('mp')).toMatchObject([
      { id: '1', transaction_amount: '123.45' },
      { id: '2', transaction_amount: '123.45' },
    ]);
    expect(fetch.mock.calls[1]?.[0]).toEqual(expect.stringContaining('offset=1'));
    expect(fetch.mock.calls[0]?.[0]).not.toEqual(expect.stringContaining('limit='));
  });
  it('propagates a 429 with Retry-After to the queue backoff', async () => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('{}', { status: 429, headers: { 'Retry-After': '60' } }));
    await expect(client.getPreapproval('mp')).rejects.toMatchObject({ retryAfterMs: 60_000 });
  });
  it('rejects malformed remote amounts and lets network failures reach the retrying worker', async () => {
    const fetch = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ id: 1, preapproval_id: 'mp', transaction_amount: 'garbage' }),
        ),
      )
      .mockRejectedValueOnce(new TypeError('network'));
    await expect(client.getAuthorizedPayment('1')).rejects.toThrow('Respuesta inesperada');
    await expect(client.getAuthorizedPayment('1')).rejects.toThrow('network');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(new MercadoPagoRetryableError(1000, '429').retryAfterMs).toBe(1000);
  });
});

describe('MercadoPagoClient ramas de configuración, reintentos y alta', () => {
  const preapproval = { id: 'pa', status: 'pending', external_reference: 'ref' };
  const withToken = new MercadoPagoClient({ get: () => 'test-token' } as unknown as ConfigService<
    Env,
    true
  >);
  const withoutToken = new MercadoPagoClient({ get: () => undefined } as unknown as ConfigService<
    Env,
    true
  >);
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('sin token configurado no se llama a Mercado Pago', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch');

    await expect(withoutToken.getPreapproval('pa')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('el alta de suscripción envía la fecha de inicio solo cuando se pide', async () => {
    const fetch = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify(preapproval)))
      .mockResolvedValueOnce(new Response(JSON.stringify(preapproval)));
    const base = {
      reason: 'Plan',
      externalReference: 'ref',
      payerEmail: 'pago@example.com',
      backUrl: 'https://garita.example.invalid/suscripcion',
      amount: 1000,
    };

    await withToken.createPreapproval({ ...base, startDate: new Date('2030-12-01T00:00:00Z') });
    await withToken.createPreapproval(base);

    expect(fetch.mock.calls[0]?.[1]?.body).toEqual(expect.stringContaining('"start_date"'));
    expect(fetch.mock.calls[1]?.[1]?.body).not.toEqual(expect.stringContaining('"start_date"'));
  });

  it('cancelar una suscripción la pasa a estado cancelado', async () => {
    const fetch = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ ...preapproval, status: 'cancelled' })));

    await expect(withToken.cancelPreapproval('pa')).resolves.toMatchObject({ status: 'cancelled' });
    expect(fetch.mock.calls[0]?.[1]?.body).toBe('{"status":"cancelled"}');
  });

  it('un rechazo 4xx no se reintenta y se informa como rechazo', async () => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('{"message":"no"}', { status: 400 }));

    await expect(withToken.getPreapproval('pa')).rejects.toBeInstanceOf(MercadoPagoRejectedError);
  });

  it('un 503 con Retry-After en fecha se convierte en la espera hasta esa fecha', async () => {
    jest.useFakeTimers({ now: new Date('2030-01-01T00:00:00Z') });
    const when = new Date(Date.now() + 30_000).toUTCString();
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('{}', { status: 503, headers: { 'Retry-After': when } }));

    const error = await withToken.getPreapproval('pa').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MercadoPagoRetryableError);
    expect((error as MercadoPagoRetryableError).retryAfterMs).toBe(30_000);
  });

  it('un 429 sin Retry-After usa la espera por defecto', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('{}', { status: 429 }));

    await expect(withToken.getPreapproval('pa')).rejects.toMatchObject({ retryAfterMs: 5000 });
  });

  it('un pago sin campos obligatorios se rechaza como respuesta inesperada', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('{"id": 7}'));

    await expect(withToken.getPayment('7')).rejects.toThrow('Respuesta inesperada');
  });

  it('un pago válido se devuelve tal como lo informa Mercado Pago', async () => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 7, status: 'approved', transaction_amount: '10.00' })),
      );

    await expect(withToken.getPayment('7')).resolves.toMatchObject({ id: '7', status: 'approved' });
  });
});
