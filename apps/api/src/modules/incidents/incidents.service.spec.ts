import {
  ConflictException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { IncidentsService } from './incidents.service';
import { INCIDENT_PHOTO_MAX_BYTES, type PhotoStoragePort } from './photo-storage.port';
import type { PrismaService } from '../prisma/prisma.service';
import type { IncidentReport } from '@garita/shared';
import type { ShiftCredentialPayload } from '../sync/shift-credential.service';

const credential = {
  companyId: 'c',
  shiftId: 'shift',
  assignmentId: 'asg',
  userId: 'guard',
} as unknown as ShiftCredentialPayload;
const REPORT_INCIDENT_ID = '3f2b8c1e-5d4a-4b7e-9a1f-0c6d2e8b7a54';
const report: IncidentReport = {
  shiftId: 'shift',
  incidentId: REPORT_INCIDENT_ID,
  type: 'other',
  description: 'Ruido en el portón',
  occurredAtDevice: '2026-12-01T10:00:00.000Z',
  location: {
    status: 'ok',
    latitude: -34.6,
    longitude: -58.4,
    accuracyMeters: 5,
    simulation: 'not_simulated',
    takenAt: null,
  },
  photoCount: 0,
};
const now = new Date('2026-12-02T12:00:00Z');
const uniqueViolation = () =>
  new Prisma.PrismaClientKnownRequestError('duplicado', { code: 'P2002', clientVersion: '7.0.0' });

function setup() {
  const db = {
    incident: {
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn().mockResolvedValue({ id: 'i1', incidentId: 'inc-1' }),
      create: jest.fn().mockResolvedValue({ id: 'i1' }),
    },
    shift: {
      findFirst: jest.fn().mockResolvedValue({
        id: 'shift',
        siteId: 'site',
        status: 'in_progress',
        assignments: [{ id: 'asg' }],
      }),
    },
    incidentPhotoAuthorization: {
      findFirst: jest.fn().mockResolvedValue({ id: 'auth' }),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({}),
    },
    incidentPhoto: {
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn().mockResolvedValue({ id: 'p1' }),
    },
    $queryRaw: jest.fn().mockResolvedValue([]),
  };
  const prisma = {
    systemPrisma: { ...db, $transaction: (run: (tx: typeof db) => Promise<unknown>) => run(db) },
  } as unknown as PrismaService;
  const notifications = { notifySiteStaff: jest.fn().mockResolvedValue(undefined) };
  const realtime = { emitToSite: jest.fn() };
  const photos = {
    authorizeUpload: jest.fn().mockResolvedValue({
      cloudName: 'garita',
      apiKey: 'key',
      publicId: 'incidentes/c/inc-1/abc',
      timestamp: 1,
      signature: 's',
      type: 'authenticated',
      uploadUrl: 'https://upload.example.invalid',
    }),
    // Forma real del puerto: CloudinaryPhotoStorage.inspectUpload no devuelve formato.
    inspectUpload: jest.fn().mockResolvedValue({ bytes: 1000, width: 10, height: 10 }),
  };
  const service = new IncidentsService(
    prisma,
    { now: () => now },
    notifications as never,
    realtime as never,
    photos as unknown as PhotoStoragePort,
  );
  return { db, service, notifications, photos };
}

describe('IncidentsService recepción de incidentes', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('un incidente de otro turno que el de la credencial no se recibe', async () => {
    const { service, db } = setup();

    await expect(service.receive({ ...report, shiftId: 'otro' }, credential)).resolves.toBeNull();
    expect(db.incident.create).not.toHaveBeenCalled();
  });

  it.each([
    ['de la misma empresa y turno', { companyId: 'c', shiftId: 'shift' }, true],
    ['de otra empresa', { companyId: 'otra', shiftId: 'shift' }, false],
    ['que ya no existe', null, false],
  ])('una entrega repetida %s se informa como duplicado', async (_label, stored, same) => {
    const { service, db } = setup();
    db.incident.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(stored);
    db.incident.create.mockRejectedValueOnce(uniqueViolation());

    await expect(service.receive(report, credential)).resolves.toEqual({ duplicate: true, same });
  });

  it('un error de base que no es de duplicado se propaga', async () => {
    const { service, db } = setup();
    db.incident.create.mockRejectedValueOnce(new Error('disco lleno'));

    await expect(service.receive(report, credential)).rejects.toThrow('disco lleno');
  });

  it('si fallan los avisos del incidente se registra y el incidente queda recibido', async () => {
    const { service, notifications } = setup();
    notifications.notifySiteStaff.mockRejectedValueOnce(new Error('push caído'));
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    await expect(service.receive(report, credential)).resolves.toEqual({
      duplicate: false,
      result: { incidentId: REPORT_INCIDENT_ID, classificationStatus: 'pending' },
    });
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'incident.notification_failed' }),
    );
  });
});

describe('IncidentsService fotos', () => {
  it('no autoriza una foto que el proveedor identifica fuera del incidente', async () => {
    const { service, photos } = setup();
    photos.authorizeUpload.mockResolvedValueOnce({ publicId: 'otra/carpeta/x' });

    await expect(service.authorizePhoto('inc-1', credential)).rejects.toThrow(
      'La autorización generó un identificador inesperado',
    );
  });

  it('un incidente con cinco fotos no admite autorizar otra', async () => {
    const { service, db } = setup();
    db.incident.findFirst.mockResolvedValue({ id: 'i1', incidentId: 'inc-1' });
    db.incidentPhoto.count.mockResolvedValueOnce(5);

    await expect(service.authorizePhoto('inc-1', credential)).rejects.toThrow(
      'El incidente ya tiene cinco fotos',
    );
  });

  it('una foto de un incidente ajeno responde no encontrado', async () => {
    const { service, db } = setup();
    db.incident.findFirst.mockResolvedValueOnce(null);

    await expect(service.registerPhoto('inc-1', credential, 'pid')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('registrar una foto sin autorización vigente responde no encontrado', async () => {
    const { service, db } = setup();
    db.incidentPhotoAuthorization.findFirst.mockResolvedValueOnce(null);

    await expect(service.registerPhoto('inc-1', credential, 'pid')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('registrar una foto que Cloudinary todavía no tiene responde no disponible', async () => {
    const { service, photos } = setup();
    photos.inspectUpload.mockResolvedValueOnce(null);

    await expect(service.registerPhoto('inc-1', credential, 'pid')).rejects.toThrow(
      ServiceUnavailableException,
    );
  });

  it('una foto que supera el tamaño máximo se rechaza', async () => {
    const { service, photos } = setup();
    photos.inspectUpload.mockResolvedValueOnce({
      bytes: INCIDENT_PHOTO_MAX_BYTES + 1,
      width: 10,
      height: 10,
    });

    await expect(service.registerPhoto('inc-1', credential, 'pid')).rejects.toThrow(
      new ConflictException('La foto supera los 3 MB'),
    );
  });

  it('si se alcanzó el límite de fotos al confirmar, responde conflicto', async () => {
    const { service, db } = setup();
    db.incidentPhoto.count.mockResolvedValueOnce(0).mockResolvedValueOnce(5);

    await expect(service.registerPhoto('inc-1', credential, 'pid')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('una autorización vencida o ya usada al confirmar responde conflicto', async () => {
    const { service, db } = setup();
    db.incidentPhotoAuthorization.deleteMany.mockResolvedValueOnce({ count: 0 });

    await expect(service.registerPhoto('inc-1', credential, 'pid')).rejects.toThrow(
      new ConflictException('La autorización de la foto venció o ya fue usada'),
    );
  });

  it('al confirmar, el límite de cinco fotos se propaga con su propio mensaje', async () => {
    const { service, db } = setup();
    db.incidentPhoto.count.mockResolvedValueOnce(0).mockResolvedValueOnce(5);

    await expect(service.registerPhoto('inc-1', credential, 'pid')).rejects.toThrow(
      'El incidente ya tiene cinco fotos',
    );
  });

  it('una foto ya registrada (violación de unicidad) responde conflicto', async () => {
    const { service, db } = setup();
    db.incidentPhoto.create.mockRejectedValueOnce(uniqueViolation());

    await expect(service.registerPhoto('inc-1', credential, 'pid')).rejects.toThrow(
      'La foto ya fue registrada',
    );
  });

  it('un error de base de datos al registrar la foto se propaga sin disfrazarse de duplicado', async () => {
    const { service, db } = setup();
    db.incidentPhoto.create.mockRejectedValueOnce(new Error('caída de base'));

    await expect(service.registerPhoto('inc-1', credential, 'pid')).rejects.toThrow(
      'caída de base',
    );
  });
});
