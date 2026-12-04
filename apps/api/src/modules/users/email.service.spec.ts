import { ResendInvitationMailer } from './email.service';

describe('correo de recordatorio de prueba', () => {
  const input = {
    name: '<Ana>',
    email: 'ana@example.invalid',
    companyId: 'company',
    userId: 'admin',
    daysLeft: 1,
  };
  const config = {
    get: (key: string) =>
      (
        ({
          RESEND_API_KEY: 'fake-key',
          RESEND_FROM: 'Garita <test@example.invalid>',
          WEB_APP_URL: 'https://panel.example.invalid',
        }) as Record<string, string>
      )[key],
  };
  afterEach(() => jest.restoreAllMocks());

  it('envía texto singular, escapa HTML y usa la misma clave idempotente al reintentar', async () => {
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() =>
        Promise.resolve(new Response(JSON.stringify({ id: 'mail' }), { status: 200 })),
      );
    const mailer = new ResendInvitationMailer(config as never);
    await mailer.sendTrialReminder(input);
    await mailer.sendTrialReminder(input);
    const request = fetchMock.mock.calls[0]?.[1];
    if (typeof request?.body !== 'string') throw new Error('Falta el cuerpo del correo');
    const body = JSON.parse(request.body) as { text: string; html: string };
    expect(body.text).toContain('Te queda 1 día de prueba');
    expect(body.text).toContain('https://panel.example.invalid/suscripcion');
    expect(body.html).toContain('&lt;Ana&gt;');
    expect(fetchMock.mock.calls[1]?.[1]?.headers).toEqual(request.headers);
  });
  it('propaga error del proveedor para no marcar el recordatorio enviado', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 503 }));
    await expect(
      new ResendInvitationMailer(config as never).sendTrialReminder(input),
    ).rejects.toThrow('Resend respondió 503');
  });
});

describe('correos: configuración, textos de gracia e invitaciones', () => {
  const configured = {
    get: (key: string) =>
      (
        ({
          RESEND_API_KEY: 'fake-key',
          RESEND_FROM: 'Garita <test@example.invalid>',
          WEB_APP_URL: 'https://panel.example.invalid',
        }) as Record<string, string>
      )[key],
  };
  const unconfigured = { get: () => undefined };
  const grace = {
    name: 'Ana & Lucía',
    email: 'ana@example.invalid',
    companyId: 'company',
    userId: 'admin',
    chargeId: 'charge-1',
    daysLeft: 3,
    endsAt: new Date('2030-12-10T12:00:00.000Z'),
    timezone: 'America/Argentina/Buenos_Aires',
    amount: '45000.00',
  };
  const invitation = {
    name: 'Ana',
    email: 'ana@example.invalid',
    link: 'https://panel.example.invalid/activar',
  };
  const okResponse = () =>
    Promise.resolve(new Response(JSON.stringify({ id: 'mail-1' }), { status: 200 }));
  afterEach(() => jest.restoreAllMocks());

  it.each([
    [
      'sendTrialReminder',
      { name: 'A', email: 'a@x.invalid', companyId: 'c', userId: 'u', daysLeft: 1 },
    ],
    ['sendGraceReminder', grace],
    ['sendInvitation', invitation],
  ] as const)('%s no envía nada si el proveedor no está configurado', async (method, input) => {
    // Si el correo intentara salir igual, el stub lo hace fallar en vez de tocar la red.
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('fetch no esperado'));
    const mailer = new ResendInvitationMailer(unconfigured as never);

    await expect(
      (mailer[method] as (input: unknown) => Promise<unknown>).call(mailer, input),
    ).rejects.toThrow('Resend no está configurado');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('el recordatorio de prueba con varios días indica cuántos quedan', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockImplementation(okResponse);

    await new ResendInvitationMailer(configured as never).sendTrialReminder({
      name: 'Ana',
      email: 'ana@example.invalid',
      companyId: 'company',
      userId: 'admin',
      daysLeft: 5,
    });

    const request = fetchMock.mock.calls[0]?.[1];
    if (typeof request?.body !== 'string') throw new Error('Falta el cuerpo del correo');
    expect((JSON.parse(request.body) as { text: string }).text).toContain(
      'Te quedan 5 días de prueba',
    );
  });

  it.each([
    [0, 'Tu cobro mensual fue rechazado'],
    [1, 'Hoy termina el período de gracia'],
    [3, 'Quedan 3 días de gracia'],
  ])('el recordatorio de gracia con %i días dice: %s', async (daysLeft, reminder) => {
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockImplementation(okResponse);

    await new ResendInvitationMailer(configured as never).sendGraceReminder({ ...grace, daysLeft });

    const request = fetchMock.mock.calls[0]?.[1];
    if (typeof request?.body !== 'string') throw new Error('Falta el cuerpo del correo');
    const body = JSON.parse(request.body) as { text: string; html: string };
    expect(body.text).toContain(reminder);
    expect(body.html).toContain('Ana &amp; Lucía');
  });

  it('un recordatorio de gracia que el proveedor rechaza se informa como fallo', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 400 }));

    await expect(
      new ResendInvitationMailer(configured as never).sendGraceReminder(grace),
    ).rejects.toThrow('Resend respondió 400');
  });

  it('una respuesta exitosa sin id válido no se toma como envío', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));

    await expect(
      new ResendInvitationMailer(configured as never).sendTrialReminder({
        name: 'Ana',
        email: 'ana@example.invalid',
        companyId: 'company',
        userId: 'admin',
        daysLeft: 2,
      }),
    ).rejects.toThrow('Resend respondió 200');
  });

  it('la invitación devuelve el id del proveedor cuando el envío sale bien', async () => {
    jest.spyOn(globalThis, 'fetch').mockImplementation(okResponse);

    await expect(
      new ResendInvitationMailer(configured as never).sendInvitation(invitation),
    ).resolves.toEqual({
      id: 'mail-1',
    });
  });

  // Funciones: un Response solo se puede leer una vez, así que cada prueba recibe el suyo.
  it.each([
    ['cuando el proveedor responde con error', () => new Response('{}', { status: 422 })],
    ['cuando el cuerpo no es un objeto', () => new Response('"texto"', { status: 200 })],
    ['cuando el cuerpo es null', () => new Response('null', { status: 200 })],
    ['cuando el id no es texto', () => new Response('{"id": 7}', { status: 200 })],
    ['cuando no trae id', () => new Response('{}', { status: 200 })],
  ])('la invitación falla %s', async (_label, response) => {
    jest.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(response()));

    await expect(
      new ResendInvitationMailer(configured as never).sendInvitation(invitation),
    ).rejects.toThrow('Resend respondió');
  });
});
