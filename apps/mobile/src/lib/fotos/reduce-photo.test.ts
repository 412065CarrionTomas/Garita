import * as ImageManipulator from 'expo-image-manipulator';
import { reduceIncidentPhoto, PHOTO_MAX_BYTES } from './reduce-photo';

const mockSizes = new Map<string, number>();

jest.mock('expo-image-manipulator', () => ({
  manipulateAsync: jest.fn(),
  SaveFormat: { JPEG: 'jpeg' },
}));
jest.mock('expo-file-system', () => ({
  File: class {
    uri: string;
    size: number;
    copy = jest.fn();
    delete = jest.fn();
    constructor(uri: string) {
      this.uri = uri;
      this.size = mockSizes.get(uri) ?? 0;
    }
  },
  Directory: class {
    create = jest.fn();
  },
  Paths: { document: 'file:///documents' },
}));

describe('reduceIncidentPhoto', () => {
  it('resizes a 50 MB photo to 2560 px and recompresses it below 3 MB', async () => {
    mockSizes.clear();
    mockSizes.set('file:///source.jpg', 50_000_000);
    mockSizes.set('file:///first.jpg', PHOTO_MAX_BYTES + 1);
    mockSizes.set('file:///second.jpg', PHOTO_MAX_BYTES - 1);
    jest
      .mocked(ImageManipulator.manipulateAsync)
      .mockResolvedValueOnce({ uri: 'file:///first.jpg', width: 2560, height: 1440 })
      .mockResolvedValueOnce({ uri: 'file:///second.jpg', width: 2560, height: 1440 });

    const result = await reduceIncidentPhoto('file:///source.jpg', 'photo-1', 4000, 2250);

    expect(result).toMatchObject({ width: 2560, height: 1440, bytes: PHOTO_MAX_BYTES - 1 });
    expect(ImageManipulator.manipulateAsync).toHaveBeenNthCalledWith(
      1,
      'file:///source.jpg',
      [{ resize: { width: 2560, height: 1440 } }],
      { compress: 0.8, format: 'jpeg' },
    );
    expect(ImageManipulator.manipulateAsync).toHaveBeenNthCalledWith(2, 'file:///first.jpg', [], {
      compress: 0.6,
      format: 'jpeg',
    });
  });

  it('no reduce más la foto si la primera versión ya pesa menos de 3 MB', async () => {
    mockSizes.clear();
    jest.mocked(ImageManipulator.manipulateAsync).mockClear();
    mockSizes.set('file:///chica.jpg', PHOTO_MAX_BYTES - 10);
    jest
      .mocked(ImageManipulator.manipulateAsync)
      .mockResolvedValueOnce({ uri: 'file:///chica.jpg', width: 800, height: 600 });

    const result = await reduceIncidentPhoto('file:///source.jpg', 'photo-2', 800, 600);

    expect(result.width).toBe(800);
    expect(ImageManipulator.manipulateAsync).toHaveBeenCalledTimes(1);
  });

  it('rechaza la foto si sigue pesando más de 3 MB después de comprimirla dos veces', async () => {
    mockSizes.clear();
    jest.mocked(ImageManipulator.manipulateAsync).mockClear();
    mockSizes.set('file:///a.jpg', PHOTO_MAX_BYTES + 1);
    mockSizes.set('file:///b.jpg', PHOTO_MAX_BYTES + 1);
    mockSizes.set('file:///c.jpg', PHOTO_MAX_BYTES + 1);
    jest
      .mocked(ImageManipulator.manipulateAsync)
      .mockResolvedValueOnce({ uri: 'file:///a.jpg', width: 2560, height: 1440 })
      .mockResolvedValueOnce({ uri: 'file:///b.jpg', width: 2560, height: 1440 })
      .mockResolvedValueOnce({ uri: 'file:///c.jpg', width: 2560, height: 1440 });

    await expect(reduceIncidentPhoto('file:///source.jpg', 'photo-3', 4000, 2250)).rejects.toThrow(
      'La foto supera 3 MB tras reducirla',
    );
    expect(ImageManipulator.manipulateAsync).toHaveBeenCalledTimes(3);
  });

  it('no intenta reducir una foto sin tamaño legible', async () => {
    jest.mocked(ImageManipulator.manipulateAsync).mockClear();
    await expect(reduceIncidentPhoto('file:///source.jpg', 'photo-4', 0, 100)).rejects.toThrow(
      'No se pudo leer el tamaño de la foto',
    );
    expect(ImageManipulator.manipulateAsync).not.toHaveBeenCalled();
  });
});
