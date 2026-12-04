import { ConflictException, NotFoundException } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/auth.types';
import {
  FOLLOW_UP_TRANSITIONS,
  IncidentClassificationService,
} from './incident-classification.service';

describe('seguimiento de incidentes', () => {
  it('cada acción exige el estado previo correcto', () => {
    expect(FOLLOW_UP_TRANSITIONS.note).toEqual({ from: 'open', to: 'open' });
    expect(FOLLOW_UP_TRANSITIONS.close).toEqual({ from: 'open', to: 'closed' });
    expect(FOLLOW_UP_TRANSITIONS.reopen).toEqual({ from: 'closed', to: 'open' });
  });
});

describe('IncidentClassificationService ramas de cola, listado, detalle y decisiones', () => {
  const NOW = new Date('2030-06-10T12:00:00.000Z');
  const admin = {
    userId: 'admin-1',
    companyId: 'company-1',
    role: 'admin',
    status: 'active',
  } as AuthenticatedUser;
  const supervisor = {
    userId: 'sup-1',
    companyId: 'company-1',
    role: 'supervisor',
    status: 'active',
  } as AuthenticatedUser;
  const guard = (status = 'active') => ({ firstName: 'Pedro', lastName: 'Díaz', status });
  const listRow = (overrides: Record<string, unknown> = {}) => ({
    id: 'inc-1',
    type: 'open_or_forced_access',
    description: 'Puerta forzada',
    occurredAtDevice: new Date('2030-06-10T10:00:00.000Z'),
    trustedAt: null,
    createdAt: new Date('2030-06-10T10:05:00.000Z'),
    classificationStatus: 'pending',
    severity: null,
    followUpStatus: 'none',
    site: { id: 'site-1', name: 'Predio' },
    guard: guard(),
    _count: { photos: 2 },
    ...overrides,
  });
  const detailRow = (overrides: Record<string, unknown> = {}) => ({
    id: 'inc-1',
    siteId: 'site-1',
    shiftId: 'shift-1',
    type: 'open_or_forced_access',
    description: 'Puerta forzada',
    occurredAtDevice: new Date('2030-06-10T10:00:00.000Z'),
    trustedAt: new Date('2030-06-10T10:01:00.000Z'),
    receivedAt: new Date('2030-06-10T10:02:00.000Z'),
    classificationStatus: 'client_visible',
    severity: 'high',
    followUpStatus: 'open',
    latitude: null,
    longitude: null,
    accuracyMeters: null,
    site: { id: 'site-1', name: 'Predio' },
    guard: guard(),
    photos: [{ id: 'ph-1', cloudinaryPublicId: 'cloud-1' }],
    classifications: [],
    followUpActions: [],
    shift: {
      id: 'shift-1',
      startsAt: new Date('2030-06-10T08:00:00.000Z'),
      endsAt: new Date('2030-06-10T16:00:00.000Z'),
      rounds: [],
    },
    ...overrides,
  });

  function setup(
    overrides: {
      findMany?: jest.Mock;
      findFirst?: jest.Mock;
      count?: jest.Mock;
      checkpointFindFirst?: jest.Mock;
      system?: object;
    } = {},
  ) {
    const incident = {
      findMany: overrides.findMany ?? jest.fn().mockResolvedValue([]),
      findFirst: overrides.findFirst ?? jest.fn().mockResolvedValue(detailRow()),
      count: overrides.count ?? jest.fn().mockResolvedValue(0),
    };
    const checkpointRecord = {
      findFirst: overrides.checkpointFindFirst ?? jest.fn().mockResolvedValue(null),
    };
    const tenantPrisma = {
      company: {
        findUniqueOrThrow: jest
          .fn()
          .mockResolvedValue({ timezone: 'America/Argentina/Buenos_Aires' }),
      },
      incident,
      checkpointRecord,
    };
    const systemIncident = {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest.fn().mockResolvedValue({ followUpStatus: 'open' }),
    };
    const tx = {
      incident: systemIncident,
      incidentClassification: { create: jest.fn().mockResolvedValue({}) },
      incidentFollowUpAction: { create: jest.fn().mockResolvedValue({}) },
    };
    const systemPrisma = {
      $transaction: jest.fn((run: (client: typeof tx) => unknown) => run(tx)),
      ...overrides.system,
    };
    const resources = { findOwnedOrThrow: jest.fn().mockResolvedValue({}) };
    const photos = {
      signedUrl: jest.fn((publicId: string, size: string) => `https://img/${publicId}/${size}`),
    };
    const service = new IncidentClassificationService(
      { tenantPrisma, systemPrisma } as never,
      resources as never,
      { now: () => NOW },
      photos as never,
    );
    return { service, incident, checkpointRecord, systemIncident, tx, photos };
  }

  it('la cola cuenta los pendientes del predio elegido y los clasifica en orden de llegada', async () => {
    const { service, incident } = setup({ findMany: jest.fn().mockResolvedValue([listRow()]) });

    const result = await service.queue(admin, 'site-1');

    expect(incident.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          classificationStatus: 'pending',
          siteId: 'site-1',
        }) as unknown,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
    );
    expect(result.items[0]).toMatchObject({ id: 'inc-1', guardName: 'Pedro Díaz', overdue: false });
  });

  it('marca como vencido un pendiente de más de un día y nombra al vigilador dado de baja', async () => {
    const { service } = setup({
      findMany: jest
        .fn()
        .mockResolvedValue([
          listRow({ createdAt: new Date('2030-06-08T10:00:00.000Z'), guard: guard('deactivated') }),
        ]),
    });

    const result = await service.queue(supervisor);

    expect(result.items[0]).toMatchObject({
      overdue: true,
      guardName: 'Pedro Díaz (desactivado)',
    });
  });

  it.each([
    ['tipo:asc', { type: 'asc' }],
    ['predio:desc', { site: { name: 'desc' } }],
    ['gravedad:asc', { severity: { sort: 'asc', nulls: 'last' } }],
    ['fecha:asc', { occurredAtDevice: 'asc' }],
  ])('el listado ordena por %s', async (orden, expected) => {
    const { service, incident } = setup();

    await service.list(admin, { pagina: 1, porPagina: 10, orden } as never);

    expect(incident.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: expect.arrayContaining([expected]) as unknown }),
    );
  });

  it('el listado filtra por rango de fechas, palabras, predio, tipo, clasificación, gravedad y seguimiento', async () => {
    const { service, incident } = setup();

    await service.list(admin, {
      pagina: 2,
      porPagina: 10,
      orden: 'fecha:desc',
      desde: '2030-06-01',
      hasta: '2030-06-10',
      q: 'puerta  díaz',
      predio: 'site-1',
      tipo: 'open_or_forced_access',
      clasificacion: 'pending',
      gravedad: 'high',
      seguimiento: 'open',
    } as never);

    expect(incident.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          siteId: 'site-1',
          type: 'open_or_forced_access',
          classificationStatus: 'pending',
          severity: 'high',
          followUpStatus: 'open',
          // Fechas (con OR por hora confiable) y una cláusula por palabra de "q".
          AND: expect.arrayContaining([
            expect.objectContaining({
              OR: expect.arrayContaining([
                expect.objectContaining({
                  trustedAt: expect.objectContaining({
                    gte: expect.any(Date) as unknown,
                  }) as unknown,
                }) as unknown,
              ]) as unknown,
            }) as unknown,
            expect.objectContaining({
              OR: expect.arrayContaining([
                { description: { contains: 'puerta', mode: 'insensitive' } },
              ]) as unknown,
            }) as unknown,
            expect.objectContaining({
              OR: expect.arrayContaining([
                { description: { contains: 'díaz', mode: 'insensitive' } },
              ]) as unknown,
            }) as unknown,
          ]) as unknown,
        }) as unknown,
        skip: 10,
        take: 10,
      }),
    );
    const listed = (incident.findMany.mock.calls as unknown[][])[0]?.[0] as {
      where: { AND: unknown[] };
    };
    expect(listed.where.AND).toHaveLength(3);
  });

  it('el listado muestra el nombre de quien no es vigilador dado de baja sin marcarlo', async () => {
    const { service } = setup({ findMany: jest.fn().mockResolvedValue([listRow()]) });

    const result = await service.list(admin, {
      pagina: 1,
      porPagina: 10,
      orden: 'fecha:desc',
    } as never);

    expect(result.items[0]?.guardName).toBe('Pedro Díaz');
    expect(result.counts).toEqual({ pending: 0, high: 0, followUpOpen: 0 });
  });

  it('el detalle de un incidente inexistente responde 404', async () => {
    const { service } = setup({ findFirst: jest.fn().mockResolvedValue(null) });

    await expect(service.detail('inc-404', admin)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('el detalle sin hora confiable usa la del celular y muestra ubicación, precisión y última marcación', async () => {
    const { service, checkpointRecord } = setup({
      findFirst: jest.fn().mockResolvedValue(
        detailRow({
          trustedAt: null,
          latitude: '-34.6',
          longitude: '-58.4',
          accuracyMeters: '5',
          shift: {
            id: 'shift-1',
            startsAt: new Date('2030-06-10T08:00:00.000Z'),
            endsAt: new Date('2030-06-10T16:00:00.000Z'),
            rounds: [{ round: { name: 'Perimetral' } }, { round: { name: 'Interior' } }],
          },
        }),
      ),
      checkpointFindFirst: jest
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          occurredAtDevice: new Date('2030-06-10T09:00:00.000Z'),
          trustedAt: null,
          checkpoint: { name: 'Portón' },
        }),
    });

    const result = await service.detail('inc-1', admin);

    expect(result.occurredAt).toEqual(new Date('2030-06-10T10:00:00.000Z'));
    expect(result.location).toEqual({ latitude: -34.6, longitude: -58.4, accuracyMeters: 5 });
    expect(result.shiftContext).toMatchObject({
      roundName: 'Perimetral, Interior',
      lastCheckpoint: { name: 'Portón', at: new Date('2030-06-10T09:00:00.000Z') },
    });
    expect(checkpointRecord.findFirst).toHaveBeenCalledTimes(2);
    expect(result.photos[0]).toEqual({
      id: 'ph-1',
      thumbnailUrl: 'https://img/cloud-1/thumbnail',
      fullUrl: 'https://img/cloud-1/full',
    });
  });

  it('con marcaciones confiables y de celular, la más reciente gana y sin ubicación queda nula', async () => {
    const trustedNewer = {
      occurredAtDevice: new Date('2030-06-10T09:00:00.000Z'),
      trustedAt: new Date('2030-06-10T09:30:00.000Z'),
      checkpoint: { name: 'Confiable' },
    };
    const deviceOlder = {
      occurredAtDevice: new Date('2030-06-10T08:30:00.000Z'),
      trustedAt: null,
      checkpoint: { name: 'Celular' },
    };
    const { service } = setup({
      findFirst: jest.fn().mockResolvedValue(detailRow({ latitude: null })),
      checkpointFindFirst: jest
        .fn()
        .mockResolvedValueOnce(trustedNewer)
        .mockResolvedValueOnce(deviceOlder),
    });

    const result = await service.detail('inc-1', admin);

    expect(result.location).toBeNull();
    expect(result.shiftContext.lastCheckpoint).toEqual({
      name: 'Confiable',
      at: new Date('2030-06-10T09:30:00.000Z'),
    });
  });

  it('con una marcación de celular más reciente que la confiable, esa gana', async () => {
    const trustedOlder = {
      occurredAtDevice: new Date('2030-06-10T07:00:00.000Z'),
      trustedAt: new Date('2030-06-10T07:00:00.000Z'),
      checkpoint: { name: 'Confiable' },
    };
    const deviceNewer = {
      occurredAtDevice: new Date('2030-06-10T09:45:00.000Z'),
      trustedAt: null,
      checkpoint: { name: 'Celular' },
    };
    const { service } = setup({
      findFirst: jest.fn().mockResolvedValue(detailRow()),
      checkpointFindFirst: jest
        .fn()
        .mockResolvedValueOnce(trustedOlder)
        .mockResolvedValueOnce(deviceNewer),
    });

    const result = await service.detail('inc-1', admin);

    expect(result.shiftContext.lastCheckpoint?.name).toBe('Celular');
  });

  it('la línea de tiempo ordena clasificaciones y seguimientos y los relacionados usan la hora que tengan', async () => {
    const { service, incident } = setup({
      findFirst: jest.fn().mockResolvedValue(
        detailRow({
          classifications: [
            {
              id: 'cls-1',
              decidedAt: new Date('2030-06-10T10:30:00.000Z'),
              classification: 'internal',
              severity: 'low',
              requiresFollowUp: true,
              internalComment: 'interno',
              clientNote: null,
              reason: null,
              decidedBy: guard(),
            },
          ],
          followUpActions: [
            {
              id: 'act-1',
              kind: 'note',
              createdAt: new Date('2030-06-10T10:20:00.000Z'),
              text: 'llamé al predio',
              author: guard(),
            },
          ],
        }),
      ),
    });
    incident.findMany.mockResolvedValueOnce([
      {
        id: 'rel-1',
        type: 'open_or_forced_access',
        occurredAtDevice: new Date('2030-06-09T00:00:00.000Z'),
        trustedAt: new Date('2030-06-09T01:00:00.000Z'),
      },
      {
        id: 'rel-2',
        type: 'intrusion',
        occurredAtDevice: new Date('2030-06-08T00:00:00.000Z'),
        trustedAt: null,
      },
    ]);

    const result = await service.detail('inc-1', admin);

    expect(result.timeline.map((entry) => entry.id)).toEqual(['act-1', 'cls-1']);
    expect(result.relatedIncidents).toEqual([
      {
        id: 'rel-1',
        type: 'open_or_forced_access',
        occurredAt: new Date('2030-06-09T01:00:00.000Z'),
      },
      { id: 'rel-2', type: 'intrusion', occurredAt: new Date('2030-06-08T00:00:00.000Z') },
    ]);
  });

  it('decidir sin motivo exige un incidente pendiente y guarda el comentario sin nota cliente vacía', async () => {
    const { service, tx, systemIncident } = setup();

    await service.decide('inc-1', admin, {
      classification: 'client_visible',
      severity: 'high',
      requiresFollowUp: false,
      internalComment: 'ok',
      clientNote: '   ',
    } as never);

    expect(systemIncident.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ classificationStatus: 'pending' }) as unknown,
      }),
    );
    expect(tx.incidentClassification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ clientNote: null }) as unknown,
    });
  });

  it('decidir sobre un incidente que ya no está pendiente responde conflicto', async () => {
    const { service, systemIncident } = setup();
    systemIncident.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(
      service.decide('inc-1', admin, {
        classification: 'internal',
        severity: 'low',
        requiresFollowUp: false,
      } as never),
    ).rejects.toThrow('El incidente ya fue clasificado');
  });

  it('reclasificar un incidente que todavía no fue clasificado responde conflicto distinto', async () => {
    const { service, systemIncident } = setup();
    systemIncident.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(
      service.decide('inc-1', admin, {
        classification: 'internal',
        severity: 'low',
        requiresFollowUp: false,
        reason: 'corrección',
      } as never),
    ).rejects.toThrow('El incidente todavía no fue clasificado');
  });

  it('una decisión que requiere seguimiento abre el seguimiento si no existía', async () => {
    const { service, systemIncident } = setup();

    const result = await service.decide('inc-1', admin, {
      classification: 'internal',
      severity: 'medium',
      requiresFollowUp: true,
    } as never);

    expect(systemIncident.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ followUpStatus: 'none' }) as unknown,
        data: { followUpStatus: 'open' },
      }),
    );
    expect(result.followUpStatus).toBe('open');
  });

  it('cerrar un seguimiento que no está abierto responde conflicto', async () => {
    const { service, systemIncident } = setup();
    systemIncident.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(service.followUp('inc-1', admin, 'close', 'listo')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('cerrar un seguimiento abierto lo pasa a cerrado y guarda la acción', async () => {
    const { service, systemIncident, tx } = setup();

    await service.followUp('inc-1', admin, 'close', 'listo');

    expect(systemIncident.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ followUpStatus: 'open' }) as unknown,
        data: expect.objectContaining({ followUpStatus: 'closed' }) as unknown,
      }),
    );
    expect(tx.incidentFollowUpAction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ kind: 'close', text: 'listo' }) as unknown,
    });
  });

  it('reabrir un seguimiento que no está cerrado responde conflicto', async () => {
    const { service, systemIncident } = setup();
    systemIncident.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(service.followUp('inc-1', admin, 'reopen', 'otra vez')).rejects.toThrow(
      'El seguimiento no está cerrado',
    );
  });

  it('un incidente ajeno o inexistente no se puede decidir ni seguir', async () => {
    const { service } = setup({ findFirst: jest.fn().mockResolvedValue(null) });

    await expect(service.decide('inc-x', admin, {} as never)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.followUp('inc-x', admin, 'note', 'x')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
