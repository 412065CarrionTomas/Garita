import { BadRequestException, Logger, NotFoundException } from '@nestjs/common';
import { PORTAL_VERIFICATION_MESSAGE } from '@garita/shared';
import type { PrismaService } from '../prisma/prisma.service';
import type { ReportsService } from '../reports/reports.service';
import type { IncidentReportsService } from '../reports/incident-reports.service';
import type { PortalService } from '../portal/portal.service';
import type { AuthenticatedUser } from '../auth/auth.types';
import { TenantContext } from '../auth/tenant-context';
import { ReportExportsService } from './report-exports.service';
import { pdfPageTexts } from '../../../test/pdf-text';

it('registra y mide una falla del servicio conservando usuario, rol, predio y período', async () => {
  const create = jest
    .fn<Promise<{ id: string }>, [unknown]>()
    .mockResolvedValue({ id: 'export-failed' });
  const query = jest.fn().mockRejectedValue(new Error('Fallo de consulta'));
  const context = new TenantContext();
  const user = {
    userId: 'supervisor',
    companyId: 'north',
    role: 'supervisor' as const,
    status: 'active' as const,
  };
  const service = new ReportExportsService(
    { tenantPrisma: { reportExport: { create } } } as unknown as PrismaService,
    { report: query } as unknown as ReportsService,
    {} as IncidentReportsService,
    {} as PortalService,
    context,
    { now: () => new Date('2026-11-16T15:00:00Z') },
  );
  const log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  try {
    await expect(
      context.run({ correlationId: 'pdf-failure', user }, () =>
        service.export(
          'rounds',
          { desde: '2026-10-01', hasta: '2026-11-01', predio: 'assigned' },
          user,
        ),
      ),
    ).rejects.toThrow('Fallo de consulta');
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      data: {
        userId: 'supervisor',
        role: 'supervisor',
        siteIds: ['assigned'],
        periodStart: '2026-10-01',
        periodEnd: '2026-11-01',
        reportType: 'rounds',
        result: 'failed',
        correlationId: 'pdf-failure',
      },
    });
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'report_export.metric',
        result: 'failed',
        correlationId: 'pdf-failure',
      }),
    );
  } finally {
    log.mockRestore();
  }
});

const TZ = 'America/Argentina/Buenos_Aires';
const SITE = { id: 'site-1', name: 'Predio Norte' };
const OTHER_SITE = { id: 'site-2', name: 'Predio Sur' };
const RAW_PERIOD = { desde: '2026-10-01', hasta: '2026-11-01', predio: 'site-1' };
const supervisor: AuthenticatedUser = {
  userId: 'supervisor',
  companyId: 'north',
  role: 'supervisor',
  status: 'active',
};
const clientUser: AuthenticatedUser = {
  userId: 'client-user',
  companyId: 'north',
  role: 'client',
  status: 'active',
  clientId: 'client-7',
};

const complianceTotals = (overrides: Record<string, number | null> = {}) => ({
  complete: 4,
  incomplete: 1,
  not_done: 1,
  in_review: 0,
  pending_sync: 0,
  complete_late: 1,
  withoutObservations: 2,
  media: 1,
  leve: 1,
  validated: 3,
  evaluated: 4,
  percentage: 80,
  ...overrides,
});

const portalTotals = (overrides: Record<string, number | null> = {}) => ({
  completa: 3,
  incompleta: 1,
  no_realizada: 1,
  en_verificacion: 0,
  evaluated: 4,
  percentage: 75,
  ...overrides,
});

const roundsDetailItem = (
  id: string,
  guard: { id: string; name: string; deactivated: boolean } | null,
  status: string,
) => ({
  id,
  shiftId: 'shift-1',
  roundName: 'Ronda nocturna',
  site: SITE,
  guard,
  startsAt: '2026-10-03T10:00:00.000Z',
  endsAt: '2026-10-03T11:00:00.000Z',
  status,
});

const responseSummary = (overrides: Record<string, number | null> = {}) => ({
  count: 2,
  averageMs: 120_000,
  maximumMs: 300_000,
  unanswered: 0,
  escalated: 0,
  ...overrides,
});

const responseTimes = (overrides: Record<string, unknown> = {}) => ({
  panic: responseSummary(),
  missedRound: responseSummary({ count: 0, averageMs: null, maximumMs: null }),
  classification: responseSummary({ unanswered: 1, escalated: 1 }),
  ...overrides,
});

const incidentItem = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  site: SITE,
  type: 'intrusion',
  classificationStatus: 'pending',
  severity: 'low',
  followUpStatus: 'none',
  occurredAt: '2026-10-04T12:00:00.000Z',
  ...overrides,
});

const alertItem = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  site: SITE,
  triggeredAt: '2026-10-05T03:00:00.000Z',
  channel: 'internet',
  outcome: 'false_alarm',
  ...overrides,
});

const createMocks = () => {
  const create = jest.fn().mockResolvedValue({ id: 'export-1' });
  const detailPages = [
    {
      total: 3,
      page: 1,
      pageSize: 100,
      items: [
        roundsDetailItem('round-1', { id: 'guard-1', name: 'Ana', deactivated: false }, 'complete'),
        roundsDetailItem('round-2', null, 'in_review'),
      ],
    },
    {
      total: 3,
      page: 2,
      pageSize: 100,
      items: [
        roundsDetailItem('round-3', { id: 'guard-2', name: 'Luis', deactivated: true }, 'not_done'),
      ],
    },
  ];
  const roundsReport = {
    desde: '2026-10-01',
    hasta: '2026-11-01',
    timezone: TZ,
    totals: complianceTotals(),
    daily: [{ id: '2026-10-01', name: '1 oct', totals: complianceTotals() }],
    bySite: [{ id: 'site-1', name: SITE.name, totals: complianceTotals() }],
    byGuard: [
      { id: 'guard-1', name: 'Ana', deactivated: false, totals: complianceTotals() },
      {
        id: 'guard-2',
        name: 'Luis',
        deactivated: true,
        totals: complianceTotals({ percentage: null, evaluated: 0 }),
      },
    ],
    filters: { sites: [SITE], clients: [], guards: [] },
  };
  const incidentsReport = {
    desde: '2026-10-01',
    hasta: '2026-11-01',
    timezone: TZ,
    total: 3,
    byType: [{ id: 'intrusion', name: 'Intrusión', value: 2 }],
    byTimeBand: Array.from({ length: 12 }, (_, index) => ({
      id: `band-${index}`,
      name: `${String(index * 2).padStart(2, '0')}-${String(index * 2 + 2).padStart(2, '0')} h`,
      value: index,
    })),
    bySite: [{ id: 'site-1', name: SITE.name, value: 3, high: 1 }],
    byClassification: [{ id: 'pending', name: 'Pendiente', value: 3 }],
    bySeverity: [{ id: 'high', name: 'Alta', value: 1 }],
    byWeekdayTimeBand: Array.from({ length: 7 }, () => Array.from({ length: 12 }, () => 0)),
    highSeverity: 1,
    openFollowUpsTotal: 3,
    openFollowUpsByAge: { week: 1, month: 1, older: 1 },
    previous: { desde: '2026-09-01', hasta: '2026-10-01', total: 2, highSeverity: 0 },
    openFollowUps: [
      {
        id: 'follow-1',
        type: 'intrusion',
        site: SITE,
        severity: 'high',
        openedAt: '2026-10-02T10:00:00.000Z',
        ageMs: 86_400_000,
        lastAction: 'Se avisó al supervisor',
      },
      {
        id: 'follow-2',
        type: 'accident',
        site: SITE,
        severity: null,
        openedAt: '2026-10-03T10:00:00.000Z',
        ageMs: 3_600_000,
        lastAction: null,
      },
    ],
    pending: { count: 0, oldestAt: null, oldestAgeMs: null },
    filters: { sites: [SITE], clients: [] },
  };
  const responseTimesReport = {
    desde: '2026-10-01',
    hasta: '2026-11-01',
    timezone: TZ,
    totals: responseTimes({
      panic: responseSummary({ count: 0, averageMs: null, maximumMs: null }),
    }),
    previousTotals: responseTimes(),
    bySite: [{ id: 'site-1', name: SITE.name, times: responseTimes() }],
    // Al supervisor el servicio le entrega solo sus tiempos (`own`); la comparación es del admin.
    own: { id: 'supervisor', name: 'Supervisora', times: responseTimes() },
  };
  const panicReport = {
    desde: '2026-10-01',
    hasta: '2026-11-01',
    timezone: TZ,
    total: 2,
    byOutcome: [{ id: 'false_alarm', name: 'Falsa alarma', value: 1 }],
    byChannel: [{ id: 'sms', name: 'SMS', value: 1 }],
    falseAlarmProportion: 0.25,
    previous: { total: 1, falseAlarmProportion: null },
  };
  const incidentPages = [
    {
      total: 2,
      page: 1,
      pageSize: 100,
      items: [
        incidentItem('incident-1', {
          severity: 'high',
          classificationStatus: 'client_visible',
          followUpStatus: 'open',
        }),
      ],
    },
    {
      total: 2,
      page: 2,
      pageSize: 100,
      items: [incidentItem('incident-2', { severity: null, classificationStatus: 'internal' })],
    },
  ];
  const alertPages = [
    {
      total: 2,
      page: 1,
      pageSize: 100,
      items: [alertItem('alert-1', { channel: 'sms', outcome: null })],
    },
    {
      total: 2,
      page: 2,
      pageSize: 100,
      items: [alertItem('alert-2', { outcome: 'real_emergency' })],
    },
  ];
  const portalRounds = {
    desde: '2026-10-01',
    hasta: '2026-11-01',
    timezone: TZ,
    totals: portalTotals(),
    daily: [
      {
        date: '2026-10-01',
        totals: portalTotals({ evaluated: 0, en_verificacion: 0, percentage: null }),
      },
      { date: '2026-10-02', totals: portalTotals({ en_verificacion: 2 }) },
    ],
    bySite: [
      { site: SITE, totals: portalTotals({ percentage: 90 }) },
      { site: OTHER_SITE, totals: portalTotals({ percentage: null }) },
    ],
    previous: { desde: '2026-09-01', hasta: '2026-10-01', totals: portalTotals() },
    verificationMessage: PORTAL_VERIFICATION_MESSAGE,
  };
  const portalDayPage = {
    total: 1,
    page: 1,
    pageSize: 100,
    items: [
      {
        startsAt: '2026-10-02T10:00:00.000Z',
        endsAt: '2026-10-02T11:00:00.000Z',
        site: SITE,
        status: 'completa',
      },
    ],
  };
  const portalIncidents = {
    total: 2,
    page: 1,
    pageSize: 100,
    items: [
      {
        id: 'portal-incident-1',
        type: 'intrusion',
        occurredAt: '2026-10-04T12:00:00.000Z',
        site: SITE,
        clientNote: null,
        photoCount: 2,
      },
      {
        id: 'portal-incident-2',
        type: 'accident',
        occurredAt: '2026-10-05T12:00:00.000Z',
        site: SITE,
        clientNote: 'Revisar el portón',
        photoCount: 0,
      },
    ],
    summary: { withPhotos: 1, topType: null },
  };
  const portalEmergencies = {
    total: 1,
    page: 1,
    pageSize: 100,
    items: [{ triggeredAt: '2026-10-05T03:00:00.000Z', site: SITE, responseTimeMs: 90_000 }],
    summary: { medianMs: 90_000, maxMs: 90_000 },
  };
  const mocks = {
    create,
    companyFindUniqueOrThrow: jest.fn().mockResolvedValue({ name: 'Garita Norte' }),
    siteFindMany: jest
      .fn()
      .mockResolvedValue([{ id: SITE.id, name: SITE.name, client: { name: 'Cliente Uno' } }]),
    clientFindFirst: jest.fn().mockResolvedValue({ name: 'Cliente Uno' }),
    reportsReport: jest.fn().mockResolvedValue(roundsReport),
    reportsPoints: jest.fn().mockResolvedValue({
      items: [
        {
          id: 'point-1',
          name: 'Portón',
          site: SITE,
          validRecords: 10,
          markedRecords: 2,
          proportion: 0.2,
          guardCount: 1,
          distribution: 'concentrated',
        },
        {
          id: 'point-2',
          name: 'Oficina',
          site: SITE,
          validRecords: 8,
          markedRecords: 4,
          proportion: 0.5,
          guardCount: 3,
          distribution: 'distributed',
        },
      ],
    }),
    reportsPending: jest.fn().mockResolvedValue({
      inReview: { count: 2, oldestAt: '2026-10-03T10:00:00.000Z' },
      incidents: { count: 0, oldestAt: null },
      unsynced: { count: 1, oldestAt: '2026-10-05T10:00:00.000Z' },
      unassigned: { count: 1, nextAt: '2026-11-02T08:00:00.000Z' },
      message: 'Estado actual',
    }),
    reportsDetail: jest.fn((query: { page: number }) =>
      Promise.resolve(detailPages[query.page - 1]),
    ),
    incidentsIncidents: jest.fn().mockResolvedValue(incidentsReport),
    incidentsResponseTimes: jest.fn().mockResolvedValue(responseTimesReport),
    incidentsPanic: jest.fn().mockResolvedValue(panicReport),
    incidentsIncidentDetail: jest.fn((query: { page: number }) =>
      Promise.resolve(incidentPages[query.page - 1]),
    ),
    incidentsPanicDetail: jest.fn((query: { page: number }) =>
      Promise.resolve(alertPages[query.page - 1]),
    ),
    portalRounds: jest.fn().mockResolvedValue(portalRounds),
    portalSites: jest.fn().mockResolvedValue([SITE, OTHER_SITE]),
    portalIncidents: jest.fn().mockResolvedValue(portalIncidents),
    portalEmergencies: jest.fn().mockResolvedValue(portalEmergencies),
    portalDay: jest.fn().mockResolvedValue(portalDayPage),
  };
  return mocks;
};

const createService = (mocks: ReturnType<typeof createMocks>) => {
  const prisma = {
    tenantPrisma: {
      reportExport: { create: mocks.create },
      company: { findUniqueOrThrow: mocks.companyFindUniqueOrThrow },
      site: { findMany: mocks.siteFindMany },
      client: { findFirst: mocks.clientFindFirst },
    },
  } as unknown as PrismaService;
  const reports = {
    report: mocks.reportsReport,
    points: mocks.reportsPoints,
    pending: mocks.reportsPending,
    detail: mocks.reportsDetail,
  } as unknown as ReportsService;
  const incidents = {
    incidents: mocks.incidentsIncidents,
    responseTimes: mocks.incidentsResponseTimes,
    panic: mocks.incidentsPanic,
    incidentDetail: mocks.incidentsIncidentDetail,
    panicDetail: mocks.incidentsPanicDetail,
  } as unknown as IncidentReportsService;
  const portal = {
    rounds: mocks.portalRounds,
    sites: mocks.portalSites,
    incidents: mocks.portalIncidents,
    emergencies: mocks.portalEmergencies,
    day: mocks.portalDay,
  } as unknown as PortalService;
  return new ReportExportsService(prisma, reports, incidents, portal, new TenantContext(), {
    now: () => new Date('2026-11-16T15:00:00Z'),
  });
};

describe('ReportExportsService exportaciones', () => {
  let logLog: jest.SpyInstance;
  let logError: jest.SpyInstance;

  beforeEach(() => {
    logLog = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    logError = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('cumplimiento (rounds)', () => {
    it('arma el PDF con las páginas completas del listado y audita el período y los predios', async () => {
      const mocks = createMocks();
      const service = createService(mocks);

      const download = await service.export(
        'rounds',
        { ...RAW_PERIOD, cliente: 'client-1' },
        supervisor,
      );

      expect(download.pdf.subarray(0, 4).toString()).toBe('%PDF');
      expect(download.filename).toBe('garita-cumplimiento-2026-10-01-2026-11-01.pdf');
      expect(mocks.reportsDetail).toHaveBeenCalledTimes(2);
      expect(mocks.reportsDetail).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 2, pageSize: 100 }),
        supervisor,
      );
      expect(mocks.reportsPending).toHaveBeenCalledWith({ predio: 'site-1' }, supervisor);
      expect(mocks.siteFindMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ clientId: 'client-1' }) as unknown,
        }),
      );
      expect(mocks.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          companyId: 'north',
          siteIds: ['site-1'],
          periodStart: '2026-10-01',
          periodEnd: '2026-11-01',
          reportType: 'rounds',
          result: 'ok',
          correlationId: 'unknown',
        }) as unknown,
      });
      expect(logLog).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'report_export.metric', result: 'ok' }),
      );
    });

    it('falla si el listado cambia durante la exportación y lo deja registrado como fallido', async () => {
      const mocks = createMocks();
      mocks.reportsDetail.mockResolvedValueOnce({ total: 2, page: 1, pageSize: 100, items: [] });
      const service = createService(mocks);

      await expect(service.export('rounds', RAW_PERIOD, supervisor)).rejects.toThrow(
        'El listado cambió durante la exportación; volvé a intentar',
      );
      expect(mocks.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ result: 'failed', siteIds: ['site-1'] }) as unknown,
      });
      expect(logError).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'report_export.metric', result: 'failed' }),
      );
    });

    it('rechaza el PDF si el servicio devuelve un período mayor a tres meses', async () => {
      const mocks = createMocks();
      mocks.reportsReport.mockResolvedValueOnce({
        ...(await mocks.reportsReport()),
        desde: '2026-01-01',
      });
      const service = createService(mocks);

      await expect(service.export('rounds', RAW_PERIOD, supervisor)).rejects.toThrow(
        BadRequestException,
      );
      expect(mocks.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ result: 'failed', periodStart: '2026-01-01' }) as unknown,
      });
    });

    it('no bloquea la descarga si falla el registro de auditoría', async () => {
      const mocks = createMocks();
      mocks.create.mockRejectedValueOnce(new Error('tabla caída'));
      const service = createService(mocks);

      const download = await service.export('rounds', RAW_PERIOD, supervisor);

      expect(download.pdf.subarray(0, 4).toString()).toBe('%PDF');
      expect(logError).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'report_export.audit_failed',
          error: 'Error: tabla caída',
        }),
      );
    });

    it('audita sin período ni predio cuando el input no es un objeto y usa un correlationId por defecto', async () => {
      const mocks = createMocks();
      const service = createService(mocks);

      await expect(service.export('rounds', null, supervisor)).rejects.toThrow(BadRequestException);
      expect(mocks.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          siteIds: [],
          periodStart: undefined,
          periodEnd: undefined,
          correlationId: 'unknown',
          result: 'failed',
        }) as unknown,
      });
    });
  });

  describe('incidentes', () => {
    it('arma el PDF de incidentes con alertas, seguimientos abiertos y tiempos sin datos', async () => {
      const mocks = createMocks();
      const service = createService(mocks);

      const download = await service.export('incidents', RAW_PERIOD, supervisor);

      expect(download.pdf.subarray(0, 4).toString()).toBe('%PDF');
      expect(download.filename).toBe('garita-incidentes-2026-10-01-2026-11-01.pdf');
      expect(mocks.incidentsIncidentDetail).toHaveBeenCalledTimes(2);
      expect(mocks.incidentsPanicDetail).toHaveBeenCalledTimes(2);
      expect(mocks.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ reportType: 'incidents', result: 'ok' }) as unknown,
      });
      const lines = pdfPageTexts(download.pdf).join('\n').split('\n');
      expect(lines).toEqual(
        expect.arrayContaining([
          '00',
          '02',
          '04',
          '06',
          '08',
          '10',
          '12',
          '14',
          '16',
          '18',
          '20',
          '22',
        ]),
      );
    });

    it('al supervisor le muestra sus propios tiempos y no la comparación por supervisor', async () => {
      const mocks = createMocks();
      const service = createService(mocks);

      const download = await service.export('incidents', RAW_PERIOD, supervisor);
      const text = pdfPageTexts(download.pdf).join('\n');

      expect(text).toContain('Tus tiempos');
      expect(text).not.toContain('Comparación por supervisor');
    });

    it('al administrador le muestra la comparación por supervisor y no sus tiempos propios', async () => {
      const mocks = createMocks();
      mocks.incidentsResponseTimes.mockResolvedValueOnce({
        desde: '2026-10-01',
        hasta: '2026-11-01',
        timezone: TZ,
        totals: responseTimes(),
        previousTotals: responseTimes(),
        bySite: [],
        bySupervisor: [{ id: 'supervisor', name: 'Supervisora', times: responseTimes() }],
      });
      const service = createService(mocks);
      const admin: AuthenticatedUser = { ...supervisor, userId: 'admin', role: 'admin' };

      const download = await service.export('incidents', RAW_PERIOD, admin);
      const text = pdfPageTexts(download.pdf).join('\n');

      expect(text).toContain('Comparación por supervisor');
      expect(text).not.toContain('Tus tiempos');
    });
  });

  describe('portal del cliente (portal)', () => {
    it('arma el reporte del cliente consultando solo los días con rondas evaluadas o en verificación', async () => {
      const mocks = createMocks();
      const service = createService(mocks);

      const download = await service.export('portal', RAW_PERIOD, clientUser);

      expect(download.filename).toBe('garita-portal-2026-10-01-2026-11-01.pdf');
      expect(mocks.portalDay).toHaveBeenCalledTimes(1);
      expect(mocks.portalDay).toHaveBeenCalledWith(
        expect.objectContaining({ fecha: '2026-10-02', predio: 'site-1' }),
        clientUser,
      );
      expect(mocks.clientFindFirst).toHaveBeenCalledWith({
        where: { id: 'client-7' },
        select: { name: true },
      });
      expect(mocks.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          reportType: 'portal',
          result: 'ok',
          siteIds: ['site-1'],
        }) as unknown,
      });
    });

    it('muestra sin datos la mediana cuando no hubo emergencias en el período', async () => {
      const mocks = createMocks();
      mocks.portalEmergencies.mockResolvedValueOnce({
        total: 0,
        page: 1,
        pageSize: 100,
        items: [],
        summary: { medianMs: null, maxMs: null },
      });
      const service = createService(mocks);

      const download = await service.export('portal', RAW_PERIOD, clientUser);

      expect(download.pdf.subarray(0, 4).toString()).toBe('%PDF');
      expect(mocks.portalEmergencies).toHaveBeenCalledTimes(1);
      const text = pdfPageTexts(download.pdf).join('\n');
      // La mediana va en su fila de la tabla de emergencias, no en otra celda con "Sin datos".
      expect(text).toContain('Emergencias\n0\nMediana\nSin datos');
      expect(text).not.toContain('NaN');
    });

    it('responde 404 si el cliente de la sesión ya no está activo', async () => {
      const mocks = createMocks();
      mocks.clientFindFirst.mockResolvedValueOnce(null);
      const service = createService(mocks);
      const userWithoutClient: AuthenticatedUser = { ...clientUser, clientId: undefined };

      await expect(service.export('portal', RAW_PERIOD, userWithoutClient)).rejects.toThrow(
        NotFoundException,
      );
      expect(mocks.clientFindFirst).toHaveBeenCalledWith({
        where: { id: '' },
        select: { name: true },
      });
    });
  });
});
