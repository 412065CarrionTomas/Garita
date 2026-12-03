import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { PrismaClient } from '../../generated/prisma/client';
import {
  COMPANY_ID_MODELS,
  addSiteAssignmentFilter,
  addClientFilter,
  applySiteAssignmentFilter,
  createTenantPrismaClient,
  INDIRECT_TENANT_MODELS,
  scopeArgs,
  TENANT_MODELS,
} from './tenant-prisma';

describe('registro del aislamiento tenant', () => {
  it('aísla programaciones por empresa y por predio del supervisor', () => {
    expect(
      scopeArgs('ShiftSchedule', 'findMany', { where: { status: 'active' } }, 'norte'),
    ).toEqual({ where: { status: 'active', companyId: 'norte' } });
    expect(
      addSiteAssignmentFilter(
        'ShiftSchedule',
        { where: { id: 'schedule' } },
        { userId: 'supervisor', companyId: 'norte', role: 'supervisor', status: 'active' },
      ),
    ).toEqual({
      where: {
        AND: [{ id: 'schedule' }, { site: { supervisors: { some: { userId: 'supervisor' } } } }],
      },
    });
  });
  it('cubre todos los modelos del schema Prisma con un campo companyId', () => {
    const schema = readFileSync(resolve(process.cwd(), 'prisma/schema.prisma'), 'utf8');
    const schemaTenantModels = [...schema.matchAll(/model\s+(\w+)\s*\{([\s\S]*?)\}/g)]
      .filter((match) => /^\s*companyId\s+/m.test(match[2] ?? ''))
      .map((match) => match[1])
      .sort();

    expect([...COMPANY_ID_MODELS].sort()).toEqual(schemaTenantModels);
    expect(TENANT_MODELS).toEqual(expect.arrayContaining(COMPANY_ID_MODELS));
    const indirectModels = TENANT_MODELS.filter(
      (model) => !(COMPANY_ID_MODELS as readonly string[]).includes(model),
    );
    expect([...indirectModels].sort()).toEqual(Object.keys(INDIRECT_TENANT_MODELS).sort());
    expect(schemaTenantModels).not.toContain('Company');
  });

  it('agrega filtros directos sin acoplar la lógica al nombre del modelo', () => {
    expect(scopeArgs('User', 'findMany', { where: { role: 'guard' } }, 'norte-company')).toEqual({
      where: { role: 'guard', companyId: 'norte-company' },
    });
  });

  it('registra puntos y limita las lecturas del supervisor a predios asignados', () => {
    expect(COMPANY_ID_MODELS).toContain('Checkpoint');
    expect(COMPANY_ID_MODELS).toContain('RoundWindowState');
    expect(COMPANY_ID_MODELS).toContain('RoundReviewDecision');
    expect(COMPANY_ID_MODELS).toContain('Notice');
    expect(COMPANY_ID_MODELS).toContain('NotificationPreference');
    expect(
      scopeArgs('NotificationPreference', 'findMany', { where: { userId: 'me' } }, 'norte'),
    ).toEqual({ where: { userId: 'me', companyId: 'norte' } });
    expect(
      addSiteAssignmentFilter(
        'NotificationPreference',
        { where: { userId: 'me' } },
        { userId: 'me', companyId: 'norte', role: 'supervisor', status: 'active' },
      ),
    ).toEqual({ where: { userId: 'me' } });
    expect(scopeArgs('Checkpoint', 'findMany', { where: { status: 'active' } }, 'norte')).toEqual({
      where: { status: 'active', companyId: 'norte' },
    });
  });

  it('registra etiquetas NFC y las limita por el predio de su punto', () => {
    expect(COMPANY_ID_MODELS).toContain('NfcTag');
    expect(COMPANY_ID_MODELS).toContain('SecureTagSession');
    expect(
      scopeArgs('SecureTagSession', 'findMany', { where: { step: 'started' } }, 'norte'),
    ).toEqual({
      where: { step: 'started', companyId: 'norte' },
    });
    expect(
      addSiteAssignmentFilter(
        'SecureTagSession',
        { where: { step: 'started' } },
        { userId: 'supervisor-1', companyId: 'norte', role: 'supervisor', status: 'active' },
      ),
    ).toEqual({
      where: {
        AND: [
          { step: 'started' },
          { checkpoint: { site: { supervisors: { some: { userId: 'supervisor-1' } } } } },
        ],
      },
    });
    expect(scopeArgs('NfcTag', 'findMany', { where: { status: 'active' } }, 'norte')).toEqual({
      where: { status: 'active', companyId: 'norte' },
    });
    expect(
      addSiteAssignmentFilter(
        'NfcTag',
        { where: { status: 'active' } },
        {
          userId: 'supervisor-1',
          companyId: 'norte',
          role: 'supervisor',
          status: 'active',
        },
      ),
    ).toEqual({
      where: {
        AND: [
          { status: 'active' },
          { checkpoint: { site: { supervisors: { some: { userId: 'supervisor-1' } } } } },
        ],
      },
    });
  });

  it('limita la bitácora de seguimiento a los predios del supervisor', () => {
    expect(COMPANY_ID_MODELS).toContain('IncidentFollowUpAction');
    expect(
      addSiteAssignmentFilter(
        'IncidentFollowUpAction',
        { where: { incidentId: 'i1' } },
        { userId: 'supervisor-1', companyId: 'norte', role: 'supervisor', status: 'active' },
      ),
    ).toEqual({
      where: {
        AND: [
          { incidentId: 'i1' },
          { incident: { site: { supervisors: { some: { userId: 'supervisor-1' } } } } },
        ],
      },
    });
  });

  it('registra rondas y filtra sus lecturas por predios asignados', () => {
    expect(COMPANY_ID_MODELS).toContain('Round');
    expect(
      addSiteAssignmentFilter(
        'Round',
        { where: { status: 'active' } },
        { userId: 'supervisor-1', companyId: 'norte', role: 'supervisor', status: 'active' },
      ),
    ).toEqual({
      where: {
        AND: [
          { status: 'active' },
          { site: { supervisors: { some: { userId: 'supervisor-1' } } } },
        ],
      },
    });
    expect(INDIRECT_TENANT_MODELS).toHaveProperty('RoundVersion');
  });

  it('registra turnos y limita turnos y relaciones a los predios del supervisor', () => {
    expect(COMPANY_ID_MODELS).toContain('Shift');
    expect(INDIRECT_TENANT_MODELS).toHaveProperty('ShiftAssignment');
    expect(INDIRECT_TENANT_MODELS).toHaveProperty('ShiftRound');
    expect(COMPANY_ID_MODELS).toContain('ShiftEvent');
    expect(COMPANY_ID_MODELS).toContain('CheckpointRecord');
    expect(COMPANY_ID_MODELS).toContain('InvalidScanAttempt');
    expect(COMPANY_ID_MODELS).toContain('RecordFlag');
    expect(COMPANY_ID_MODELS).toContain('Incident');
    expect(COMPANY_ID_MODELS).toContain('PanicAlert');
    expect(COMPANY_ID_MODELS).toContain('PanicSmsDelivery');
    expect(scopeArgs('PanicSmsDelivery', 'findMany', {}, 'norte')).toEqual({
      where: { companyId: 'norte' },
    });
    expect(
      addSiteAssignmentFilter(
        'PanicSmsDelivery',
        { where: { alertId: 'panic-1' } },
        { userId: 'supervisor-1', companyId: 'norte', role: 'supervisor', status: 'active' },
      ),
    ).toEqual({
      where: {
        AND: [
          { alertId: 'panic-1' },
          { alert: { site: { supervisors: { some: { userId: 'supervisor-1' } } } } },
        ],
      },
    });
    expect(INDIRECT_TENANT_MODELS).toHaveProperty('PanicAlertEvent');
    expect(
      addSiteAssignmentFilter(
        'PanicAlert',
        { where: { status: 'active' } },
        { userId: 'supervisor-1', companyId: 'norte', role: 'supervisor', status: 'active' },
      ),
    ).toEqual({
      where: {
        AND: [
          { status: 'active' },
          { site: { supervisors: { some: { userId: 'supervisor-1' } } } },
        ],
      },
    });
    expect(COMPANY_ID_MODELS).toContain('IncidentClassification');
    expect(
      addSiteAssignmentFilter(
        'IncidentClassification',
        { where: { incidentId: 'incident-1' } },
        { userId: 'supervisor-1', companyId: 'norte', role: 'supervisor', status: 'active' },
      ),
    ).toEqual({
      where: {
        AND: [
          { incidentId: 'incident-1' },
          { incident: { site: { supervisors: { some: { userId: 'supervisor-1' } } } } },
        ],
      },
    });
    expect(INDIRECT_TENANT_MODELS).toHaveProperty('IncidentPhoto');
    const user = {
      userId: 'supervisor-1',
      companyId: 'norte',
      role: 'supervisor' as const,
      status: 'active' as const,
    };
    expect(addSiteAssignmentFilter('Shift', { where: { status: 'scheduled' } }, user)).toEqual({
      where: {
        AND: [
          { status: 'scheduled' },
          { site: { supervisors: { some: { userId: 'supervisor-1' } } } },
        ],
      },
    });
    expect(
      addSiteAssignmentFilter('RoundWindowState', { where: { status: 'pending' } }, user),
    ).toEqual({
      where: {
        AND: [
          { status: 'pending' },
          { shift: { site: { supervisors: { some: { userId: 'supervisor-1' } } } } },
        ],
      },
    });
    expect(addSiteAssignmentFilter('ShiftAssignment', { where: {} }, user)).toEqual({
      where: {
        AND: [
          {},
          {
            shift: {
              site: { supervisors: { some: { userId: 'supervisor-1' } } },
            },
          },
        ],
      },
    });
    expect(addSiteAssignmentFilter('ShiftEvent', { where: { type: 'start' } }, user)).toEqual({
      where: {
        AND: [
          { type: 'start' },
          { shift: { site: { supervisors: { some: { userId: 'supervisor-1' } } } } },
        ],
      },
    });
    expect(addSiteAssignmentFilter('CheckpointRecord', { where: { method: 'qr' } }, user)).toEqual({
      where: {
        AND: [
          { method: 'qr' },
          { shift: { site: { supervisors: { some: { userId: 'supervisor-1' } } } } },
        ],
      },
    });
    expect(
      addSiteAssignmentFilter('InvalidScanAttempt', { where: { method: 'qr' } }, user),
    ).toEqual({
      where: {
        AND: [
          { method: 'qr' },
          { shift: { site: { supervisors: { some: { userId: 'supervisor-1' } } } } },
        ],
      },
    });
    expect(
      addSiteAssignmentFilter('RecordFlag', { where: { type: 'out_of_range' } }, user),
    ).toEqual({
      where: {
        AND: [
          { type: 'out_of_range' },
          { shift: { site: { supervisors: { some: { userId: 'supervisor-1' } } } } },
        ],
      },
    });
    expect(COMPANY_ID_MODELS).toContain('ShiftCredential');
    expect(COMPANY_ID_MODELS).toContain('SyncBatch');
    expect(COMPANY_ID_MODELS).toContain('ConnectionNotice');
    expect(COMPANY_ID_MODELS).toContain('ShiftSyncState');
    expect(COMPANY_ID_MODELS).toContain('NotificationDevice');
    expect(
      addSiteAssignmentFilter(
        'NotificationDevice',
        { where: { kind: 'web' } },
        {
          userId: 'supervisor-1',
          companyId: 'norte',
          role: 'supervisor',
          status: 'active',
        },
      ),
    ).toEqual({ where: { kind: 'web', userId: 'supervisor-1' } });
    expect(addSiteAssignmentFilter('ShiftCredential', { where: { shiftId: 's-1' } }, user)).toEqual(
      {
        where: {
          AND: [
            { shiftId: 's-1' },
            { shift: { site: { supervisors: { some: { userId: 'supervisor-1' } } } } },
          ],
        },
      },
    );
    expect(
      addSiteAssignmentFilter('RoundReviewDecision', { where: { id: 'decision-1' } }, user),
    ).toEqual({
      where: {
        AND: [
          { id: 'decision-1' },
          {
            windowState: { shift: { site: { supervisors: { some: { userId: 'supervisor-1' } } } } },
          },
        ],
      },
    });
    expect(addSiteAssignmentFilter('SyncBatch', { where: { shiftId: 's-1' } }, user)).toEqual({
      where: {
        AND: [
          { shiftId: 's-1' },
          { shift: { site: { supervisors: { some: { userId: 'supervisor-1' } } } } },
        ],
      },
    });
    expect(
      addSiteAssignmentFilter('ConnectionNotice', { where: { shiftId: 's-1' } }, user),
    ).toEqual({
      where: {
        AND: [
          { shiftId: 's-1' },
          { shift: { site: { supervisors: { some: { userId: 'supervisor-1' } } } } },
        ],
      },
    });
    expect(addSiteAssignmentFilter('ShiftSyncState', { where: { shiftId: 's-1' } }, user)).toEqual({
      where: {
        AND: [
          { shiftId: 's-1' },
          { shift: { site: { supervisors: { some: { userId: 'supervisor-1' } } } } },
        ],
      },
    });
    expect(addSiteAssignmentFilter('Notice', { where: { status: 'open' } }, user)).toEqual({
      where: {
        AND: [{ status: 'open' }, { site: { supervisors: { some: { userId: 'supervisor-1' } } } }],
      },
    });
  });

  it('aísla NoticeView por empresa y predio conservando su clave compuesta', () => {
    const user = {
      userId: 's1',
      companyId: 'norte',
      role: 'supervisor' as const,
      status: 'active' as const,
    };
    expect(COMPANY_ID_MODELS).toContain('NoticeView');
    const args = scopeArgs(
      'NoticeView',
      'findUnique',
      { where: { noticeId_userId: { noticeId: 'n1', userId: 's1' } } },
      'norte',
    );
    expect(applySiteAssignmentFilter('NoticeView', 'findUnique', args, user)).toEqual({
      where: {
        noticeId_userId: { noticeId: 'n1', userId: 's1' },
        companyId: 'norte',
        AND: [
          { noticeId_userId: { noticeId: 'n1', userId: 's1' }, companyId: 'norte' },
          { notice: { site: { supervisors: { some: { userId: 's1' } } } } },
        ],
      },
    });
    const create = { data: { noticeId: 'n1', userId: 's1', companyId: 'sur' } };
    expect(scopeArgs('NoticeView', 'create', create, 'norte')).toEqual({
      data: { ...create.data, companyId: 'norte' },
    });
    expect(applySiteAssignmentFilter('NoticeView', 'createMany', create, user)).toBe(create);
  });

  it('aplica el filtro del supervisor sin romper create ni las operaciones por clave única', () => {
    const user = {
      userId: 'supervisor-1',
      companyId: 'norte',
      role: 'supervisor' as const,
      status: 'active' as const,
    };
    const site = { site: { supervisors: { some: { userId: 'supervisor-1' } } } };
    const create = { data: { companyId: 'norte', siteId: 'site-1' } };
    expect(applySiteAssignmentFilter('Checkpoint', 'create', create, user)).toBe(create);
    for (const operation of ['findUnique', 'update', 'delete', 'upsert'])
      expect(
        applySiteAssignmentFilter('Checkpoint', operation, { where: { id: 'cp-1' } }, user),
      ).toEqual({ where: { id: 'cp-1', AND: [{ id: 'cp-1' }, site] } });
    expect(
      applySiteAssignmentFilter('Checkpoint', 'findMany', { where: { status: 'active' } }, user),
    ).toEqual({ where: { AND: [{ status: 'active' }, site] } });
    expect(applySiteAssignmentFilter('Checkpoint', 'count', {}, user)).toEqual({
      where: { AND: [{}, site] },
    });
  });

  it('falla cerrado ante operaciones tenant no soportadas', () => {
    expect(() => scopeArgs('User', 'futureOperation', {}, 'norte-company')).toThrow(
      'Operación futureOperation no soportada',
    );
  });
});

describe('bloqueo de SQL crudo', () => {
  it('también aplica dentro de una transacción interactiva', () => {
    const tx = { $queryRawUnsafe: jest.fn(), $executeRaw: jest.fn() };
    const extended = {
      $transaction: (callback: (client: typeof tx) => unknown) => callback(tx),
      $queryRaw: jest.fn(),
    };
    const system = { $extends: () => extended } as unknown as PrismaClient;
    const client = createTenantPrismaClient(system, { user: undefined } as never) as unknown as {
      $queryRaw: () => void;
      $transaction: (callback: (client: typeof tx) => unknown) => unknown;
    };
    expect(() => {
      client.$queryRaw();
    }).toThrow('SQL crudo');
    expect(() =>
      client.$transaction((inner) => {
        inner.$queryRawUnsafe();
      }),
    ).toThrow('SQL crudo');
    expect(tx.$queryRawUnsafe).not.toHaveBeenCalled();
  });
});

describe('aislamiento del portal por cliente', () => {
  const user = {
    userId: 'portal-user',
    companyId: 'north',
    role: 'client' as const,
    status: 'active' as const,
    clientId: 'client-a',
  };
  it('HU-40 registra ReportExport y limita consultas de clientes al propio activo sin borrar el intento ajeno', () => {
    expect(COMPANY_ID_MODELS).toContain('ReportExport');
    expect(scopeArgs('ReportExport', 'create', { data: { userId: user.userId } }, 'north')).toEqual(
      { data: { userId: user.userId, companyId: 'north' } },
    );
    expect(addClientFilter('Client', {}, user)).toEqual({
      where: { AND: [{}, { id: 'client-a', status: 'active' }] },
    });
    for (const where of [{ id: 'client-b' }, { status: 'inactive' }, { companyId: 'south' }]) {
      expect(addClientFilter('Client', { where }, user)).toEqual({
        where: { ...where, AND: [where, { id: 'client-a', status: 'active' }] },
      });
    }
  });
  it('HU-40 filtra exportaciones propias aun sin where y rechaza escrituras con otro usuario', () => {
    expect(addClientFilter('ReportExport', {}, user)).toEqual({
      where: { AND: [{}, { userId: user.userId }] },
    });
    const where = { id: 'other-export', userId: 'other-user', companyId: 'north' };
    expect(addClientFilter('ReportExport', { where }, user)).toEqual({
      where: { ...where, AND: [where, { userId: user.userId }] },
    });
    expect(() =>
      addClientFilter('ReportExport', { data: { userId: 'other-user' } }, user, 'create'),
    ).toThrow();
    expect(() =>
      addClientFilter(
        'ReportExport',
        { where: {}, data: { userId: { set: 'other-user' } } },
        user,
        'updateMany',
      ),
    ).toThrow();
    const data = { userId: user.userId, companyId: 'north' };
    expect(addClientFilter('ReportExport', { data }, user, 'create')).toEqual({ data });
    expect(addClientFilter('ReportExport', { data }, user, 'updateMany')).toEqual({
      data,
      where: { AND: [{}, { userId: user.userId }] },
    });
  });
  it('el portal lee y escribe solo su propio diseño y sus fijados', () => {
    for (const model of ['UserViewPreference', 'UserFavorite']) {
      expect(addClientFilter(model, { where: { viewKey: 'v' } }, user, 'findMany')).toEqual({
        where: { viewKey: 'v', AND: [{ viewKey: 'v' }, { userId: user.userId }] },
      });
      expect(() =>
        addClientFilter(model, { data: [{ userId: 'other-user' }] }, user, 'createMany'),
      ).toThrow();
      // Actualizar sin userId en data vale: el where lo acota al usuario.
      const data = { layout: {} };
      expect(addClientFilter(model, { where: {}, data }, user, 'updateManyAndReturn')).toEqual({
        data,
        where: { AND: [{}, { userId: user.userId }] },
      });
      expect(() =>
        addClientFilter(
          model,
          { where: {}, data: { userId: 'other-user' } },
          user,
          'updateManyAndReturn',
        ),
      ).toThrow();
      expect(() =>
        addClientFilter(model, { where: {}, data: { user: { connect: {} } } }, user, 'updateMany'),
      ).toThrow();
    }
  });
  it('conserva el filtro tenant y exige predio y cliente activos aunque se intente otro filtro', () => {
    expect(
      addClientFilter(
        'Site',
        {
          where: {
            companyId: 'north',
            clientId: 'client-b',
            status: 'inactive',
            AND: [{ name: 'A' }],
          },
        },
        user,
      ),
    ).toEqual({
      where: {
        companyId: 'north',
        clientId: 'client-b',
        status: 'inactive',
        AND: [
          { companyId: 'north', clientId: 'client-b', status: 'inactive', AND: [{ name: 'A' }] },
          { clientId: 'client-a', status: 'active', client: { status: 'active' } },
        ],
      },
    });
  });
  it('falla cerrado sin clientId y limita perfil e invitaciones al propio usuario', () => {
    expect(() => addClientFilter('Site', {}, { ...user, clientId: null })).toThrow();
    expect(addClientFilter('User', { where: { id: 'other', companyId: 'north' } }, user)).toEqual({
      where: { id: 'portal-user', companyId: 'north' },
    });
    expect(addClientFilter('Invitation', {}, user)).toEqual({ where: { userId: 'portal-user' } });
    expect(() => addClientFilter('Checkpoint', {}, user)).toThrow();
  });
  it('no modifica los permisos del administrador', () => {
    const args = { where: { status: 'inactive' } };
    expect(addClientFilter('Site', args, { ...user, role: 'admin' })).toBe(args);
  });
  it.each([
    [
      'RoundWindowState',
      {
        shift: {
          site: { clientId: 'client-a', status: 'active', client: { status: 'active' } },
          status: { not: 'cancelled' },
        },
      },
    ],
    [
      'Incident',
      {
        site: { clientId: 'client-a', status: 'active', client: { status: 'active' } },
        classificationStatus: 'client_visible',
      },
    ],
    [
      'PanicAlert',
      {
        site: { clientId: 'client-a', status: 'active', client: { status: 'active' } },
        status: 'resolved',
        outcome: 'real_emergency',
      },
    ],
  ])(
    'HU-28: %s conserva empresa y clave y exige visibilidad aunque el caller intente otro filtro',
    (model, policy) => {
      const where = { id: 'row', companyId: 'north', status: 'active', AND: [{ siteId: 'other' }] };
      expect(addClientFilter(model, { where }, user)).toEqual({
        where: { ...where, AND: [where, policy] },
      });
      expect(() => addClientFilter(model, {}, { ...user, clientId: null })).toThrow();
    },
  );
});

describe('HU-40: el rol cliente solo lee su registro', () => {
  const user = { role: 'client', clientId: 'cliente', userId: 'u' } as never;
  it('rechaza escrituras sobre Client', () => {
    for (const operation of ['update', 'updateMany', 'delete', 'create', 'upsert'])
      expect(() => addClientFilter('Client', { where: {} }, user, operation)).toThrow();
    expect(() => addClientFilter('Client', { where: {} }, user, 'findFirst')).not.toThrow();
  });
});

describe('aislamiento de los cambios de plan', () => {
  it.each(['PlanChangePayment', 'SubscriptionChange'])(
    '%s pertenece únicamente a su empresa',
    (model) => {
      expect(COMPANY_ID_MODELS).toContain(model);
      expect(scopeArgs(model, 'findMany', { where: { companyId: 'otra' } }, 'propia')).toEqual({
        where: { companyId: 'propia' },
      });
    },
  );
});

it('HU-37: los SMS sin empresa y los de otra empresa no entran en la consulta tenant', () => {
  expect(scopeArgs('SmsInbound', 'findMany', { where: { result: 'unknown' } }, 'north')).toEqual({
    where: { result: 'unknown', companyId: 'north' },
  });
});

describe('ramas del aislamiento tenant', () => {
  const supervisor = {
    userId: 'sup',
    companyId: 'norte',
    role: 'supervisor' as const,
    status: 'active' as const,
  };
  const clientUser = {
    userId: 'cli',
    companyId: 'norte',
    role: 'client' as const,
    status: 'active' as const,
    clientId: 'client-1',
  };
  const assignment = { supervisors: { some: { userId: 'sup' } } };
  const siteFilter = { supervisors: { some: { userId: 'sup' } } };

  it.each([
    ['RoundVersion', { round: { site: assignment } }],
    ['PanicAlertEvent', { alert: { site: assignment } }],
    ['IncidentPhotoAuthorization', { incident: { site: assignment } }],
    ['IncidentPhoto', { incident: { site: assignment } }],
  ] as const)('limita %s a los predios asignados al supervisor', (model, clause) => {
    expect(addSiteAssignmentFilter(model, {}, supervisor)).toEqual({
      where: { AND: [{}, clause] },
    });
  });

  it('acota los predios del cliente en where, include y select del supervisor', () => {
    expect(
      addSiteAssignmentFilter(
        'Client',
        { where: { sites: { none: {} } }, select: { sites: { take: 2 } } },
        supervisor,
      ),
    ).toEqual({
      where: { sites: { none: {}, some: { AND: [{}, siteFilter] } } },
      select: { sites: { take: 2, where: { AND: [{}, siteFilter] } } },
    });
    expect(addSiteAssignmentFilter('Client', { include: { sites: false } }, supervisor)).toEqual({
      where: { sites: { some: { AND: [{}, siteFilter] } } },
      include: { sites: false },
    });
    expect(
      addSiteAssignmentFilter(
        'Client',
        { include: { sites: { where: { status: 'active' } } } },
        supervisor,
      ),
    ).toEqual({
      where: { sites: { some: { AND: [{}, siteFilter] } } },
      include: { sites: { where: { AND: [{ status: 'active' }, siteFilter] } } },
    });
  });

  it('restringe las notificaciones y el portal del cliente a lo propio', () => {
    const site = { clientId: 'client-1', status: 'active', client: { status: 'active' } };
    expect(addClientFilter('Site', {}, clientUser)).toEqual({ where: { AND: [{}, site] } });
    expect(addClientFilter('NotificationDevice', { where: { id: 'd' } }, clientUser)).toEqual({
      where: { id: 'd', userId: 'cli' },
    });
    expect(() => addClientFilter('Site', {}, { ...clientUser, clientId: null })).toThrow(
      'El usuario no tiene cliente asociado',
    );
  });

  it('aplica el tenant a creaciones masivas, descarta lo que no es objeto y no toca modelos ajenos', () => {
    expect(scopeArgs('Client', 'createMany', { data: ['raw', { name: 'x' }] }, 'norte')).toEqual({
      data: ['raw', { name: 'x', companyId: 'norte' }],
    });
    expect(scopeArgs('Foo', 'create', { data: { a: 1 } }, 'norte')).toEqual({ data: { a: 1 } });
    expect(scopeArgs('User', 'create', undefined, 'norte')).toBeUndefined();
    expect(scopeArgs('User', 'upsert', undefined, 'norte')).toBeUndefined();
    expect(scopeArgs('Shift', 'findMany', undefined, 'norte')).toBeUndefined();
  });

  it('rechaza crear o administrar empresas fuera de systemPrisma y modelos sin estrategia', () => {
    expect(() => scopeArgs('Company', 'create', {}, 'norte')).toThrow(
      'Las empresas solo se crean con systemPrisma',
    );
    expect(() => scopeArgs('Company', 'upsert', {}, 'norte')).toThrow(
      'Las empresas solo se administran con systemPrisma',
    );
    expect(() => scopeArgs('Ghost', 'findMany', {}, 'norte')).toThrow(
      'Modelo tenant sin estrategia: Ghost',
    );
  });

  describe('validación de pertenencia de modelos indirectos', () => {
    type Handler = (params: {
      model: string;
      operation: string;
      args: unknown;
      query: (args: unknown) => Promise<unknown>;
    }) => Promise<unknown>;

    function captureHandler(system: Record<string, unknown>, user: unknown) {
      const holder: { handler?: Handler } = {};
      const prisma = {
        ...system,
        $extends: (config: { query: { $allModels: { $allOperations: Handler } } }) => {
          holder.handler = config.query.$allModels.$allOperations;
          return config;
        },
      } as unknown as PrismaClient;
      const client = createTenantPrismaClient(prisma, { user } as never);
      if (!holder.handler) throw new Error('la extensión no registró el manejador');
      return { client, run: holder.handler };
    }
    const passThrough = (args: unknown) => Promise.resolve(args);

    it('acepta la escritura cuando el usuario del registro pertenece a la empresa', async () => {
      const userFindMany = jest.fn().mockResolvedValue([{ id: 'u1' }]);
      const { run } = captureHandler({ user: { findMany: userFindMany } }, supervisor);

      const args = { data: { userId: 'u1', usedAt: null } };
      await expect(
        run({ model: 'Invitation', operation: 'update', args, query: passThrough }),
      ).resolves.toBeDefined();
      expect(userFindMany).toHaveBeenCalledWith({
        where: { id: { in: ['u1'] }, companyId: 'norte' },
        select: { id: true },
      });
    });

    it('valida la relación connect y omite la validación si la escritura no cambia la relación', async () => {
      const userFindMany = jest.fn().mockResolvedValue([{ id: 'u1' }]);
      const { run } = captureHandler({ user: { findMany: userFindMany } }, supervisor);

      await run({
        model: 'Invitation',
        operation: 'update',
        args: { data: { user: { connect: { id: 'u1' } } } },
        query: passThrough,
      });
      expect(userFindMany).toHaveBeenCalledTimes(1);

      await run({
        model: 'Invitation',
        operation: 'updateMany',
        args: { data: { usedAt: new Date(0) } },
        query: passThrough,
      });
      expect(userFindMany).toHaveBeenCalledTimes(1);
    });

    it('rechaza una relación sin identificador verificable', async () => {
      const { run } = captureHandler({ user: { findMany: jest.fn() } }, supervisor);

      await expect(
        run({
          model: 'Invitation',
          operation: 'update',
          args: { data: { user: {} } },
          query: passThrough,
        }),
      ).rejects.toThrow('Recurso no encontrado');
      await expect(
        run({
          model: 'Invitation',
          operation: 'update',
          args: { data: { user: { connect: 'u1' } } },
          query: passThrough,
        }),
      ).rejects.toThrow('Recurso no encontrado');
    });

    it('valida cada registro de una creación masiva y descarta los que no son objetos', async () => {
      const shiftFindMany = jest.fn().mockResolvedValue([{ id: 'shift-1' }]);
      const { run } = captureHandler({ shift: { findMany: shiftFindMany } }, supervisor);

      await run({
        model: 'ShiftRound',
        operation: 'createMany',
        args: { data: [null, { shiftId: 'shift-1', roundId: 'r1' }] },
        query: passThrough,
      });
      expect(shiftFindMany).toHaveBeenCalledWith({
        where: { id: { in: ['shift-1'] }, companyId: 'norte' },
        select: { id: true },
      });
    });

    it('rechaza un registro que apunta a un recurso de otra empresa', async () => {
      const { run } = captureHandler(
        { user: { findMany: jest.fn().mockResolvedValue([]) } },
        supervisor,
      );

      await expect(
        run({
          model: 'Invitation',
          operation: 'upsert',
          args: { create: { userId: 'u9' }, update: { usedAt: null }, where: { id: 'i1' } },
          query: passThrough,
        }),
      ).rejects.toThrow('Recurso no encontrado');
    });

    it('falla cerrado si el modelo relacionado no está disponible para el tenant', async () => {
      const { run } = captureHandler({}, supervisor);

      await expect(
        run({
          model: 'Invitation',
          operation: 'update',
          args: { data: { userId: 'u1' } },
          query: passThrough,
        }),
      ).rejects.toThrow('Modelo relacionado no disponible para tenant: User');
    });

    it('acepta argumentos que no son un objeto sin validar ownership', async () => {
      const { run } = captureHandler({}, supervisor);

      await expect(
        run({ model: 'Invitation', operation: 'update', args: 'sin-objeto', query: passThrough }),
      ).resolves.toBe('sin-objeto');
    });

    it('deja pasar el argumento de una transacción que no es una función', () => {
      const client = createTenantPrismaClient(
        {
          $extends: (config: object) => ({ ...config, $transaction: (arg: unknown) => arg }),
        } as unknown as PrismaClient,
        { user: supervisor } as never,
      ) as unknown as { $transaction: (arg: unknown) => unknown };

      expect(client.$transaction(['consulta-1', 'consulta-2'])).toEqual([
        'consulta-1',
        'consulta-2',
      ]);
    });
  });
});
