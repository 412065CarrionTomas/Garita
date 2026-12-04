import { act } from '@testing-library/react-native';
import { getShiftCredentialToken } from '@/lib/cola/credential';
import { resetIncidentPhotoQueueForTesting, processIncidentPhotos } from './photo-queue';

const mockApiRequest = jest.fn();
const mockPhotos: {
  photoId: string;
  incidentId: string;
  uri: string;
  attempts: number;
  nextAttemptAt: string | null;
}[] = [
  {
    photoId: 'photo-id',
    incidentId: 'incident-id',
    uri: 'file:///photo.jpg',
    attempts: 0,
    nextAttemptAt: null,
  },
];
const mockRepository = {
  listIncidentPhotos: jest.fn(async () => mockPhotos),
  retryIncidentPhoto: jest.fn(async (id: string, attempts: number, nextAttemptAt: string) => {
    const photo = mockPhotos.find((item) => item.photoId === id);
    if (photo) Object.assign(photo, { attempts, nextAttemptAt });
  }),
  removeIncidentPhoto: jest.fn(async () => {
    mockPhotos.splice(0);
  }),
  getSyncMeta: jest.fn(async () => 'false'),
  countPendingEvents: jest.fn(async () => 0),
  clearShiftData: jest.fn(async () => undefined),
  setSyncMeta: jest.fn(async () => undefined),
};
const mockUpload = jest.fn();
jest.mock('@/lib/api-client', () => ({
  apiRequest: (...args: unknown[]) => mockApiRequest(...args),
}));
jest.mock('@/lib/db/database', () => ({
  createDefaultFieldRepository: async () => mockRepository,
}));
jest.mock('@/lib/cola/credential', () => ({
  getShiftCredentialToken: jest.fn(async () => 'shift-token'),
  deleteShiftCredential: async () => undefined,
}));
jest.mock('expo-file-system', () => ({
  File: class {
    upload = mockUpload;
    delete = jest.fn();
  },
  UploadType: { MULTIPART: 1 },
}));

describe('processIncidentPhotos', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockPhotos.splice(0, mockPhotos.length, {
      photoId: 'photo-id',
      incidentId: 'incident-id',
      uri: 'file:///photo.jpg',
      attempts: 0,
      nextAttemptAt: null,
    });
    mockApiRequest.mockReset();
    mockUpload.mockReset();
    mockRepository.retryIncidentPhoto.mockClear();
    mockRepository.removeIncidentPhoto.mockClear();
    resetIncidentPhotoQueueForTesting();
  });
  afterEach(() => {
    resetIncidentPhotoQueueForTesting();
    jest.useRealTimers();
  });

  it('wakes at the earliest pending time after a fresh pass skips future photos', async () => {
    mockPhotos[0]!.nextAttemptAt = new Date(Date.now() + 5_000).toISOString();
    await processIncidentPhotos();
    expect(mockApiRequest).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(5_000);
    expect(mockApiRequest).toHaveBeenCalledTimes(1);
  });

  it('keeps one timer for the earliest backoff even when a later photo fails last', async () => {
    mockPhotos.push({ ...mockPhotos[0]!, photoId: 'second-photo', attempts: 3 });
    mockApiRequest.mockRejectedValue(new Error('sin señal'));
    await processIncidentPhotos();
    expect(jest.getTimerCount()).toBe(1);
    mockApiRequest.mockClear();
    await jest.advanceTimersByTimeAsync(5_000);
    expect(mockApiRequest).toHaveBeenCalledTimes(1);
    expect(mockRepository.retryIncidentPhoto).toHaveBeenLastCalledWith(
      'photo-id',
      2,
      expect.any(String),
    );
    expect(jest.getTimerCount()).toBe(1);
  });

  it('keeps a photo after a failed upload and removes it after a retry succeeds', async () => {
    mockApiRequest.mockImplementation((_method: string, path: string) =>
      Promise.resolve(
        path.endsWith('/autorizacion')
          ? {
              cloudName: 'test',
              apiKey: 'key',
              publicId: 'incidentes/company/incident/photo',
              timestamp: 1,
              signature: 'sig',
              type: 'authenticated',
              uploadUrl: 'https://api.cloudinary.com/upload',
              maxBytes: 3_145_728,
            }
          : { id: 'photo-row' },
      ),
    );
    mockUpload.mockRejectedValueOnce(new Error('sin señal')).mockResolvedValueOnce({
      status: 200,
      body: JSON.stringify({
        public_id: 'incidentes/company/incident/photo',
        type: 'authenticated',
        width: 100,
        height: 80,
        bytes: 1000,
      }),
    });
    await act(async () => processIncidentPhotos());
    expect(mockPhotos).toHaveLength(1);
    expect(mockRepository.retryIncidentPhoto).toHaveBeenCalledWith(
      'photo-id',
      1,
      expect.any(String),
    );

    mockPhotos[0]!.nextAttemptAt = null;
    await act(async () => processIncidentPhotos());
    expect(mockRepository.removeIncidentPhoto).toHaveBeenCalledWith('photo-id');
    expect(mockPhotos).toHaveLength(0);
  });
});

describe('processIncidentPhotos: casos de borde', () => {
  const uploadBody = (overrides: Record<string, unknown> = {}) => ({
    status: 200,
    body: JSON.stringify({
      public_id: 'incidentes/company/incident/photo',
      type: 'authenticated',
      width: 100,
      height: 80,
      bytes: 1000,
      ...overrides,
    }),
  });

  function authorizedApi() {
    mockApiRequest.mockImplementation((_method: string, path: string) =>
      Promise.resolve(
        path.endsWith('/autorizacion')
          ? {
              cloudName: 'test',
              apiKey: 'key',
              publicId: 'incidentes/company/incident/photo',
              timestamp: 1,
              signature: 'sig',
              type: 'authenticated',
              uploadUrl: 'https://api.cloudinary.com/upload',
              maxBytes: 3_145_728,
            }
          : { id: 'photo-row' },
      ),
    );
  }

  beforeEach(() => {
    jest.useFakeTimers();
    mockPhotos.splice(0, mockPhotos.length, {
      photoId: 'photo-id',
      incidentId: 'incident-id',
      uri: 'file:///photo.jpg',
      attempts: 0,
      nextAttemptAt: null,
    });
    mockApiRequest.mockReset();
    mockUpload.mockReset();
    mockRepository.retryIncidentPhoto.mockClear();
    mockRepository.removeIncidentPhoto.mockClear();
    mockRepository.clearShiftData.mockClear();
    mockRepository.setSyncMeta.mockClear();
    mockRepository.listIncidentPhotos.mockClear();
    mockRepository.getSyncMeta.mockResolvedValue('false');
    mockRepository.countPendingEvents.mockResolvedValue(0);
    jest.mocked(getShiftCredentialToken).mockResolvedValue('shift-token');
    resetIncidentPhotoQueueForTesting();
  });
  afterEach(() => {
    resetIncidentPhotoQueueForTesting();
    jest.useRealTimers();
  });

  it('no sube nada sin credencial del turno y deja la foto guardada', async () => {
    jest.mocked(getShiftCredentialToken).mockResolvedValueOnce(null);
    await processIncidentPhotos();
    expect(mockApiRequest).not.toHaveBeenCalled();
    expect(mockPhotos).toHaveLength(1);
  });

  it('reintenta una foto cuya espera ya venció y reprograma si Cloudinary responde con error', async () => {
    authorizedApi();
    mockUpload.mockResolvedValueOnce({ status: 500, body: '{}' });
    mockPhotos[0]!.nextAttemptAt = new Date(Date.now() - 1_000).toISOString();
    await processIncidentPhotos();
    expect(mockUpload).toHaveBeenCalledTimes(1);
    expect(mockRepository.retryIncidentPhoto).toHaveBeenCalledWith(
      'photo-id',
      1,
      expect.any(String),
    );
    expect(jest.getTimerCount()).toBe(1);
  });

  it.each([
    ['otro identificador', { public_id: 'otra/foto' }],
    ['otro tipo de entrega', { type: 'upload' }],
    ['más bytes que el máximo', { bytes: 4_000_000 }],
  ])('no da por subida una foto con %s', async (_label, overrides) => {
    authorizedApi();
    mockUpload.mockResolvedValueOnce(uploadBody(overrides));
    await processIncidentPhotos();
    expect(mockRepository.removeIncidentPhoto).not.toHaveBeenCalled();
    expect(mockRepository.retryIncidentPhoto).toHaveBeenCalledWith(
      'photo-id',
      1,
      expect.any(String),
    );
  });

  it('una segunda pasada mientras la primera corre no vuelve a leer las fotos', async () => {
    const first = processIncidentPhotos();
    await processIncidentPhotos();
    expect(mockRepository.listIncidentPhotos).toHaveBeenCalledTimes(1);
    await first;
  });

  it('cierra los datos del turno cuando ya no quedan eventos ni fotos pendientes', async () => {
    mockPhotos.splice(0);
    mockRepository.getSyncMeta.mockResolvedValueOnce('true');
    await processIncidentPhotos();
    expect(mockRepository.clearShiftData).toHaveBeenCalledTimes(1);
    expect(mockRepository.setSyncMeta).toHaveBeenCalledWith('shift_closed_done', 'false');
  });

  it('no cierra el turno mientras queden eventos pendientes', async () => {
    mockPhotos.splice(0);
    mockRepository.getSyncMeta.mockResolvedValueOnce('true');
    mockRepository.countPendingEvents.mockResolvedValueOnce(2);
    await processIncidentPhotos();
    expect(mockRepository.clearShiftData).not.toHaveBeenCalled();
  });
});
