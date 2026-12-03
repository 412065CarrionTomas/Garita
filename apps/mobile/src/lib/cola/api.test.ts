import type { ConnectionNoticeRequest, SyncBatchRequest } from '@garita/shared';
import { apiRequest } from '@/lib/api-client';
import { sendConnectionNotice, sendSyncBatch } from './api';

jest.mock('@/lib/api-client', () => ({ apiRequest: jest.fn() }));

const recordId = '00000000-0000-4000-8000-0000000000b1';
const batch: SyncBatchRequest = {
  shiftId: '00000000-0000-4000-8000-0000000000a1',
  events: [
    {
      type: 'checkpoint_record',
      payload: {
        recordId,
        shiftId: '00000000-0000-4000-8000-0000000000a1',
        method: 'qr',
        scannedValue: 'qr-1',
        occurredAtDevice: '2035-01-01T10:00:00.000Z',
        location: {
          status: 'disabled',
          latitude: null,
          longitude: null,
          accuracyMeters: null,
          simulation: 'unavailable',
          takenAt: null,
        },
        phoneNfc: 'on',
      },
    },
  ],
  pendingCount: 0,
  syncedUntil: null,
} as SyncBatchRequest;

const notice: ConnectionNoticeRequest = {
  shiftId: '00000000-0000-4000-8000-0000000000a1',
  sentAtDevice: '2035-01-01T10:00:00.000Z',
  pendingCount: 2,
  syncedUntil: null,
};

describe('envíos de sincronización', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(apiRequest).mockResolvedValue({} as never);
  });

  it('envía el lote con el token del turno en el encabezado', async () => {
    await sendSyncBatch(batch, 'token-turno').catch(() => undefined);
    expect(apiRequest).toHaveBeenCalledWith(
      'POST',
      '/sincronizacion/eventos',
      expect.anything(),
      expect.objectContaining({ shiftId: batch.shiftId }),
      { headers: { Authorization: 'Bearer token-turno' } },
    );
  });

  it('envía el lote sin encabezado de autorización si no hay token', async () => {
    await sendSyncBatch(batch, null).catch(() => undefined);
    expect(apiRequest).toHaveBeenCalledWith(
      'POST',
      '/sincronizacion/eventos',
      expect.anything(),
      expect.anything(),
      undefined,
    );
  });

  it('rechaza un lote que no pasa el esquema antes de enviarlo', () => {
    expect(() => sendSyncBatch({ shiftId: '' } as never)).toThrow();
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('avisa la conexión con el token del turno', async () => {
    await sendConnectionNotice(notice, 'token-turno').catch(() => undefined);
    expect(apiRequest).toHaveBeenCalledWith(
      'POST',
      '/avisos-conexion',
      expect.anything(),
      expect.objectContaining({ pendingCount: 2 }),
      { headers: { Authorization: 'Bearer token-turno' } },
    );
  });

  it('avisa la conexión sin encabezado si el token viene vacío', async () => {
    await sendConnectionNotice(notice, '').catch(() => undefined);
    expect(apiRequest).toHaveBeenCalledWith(
      'POST',
      '/avisos-conexion',
      expect.anything(),
      expect.anything(),
      undefined,
    );
  });

  it('rechaza un aviso que no pasa el esquema', () => {
    expect(() => sendConnectionNotice({ shiftId: '' } as never)).toThrow();
  });
});
