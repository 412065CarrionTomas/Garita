import { NotificationsProcessor } from './notifications.processor';

// Mocks nuevos en cada prueba: ningún resultado de una prueba llega a la siguiente.
function setup() {
  const activeUsers = jest.fn().mockResolvedValue([{ id: 'supervisor-1' }]);
  const findDevices = jest.fn().mockResolvedValue([
    { token: 'token-web-1', kind: 'web' },
    { token: 'token-app-1', kind: 'app' },
  ]);
  const deleteDevices = jest.fn().mockResolvedValue({ count: 1 });
  const send = jest.fn().mockResolvedValue({
    successCount: 1,
    failureCount: 1,
    responses: [
      { success: true },
      { success: false, error: { code: 'messaging/registration-token-not-registered' } },
    ],
  });
  const processor = new NotificationsProcessor(
    {
      systemPrisma: {
        user: { findMany: activeUsers },
        notificationDevice: { findMany: findDevices, deleteMany: deleteDevices },
      },
    } as never,
    { sendEachForMulticast: send },
    { get: () => 'https://panel.garita.example' } as never,
  );
  const jobWith = (payload: Record<string, unknown>) =>
    ({
      data: { companyId: 'company-1', userIds: ['supervisor-1'], payload },
    }) as Parameters<typeof processor.process>[0];
  return { processor, activeUsers, findDevices, deleteDevices, send, jobWith };
}

describe('NotificationsProcessor', () => {
  const job = {
    data: {
      companyId: 'company-1',
      userIds: ['supervisor-1'],
      payload: { kind: 'round_missed', siteName: 'Depósito Ruta 9', link: '/rondas/1' },
    },
  } as Parameters<NotificationsProcessor['process']>[0];

  it('multicasts to every active recipient device and removes invalid tokens', async () => {
    const { processor, send, deleteDevices } = setup();

    await processor.process(job);

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        tokens: ['token-web-1', 'token-app-1'],
        notification: { title: 'Ronda incumplida', body: 'Depósito Ruta 9' },
        webpush: { fcmOptions: { link: 'https://panel.garita.example/rondas/1' } },
      }),
    );
    expect(deleteDevices).toHaveBeenCalledWith({ where: { token: { in: ['token-app-1'] } } });
  });

  it('does not deliver to a deactivated user', async () => {
    const { processor, activeUsers, findDevices, send } = setup();
    activeUsers.mockResolvedValue([]);
    findDevices.mockResolvedValue([]);

    await processor.process(job);

    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    'shift_unsynced',
    'shift_not_started',
    'shift_closed_early',
    'shift_without_guard',
  ] as const)('delivers %s to staff web devices', async (kind) => {
    const { processor, findDevices } = setup();

    await processor.process({
      data: { ...job.data, payload: { kind, link: '/avisos/1' } },
    } as Parameters<NotificationsProcessor['process']>[0]);

    expect(findDevices).toHaveBeenCalledWith({
      where: { companyId: 'company-1', userId: { in: ['supervisor-1'] } },
    });
  });

  it('rejects extra queue payload fields before sending', async () => {
    const { processor, send } = setup();
    const invalidJob = {
      data: { ...job.data, payload: { ...job.data.payload, address: 'private' } },
    } as unknown as Parameters<NotificationsProcessor['process']>[0];

    await expect(processor.process(invalidJob)).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });

  it('sends a private high-priority shift notice only to app devices', async () => {
    const { processor, findDevices, send } = setup();
    const shiftJob = {
      data: {
        companyId: 'company-1',
        userIds: ['guard-1'],
        priority: 'high',
        payload: {
          kind: 'shift_assigned',
          day: 'sábado',
          time: '21:00',
          body: 'Te asignaron un turno del sábado a las 21:00',
          link: '/turno/shift-1',
        },
      },
    } as Parameters<NotificationsProcessor['process']>[0];

    await processor.process(shiftJob);

    expect(findDevices).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ kind: 'app' }) as unknown }),
    );
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        notification: {
          title: 'Turno asignado',
          body: 'Te asignaron un turno del sábado a las 21:00',
        },
        data: expect.objectContaining({ shiftId: 'shift-1' }) as unknown,
        android: { priority: 'high', notification: { channelId: 'turnos' } },
        apns: { headers: { 'apns-priority': '10' } },
      }),
    );
    expect(JSON.stringify(send.mock.calls[0])).not.toMatch(/Predio|Calle|Pedro/);
  });

  it('quita el token que FCM marca como argumento inválido', async () => {
    const { processor, findDevices, deleteDevices, send, jobWith } = setup();
    findDevices.mockResolvedValue([{ token: 'token-1', kind: 'web' }]);
    send.mockResolvedValue({
      successCount: 0,
      failureCount: 1,
      responses: [{ success: false, error: { code: 'messaging/invalid-argument' } }],
    });

    await processor.process(jobWith({ kind: 'round_missed', link: '/rondas/1' }));

    expect(deleteDevices).toHaveBeenCalledWith({ where: { token: { in: ['token-1'] } } });
  });

  it('un fallo transitorio de FCM reintenta el trabajo con el código de error', async () => {
    const { processor, findDevices, deleteDevices, send, jobWith } = setup();
    findDevices.mockResolvedValue([
      { token: 'token-1', kind: 'web' },
      { token: 'token-2', kind: 'web' },
    ]);
    send.mockResolvedValue({
      successCount: 0,
      failureCount: 2,
      responses: [
        { success: false, error: { code: 'messaging/internal-error' } },
        { success: false },
      ],
    });

    await expect(
      processor.process(jobWith({ kind: 'round_missed', link: '/rondas/1' })),
    ).rejects.toThrow('FCM transient delivery failure: messaging/internal-error,unknown');
    expect(deleteDevices).not.toHaveBeenCalled();
  });

  it('no envía un enlace que salga del origen del panel', async () => {
    const { processor, send, jobWith } = setup();

    await expect(
      processor.process(jobWith({ kind: 'round_missed', link: '//otro.example/rondas/1' })),
    ).rejects.toThrow('Notification link must stay on the panel origin');
    expect(send).not.toHaveBeenCalled();
  });

  it('sin cuerpo ni nombre de predio el aviso sale solo con título', async () => {
    const { processor, findDevices, send, jobWith } = setup();
    findDevices.mockResolvedValue([{ token: 'token-1', kind: 'web' }]);
    send.mockResolvedValue({ successCount: 1, failureCount: 0, responses: [{ success: true }] });

    await processor.process(jobWith({ kind: 'round_missed', link: '/rondas/2' }));

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ notification: { title: 'Ronda incumplida' } }),
    );
  });
});
