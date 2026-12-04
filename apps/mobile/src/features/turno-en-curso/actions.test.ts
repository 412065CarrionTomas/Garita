import { SHIFT_EXECUTION_ERROR_CODES, type ShiftOfflineData } from '@garita/shared';
import { ApiError } from '@/lib/api-client';
import { ShiftExecutionApiError } from './api';
import {
  dismissPanicNotification,
  reconcilePanicNotification,
} from '@/features/panico/bloqueado/notification';
import {
  beginShift,
  finishShift,
  resetShiftActionsForTesting,
  setShiftActionsForTesting,
} from './actions';
jest.mock('@/features/panico/bloqueado/notification', () => ({
  dismissPanicNotification: jest.fn(async () => undefined),
  reconcilePanicNotification: jest.fn(async () => undefined),
  recordLockedPanicFailure: jest.fn(),
}));

const shiftData: ShiftOfflineData = {
  shift: {
    id: 'shift-1',
    siteId: 'site-1',
    siteName: 'Predio',
    startsAt: '2030-01-01T22:00:00.000Z',
    endsAt: '2030-01-02T06:00:00.000Z',
    timezone: 'UTC',
    assignmentId: 'assignment-1',
  },
  rounds: [
    {
      roundId: 'round-1',
      roundVersionId: 'version-1',
      name: 'Perimetral',
      frequencyMinutes: 60,
      windowStartLocal: '00:00',
      windowEndLocal: '01:00',
      graceMinutes: 5,
      checkpointIds: ['point-1'],
    },
  ],
  windows: [
    {
      roundId: 'round-1',
      index: 0,
      startUtc: '2030-01-01T22:00:00.000Z',
      endUtc: '2030-01-02T00:00:00.000Z',
      label: '22:00–00:00',
    },
  ],
  checkpoints: [{ id: 'point-1', name: 'Entrada', qrVersion: 1, nfcUid: null, isIndoor: false }],
  serverTime: { serverNowUtc: '2030-01-01T22:00:00.000Z' },
};

const repo = {
  getSyncMeta: jest.fn(async () => null),
  setSyncMeta: jest.fn(async () => undefined),
  saveShiftData: jest.fn(async () => shiftData),
  getShiftData: jest.fn(async () => shiftData),
  clearShiftData: jest.fn(async () => undefined),
  addPendingEvent: jest.fn(async (_event: unknown) => undefined),
  listPendingEvents: jest.fn(async (_options?: { limit?: number }) => []),
  isPendingEventConfirmed: jest.fn(async () => false),
  getPendingEventRejectReason: jest.fn(async (_id: string): Promise<string | null> => null),
  markPendingEventSent: jest.fn(async () => undefined),
  saveCheckpointRecord: jest.fn(async (rec) => rec as never),
  listCheckpointRecords: jest.fn(async () => []),
  updateCheckpointRecordServerResult: jest.fn(async () => undefined),
};
const start = jest.fn(async () => ({
  status: 'in_progress' as const,
  startedAt: '2030-01-01T22:00:00.000Z',
  lateStartMinutes: null,
  data: shiftData,
}));
const close = jest.fn(async () => ({
  status: 'closed' as const,
  closedAt: '2030-01-02T04:00:00.000Z',
  closedEarly: true,
}));
const redirectToPermissions = jest.fn();
const saveCredential = jest.fn(async () => undefined);
const deleteCredential = jest.fn(async () => undefined);
const triggerSync = jest.fn(async () => undefined);

function setup(overrides: Parameters<typeof setShiftActionsForTesting>[0] = {}) {
  jest.clearAllMocks();
  setShiftActionsForTesting({
    now: () => new Date('2030-01-01T22:00:00.000Z'),
    online: async () => true,
    permissions: async () => 'ok',
    location: async () => ({
      status: 'ok',
      latitude: -34,
      longitude: -58,
      accuracyMeters: 5,
      simulation: 'not_simulated',
      takenAt: '2030-01-01T22:00:00.000Z',
    }),
    uuid: () => '0199c2c6-958d-7a4a-9f4f-f2ca1b852040',
    start,
    close,
    repository: async () => repo as never,
    redirectToPermissions,
    saveCredential,
    deleteCredential,
    triggerSync,
    ...overrides,
  });
}

describe('shift execution actions', () => {
  afterEach(resetShiftActionsForTesting);

  it('blocks start without connection and does not call the API', async () => {
    setup({ online: async () => false });
    await expect(
      beginShift('shift-1', shiftData.shift.startsAt, shiftData.shift.endsAt),
    ).resolves.toMatchObject({
      status: 'error',
      message: 'Necesitás conexión para iniciar el turno',
    });
    expect(start).not.toHaveBeenCalled();
    expect(reconcilePanicNotification).not.toHaveBeenCalled();
  });

  it.each([
    ['red', new TypeError('Network request failed')],
    ['5xx', new ApiError('Falla', 503)],
  ])('con señal y error de %s no lo atribuye a la falta de señal', async (_label, error) => {
    setup({
      start: jest.fn(async () => {
        throw error;
      }),
    });
    const result = await beginShift('shift-1', shiftData.shift.startsAt, shiftData.shift.endsAt);
    expect(result).toMatchObject({ status: 'error' });
    expect('message' in result && result.message).toContain(
      'no se pudo conectar con el servidor de Garita',
    );
  });

  it('una respuesta ilegible del servidor no se presenta como falta de conexión', async () => {
    setup({
      start: jest.fn(async () => {
        throw new ApiError('La respuesta de la API no tiene el formato esperado');
      }),
    });
    await expect(
      beginShift('shift-1', shiftData.shift.startsAt, shiftData.shift.endsAt),
    ).resolves.toMatchObject({
      status: 'error',
      message: 'No pudimos iniciar el turno. Volvé a intentar.',
    });
  });

  it('redirects when permissions are missing and never starts', async () => {
    setup({ permissions: async () => 'location_approximate' });
    await expect(
      beginShift('shift-1', shiftData.shift.startsAt, shiftData.shift.endsAt),
    ).resolves.toMatchObject({ status: 'permissions', permission: 'location_approximate' });
    expect(redirectToPermissions).toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it('does not start another shift while the previous queue still has unsent events', async () => {
    setup({
      repository: async () =>
        ({
          ...repo,
          countPendingEvents: jest.fn(async () => 2),
          listIncidentPhotos: jest.fn(async () => []),
        }) as never,
    });
    await expect(
      beginShift('shift-2', shiftData.shift.startsAt, shiftData.shift.endsAt),
    ).resolves.toMatchObject({ status: 'error' });
    expect(start).not.toHaveBeenCalled();
    expect(saveCredential).not.toHaveBeenCalled();
    expect(triggerSync).toHaveBeenCalled();
  });

  it('starts online, validates and saves the offline shift data and credential', async () => {
    const cred = { token: 'tok-123', expiresAt: '2030-01-08T22:00:00.000Z' };
    setup({
      start: jest.fn(async () => ({
        status: 'in_progress' as const,
        startedAt: '2030-01-01T22:00:00.000Z',
        lateStartMinutes: null,
        data: shiftData,
        credential: cred,
      })),
    });
    await expect(
      beginShift('shift-1', shiftData.shift.startsAt, shiftData.shift.endsAt),
    ).resolves.toMatchObject({ status: 'started', data: shiftData, late: false });
    expect(repo.saveShiftData).toHaveBeenCalledWith(shiftData);
    expect(saveCredential).toHaveBeenCalledWith(cred);
    expect(reconcilePanicNotification).toHaveBeenCalledTimes(1);
  });

  it('reports the stage that failed after the server started, without the token', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const cred = { token: 'tok-secret', expiresAt: '2030-01-08T22:00:00.000Z' };
      const started = jest.fn(async () => ({
        status: 'in_progress' as const,
        startedAt: '2030-01-01T22:00:00.000Z',
        lateStartMinutes: null,
        data: shiftData,
        credential: cred,
      }));
      const begin = () => beginShift('shift-1', shiftData.shift.startsAt, shiftData.shift.endsAt);
      setup({
        start: started,
        saveCredential: jest.fn().mockRejectedValue(new Error('fallo con tok-secret')),
      });
      await expect(begin()).resolves.toMatchObject({ status: 'error', started: true });
      expect(JSON.stringify(warn.mock.calls)).toContain('credencial');
      expect(JSON.stringify(warn.mock.calls)).not.toContain('tok-secret');
      setup({ start: started });
      warn.mockImplementation(() => undefined);
      repo.saveShiftData.mockRejectedValueOnce(new Error('disk full'));
      await expect(begin()).resolves.toMatchObject({ status: 'error', started: true });
      expect(warn).toHaveBeenCalledWith(
        'shift.start_failed',
        expect.objectContaining({ stage: 'base_local', message: 'disk full' }),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('maps reassigned errors and keeps the local expired-end check', async () => {
    setup({
      start: jest
        .fn()
        .mockRejectedValue(new ShiftExecutionApiError(SHIFT_EXECUTION_ERROR_CODES.reassigned)),
    });
    await expect(
      beginShift('shift-1', shiftData.shift.startsAt, shiftData.shift.endsAt),
    ).resolves.toMatchObject({
      status: 'error',
      message: 'Tu turno fue reasignado. Consultá a tu supervisor',
    });
    setup({ now: () => new Date('2030-01-02T07:00:00.000Z') });
    await expect(
      beginShift('shift-1', shiftData.shift.startsAt, shiftData.shift.endsAt),
    ).resolves.toMatchObject({
      status: 'error',
      message: 'Todavía no podés iniciar este turno o el turno ya terminó',
    });
    expect(start).not.toHaveBeenCalled();
  });

  it('HU-34: asks the server before the old 30-minute margin and shows 09:40', async () => {
    const start = jest.fn().mockRejectedValue(
      new ShiftExecutionApiError(SHIFT_EXECUTION_ERROR_CODES.outsideStartMargin, {
        startFrom: '2030-01-01T12:40:00Z',
        timezone: 'America/Argentina/Buenos_Aires',
      }),
    );
    setup({ now: () => new Date('2030-01-01T12:00:00Z'), start });
    await expect(
      beginShift('shift-1', '2030-01-01T16:00:00Z', '2030-01-01T18:00:00Z'),
    ).resolves.toMatchObject({ status: 'error', message: 'Podés iniciarlo desde las 09:40' });
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('requires an early-close reason, then persists before offline send', async () => {
    setup({ now: () => new Date('2030-01-02T04:00:00.000Z'), online: async () => false });
    await expect(finishShift(shiftData, '')).resolves.toMatchObject({ status: 'error' });
    expect(repo.addPendingEvent).not.toHaveBeenCalled();
    await expect(finishShift(shiftData, 'Relevo solicitado')).resolves.toMatchObject({
      status: 'closed_pending',
    });
    expect(repo.addPendingEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'shift_close',
        payload: expect.objectContaining({ reason: 'Relevo solicitado' }),
      }),
    );
    expect(close).not.toHaveBeenCalled();
    expect(dismissPanicNotification).toHaveBeenCalledTimes(1);
  });

  it('a término no manda el motivo que quedó escrito: la API rechaza los de menos de 3', async () => {
    setup({ now: () => new Date(shiftData.shift.endsAt), online: async () => false });
    await finishShift(shiftData, 'ok');
    expect(repo.addPendingEvent).toHaveBeenCalledWith(
      expect.objectContaining({ payload: expect.not.objectContaining({ reason: 'ok' }) }),
    );
  });

  it('H-1: enqueues shift_close and triggers sync without direct close or premature deletion', async () => {
    setup({ now: () => new Date('2030-01-02T04:00:00.000Z') });
    repo.isPendingEventConfirmed.mockResolvedValueOnce(true);
    await expect(finishShift(shiftData, 'Relevo solicitado')).resolves.toEqual({
      status: 'closed',
    });
    // Never calls legacy close endpoint
    expect(close).not.toHaveBeenCalled();
    // Enqueued shift_close
    expect(repo.addPendingEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'shift_close',
        payload: expect.objectContaining({ reason: 'Relevo solicitado' }),
      }),
    );
    // Triggered synchronization
    expect(triggerSync).toHaveBeenCalledTimes(1);
    expect(dismissPanicNotification).toHaveBeenCalledTimes(1);
    // Does not prematurely delete credentials or shift data directly in finishShift
    expect(deleteCredential).not.toHaveBeenCalled();
    expect(repo.clearShiftData).not.toHaveBeenCalled();
  });

  it('si el servidor rechaza el cierre, no lo informa como pendiente de envío', async () => {
    setup({ now: () => new Date('2030-01-02T04:00:00.000Z') });
    repo.getPendingEventRejectReason.mockResolvedValueOnce('El turno no está en curso');

    await expect(finishShift(shiftData, 'Relevo solicitado')).resolves.toEqual({
      status: 'closed_rejected',
    });
  });

  it('H-1: returns closed_pending when shift_close remains pending in queue', async () => {
    repo.listPendingEvents.mockResolvedValueOnce([
      {
        id: '0199c2c6-958d-7a4a-9f4f-f2ca1b852040',
        type: 'shift_close',
        payload: {},
        occurredAtDevice: '2030-01-02T04:00:00.000Z',
        createdAt: '2030-01-02T04:00:00.000Z',
      } as never,
    ]);
    setup({ now: () => new Date('2030-01-02T04:00:00.000Z') });

    await expect(finishShift(shiftData, 'Relevo solicitado')).resolves.toEqual({
      status: 'closed_pending',
    });
    expect(triggerSync).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
  });

  it('H-1: returns closed_pending after a network cut with more than 100 earlier events', async () => {
    const events: {
      id: string;
      type: string;
      payload: unknown;
      occurredAtDevice: string;
      createdAt: string;
    }[] = [];
    repo.addPendingEvent.mockImplementation(async (event: unknown) => {
      events.push(event as (typeof events)[number]);
    });
    repo.listPendingEvents.mockImplementation(
      async ({ limit } = {}) => events.slice(0, limit ?? events.length) as never,
    );
    // The queue absorbs sendBatch's network error and returns after scheduling a retry.
    const syncWithNetworkCut = jest.fn(async () => undefined);
    setup({
      now: () => new Date('2030-01-02T04:00:00.000Z'),
      repository: async () => repo as never,
      triggerSync: syncWithNetworkCut,
    });

    for (let index = 0; index < 101; index++) {
      events.push({
        id: `prior-${index}`,
        type: 'checkpoint_record',
        payload: {},
        occurredAtDevice: `2030-01-02T03:${String(Math.floor(index / 60)).padStart(2, '0')}:${String(index % 60).padStart(2, '0')}.000Z`,
        createdAt: '2030-01-02T03:00:00.000Z',
      });
    }

    await expect(finishShift(shiftData, 'Relevo solicitado')).resolves.toEqual({
      status: 'closed_pending',
    });
    expect(repo.isPendingEventConfirmed).toHaveBeenCalledWith(
      '0199c2c6-958d-7a4a-9f4f-f2ca1b852040',
    );
    expect(repo.listPendingEvents).not.toHaveBeenCalled();
  });

  it('H-1 Scenario TC-16: pending checkpoint records + close online sends records first, then close, and only deletes credentials when queue is empty', async () => {
    const queue: {
      id: string;
      type: string;
      payload: unknown;
      occurredAtDevice: string;
      createdAt: string;
      sent?: boolean;
    }[] = [];
    const sentBatches: { id: string; type: string }[][] = [];
    let credentialDeleted = false;
    let shiftDataCleared = false;

    // Simulate 3 pending checkpoint records taken offline
    for (let i = 1; i <= 3; i++) {
      queue.push({
        id: `point-${i}`,
        type: 'checkpoint_record',
        payload: { recordId: `point-${i}`, checkpointId: `cp-${i}` },
        occurredAtDevice: `2030-01-02T01:00:0${i}.000Z`,
        createdAt: `2030-01-02T01:00:0${i}.000Z`,
      });
    }

    const testRepo = {
      ...repo,
      addPendingEvent: jest.fn(async (event: (typeof queue)[0]) => {
        queue.push(event);
      }),
      listPendingEvents: jest.fn(async () => queue.filter((e) => !e.sent)),
      isPendingEventConfirmed: jest.fn(async () => true),
      countPendingEvents: jest.fn(async () => queue.filter((e) => !e.sent).length),
      markPendingEventSent: jest.fn(async (id: string) => {
        const item = queue.find((e) => e.id === id);
        if (item) item.sent = true;
      }),
      clearShiftData: jest.fn(async () => {
        shiftDataCleared = true;
      }),
    };

    const simulatedDeleteCredential = jest.fn(async () => {
      credentialDeleted = true;
    });

    const simulatedTriggerSync = jest.fn(async () => {
      // Simulate sync-service: reads queue in order
      const pendingBeforeSync = queue.filter((e) => !e.sent);
      sentBatches.push(pendingBeforeSync.map((e) => ({ id: e.id, type: e.type })));

      // Assert shift_close travels AFTER the checkpoint records
      expect(pendingBeforeSync[0]?.type).toBe('checkpoint_record');
      expect(pendingBeforeSync[1]?.type).toBe('checkpoint_record');
      expect(pendingBeforeSync[2]?.type).toBe('checkpoint_record');
      expect(pendingBeforeSync[3]?.type).toBe('shift_close');

      // Assert credentials have NOT been deleted before/during sync
      expect(credentialDeleted).toBe(false);

      // Simulate server confirming all events
      for (const e of pendingBeforeSync) {
        e.sent = true;
      }

      // After queue is empty and shift_close confirmed, sync-service clears shift and deletes credential
      if (queue.every((e) => e.sent)) {
        await testRepo.clearShiftData();
        await simulatedDeleteCredential();
      }
    });

    setup({
      now: () => new Date('2030-01-02T04:00:00.000Z'),
      online: async () => true,
      repository: async () => testRepo as never,
      triggerSync: simulatedTriggerSync,
      deleteCredential: simulatedDeleteCredential,
    });

    const result = await finishShift(shiftData, 'Fin de turno regular');

    expect(result).toEqual({ status: 'closed' });
    expect(testRepo.addPendingEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'shift_close',
      }),
    );
    expect(sentBatches).toHaveLength(1);
    expect(sentBatches[0]).toEqual([
      { id: 'point-1', type: 'checkpoint_record' },
      { id: 'point-2', type: 'checkpoint_record' },
      { id: 'point-3', type: 'checkpoint_record' },
      { id: '0199c2c6-958d-7a4a-9f4f-f2ca1b852040', type: 'shift_close' },
    ]);
    expect(credentialDeleted).toBe(true);
    expect(shiftDataCleared).toBe(true);
  });
});

describe('shift execution actions: caminos de error y respaldo', () => {
  afterEach(resetShiftActionsForTesting);

  it('no inicia otro turno si el anterior todavía tiene fotos de incidente sin enviar', async () => {
    setup({
      repository: async () =>
        ({
          ...repo,
          getShiftData: async () => ({
            ...shiftData,
            shift: { ...shiftData.shift, id: 'shift-anterior' },
          }),
          countPendingEvents: async () => 0,
          listIncidentPhotos: async () => [{ id: 'foto-1' }],
        }) as never,
    });
    await expect(
      beginShift('shift-1', shiftData.shift.startsAt, shiftData.shift.endsAt),
    ).resolves.toMatchObject({
      status: 'error',
      message: expect.stringContaining('Todavía hay registros del turno anterior'),
    });
    expect(triggerSync).toHaveBeenCalledTimes(1);
    expect(start).not.toHaveBeenCalled();
  });

  it('si no se pueden leer los datos locales antes de iniciar, lo informa y no llama a la API', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      setup({
        repository: async () =>
          ({
            ...repo,
            getShiftData: async () => {
              throw new Error('base bloqueada');
            },
          }) as never,
      });
      await expect(
        beginShift('shift-1', shiftData.shift.startsAt, shiftData.shift.endsAt),
      ).resolves.toEqual({
        status: 'error',
        message: 'No pudimos leer los datos guardados en este celular. Volvé a intentar.',
      });
      expect(start).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(
        'shift.start_failed',
        expect.objectContaining({ stage: 'datos_locales', error: 'Error' }),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('reporta un error que no es Error por su tipo, sin volcar mensaje', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      setup({
        start: jest.fn(async () => {
          throw 'corte inesperado';
        }),
      });
      await expect(
        beginShift('shift-1', shiftData.shift.startsAt, shiftData.shift.endsAt),
      ).resolves.toMatchObject({
        status: 'error',
        message:
          'Hay señal, pero no se pudo conectar con el servidor de Garita. Volvé a intentar; si sigue, avisale a tu supervisor',
      });
      expect(warn).toHaveBeenCalledWith('shift.start_failed', {
        stage: 'servidor',
        error: 'string',
      });
    } finally {
      warn.mockRestore();
    }
  });

  it('si el servidor no responde y ya no hay señal, lo informa como falta de conexión', async () => {
    setup({
      online: jest.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false),
      start: jest.fn(async () => {
        throw new TypeError('Network request failed');
      }),
    });
    await expect(
      beginShift('shift-1', shiftData.shift.startsAt, shiftData.shift.endsAt),
    ).resolves.toMatchObject({
      status: 'error',
      message: 'Necesitás conexión para iniciar el turno',
    });
  });

  it('muestra el mensaje de la API cuando el código de error no está mapeado', async () => {
    setup({
      start: jest.fn(async () => {
        throw new ShiftExecutionApiError('CODIGO_NUEVO' as never);
      }),
    });
    await expect(
      beginShift('shift-1', shiftData.shift.startsAt, shiftData.shift.endsAt),
    ).resolves.toEqual({
      status: 'error',
      message: 'No se pudo completar la operación del turno.',
    });
  });

  it('guarda la hora de referencia que devuelve el servidor al iniciar', async () => {
    setup({
      start: jest.fn(async () => ({
        status: 'in_progress' as const,
        startedAt: '2030-01-01T22:00:00.000Z',
        lateStartMinutes: 3,
        data: shiftData,
        serverTime: '2030-01-01T22:00:00.000Z',
      })),
    });
    await expect(
      beginShift('shift-1', shiftData.shift.startsAt, shiftData.shift.endsAt),
    ).resolves.toMatchObject({ status: 'started', late: true });
    expect(repo.setSyncMeta).toHaveBeenCalledWith(
      'time_reference',
      expect.stringContaining('2030-01-01T22:00:00.000Z'),
    );
  });

  it('si la cola falla al cerrar con señal, el cierre queda pendiente de envío', async () => {
    setup({
      triggerSync: jest.fn(async () => {
        throw new Error('cola caída');
      }),
    });
    await expect(finishShift(shiftData, 'Cierre anticipado por corte de luz')).resolves.toEqual({
      status: 'closed_pending',
    });
    expect(repo.addPendingEvent).toHaveBeenCalledTimes(1);
  });
});
