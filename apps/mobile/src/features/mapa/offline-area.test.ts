import { OfflineManager } from '@maplibre/maplibre-react-native';
import { ensureOfflineArea } from './offline-area';

jest.mock('@maplibre/maplibre-react-native', () => ({
  OfflineManager: { getPacks: jest.fn(), createPack: jest.fn() },
}));
jest.mock('@/config/env', () => ({
  env: { EXPO_PUBLIC_MAP_STYLE_URL: 'https://estilo.test/positron.json' },
}));

const bounds: [number, number, number, number] = [-64.2, -31.4, -64.1, -31.3];

describe('ensureOfflineArea', () => {
  beforeEach(() => {
    jest.mocked(OfflineManager.getPacks).mockReset();
    jest.mocked(OfflineManager.createPack).mockReset();
    jest.mocked(OfflineManager.getPacks).mockResolvedValue([] as never);
    jest.mocked(OfflineManager.createPack).mockResolvedValue(undefined as never);
  });

  it('descarga la zona de la ronda con margen y niveles de zoom acotados', async () => {
    await ensureOfflineArea('round:r1', bounds);

    expect(OfflineManager.createPack).toHaveBeenCalledTimes(1);
    const [options] = jest.mocked(OfflineManager.createPack).mock.calls[0] as unknown as [
      { mapStyle: string; bounds: number[]; minZoom: number; maxZoom: number; metadata: object },
    ];
    expect(options.mapStyle).toBe('https://estilo.test/positron.json');
    expect(options.bounds[0]).toBeCloseTo(-64.203);
    expect(options.bounds[1]).toBeCloseTo(-31.403);
    expect(options.bounds[2]).toBeCloseTo(-64.097);
    expect(options.bounds[3]).toBeCloseTo(-31.297);
    expect(options).toMatchObject({ minZoom: 13, maxZoom: 17, metadata: { key: 'round:r1' } });
  });

  it('acepta los avisos de progreso y de error de la descarga sin reaccionar', async () => {
    await ensureOfflineArea('round:r1', bounds);
    const [, onProgress, onError] = jest.mocked(OfflineManager.createPack).mock
      .calls[0] as unknown as [unknown, () => void, () => void];
    expect(() => onProgress()).not.toThrow();
    expect(() => onError()).not.toThrow();
  });

  it('no vuelve a descargar una zona que ya está guardada', async () => {
    jest
      .mocked(OfflineManager.getPacks)
      .mockResolvedValueOnce([{ metadata: undefined }, { metadata: { key: 'round:r1' } }] as never);

    await ensureOfflineArea('round:r1', bounds);
    expect(OfflineManager.createPack).not.toHaveBeenCalled();
  });

  it('descarga igual si las zonas guardadas son de otra ronda', async () => {
    jest
      .mocked(OfflineManager.getPacks)
      .mockResolvedValueOnce([{ metadata: { key: 'round:otra' } }] as never);

    await ensureOfflineArea('round:r1', bounds);
    expect(OfflineManager.createPack).toHaveBeenCalledTimes(1);
  });

  it('si la descarga falla sigue sin avisar, y la zona queda disponible para reintentar', async () => {
    jest.mocked(OfflineManager.createPack).mockRejectedValueOnce(new Error('sin espacio'));

    await expect(ensureOfflineArea('round:r1', bounds)).resolves.toBeUndefined();
    await ensureOfflineArea('round:r1', bounds);
    expect(OfflineManager.createPack).toHaveBeenCalledTimes(2);
  });

  it('si no puede consultar las zonas guardadas, tampoco rompe', async () => {
    jest.mocked(OfflineManager.getPacks).mockRejectedValueOnce(new Error('sin motor'));
    await expect(ensureOfflineArea('round:r1', bounds)).resolves.toBeUndefined();
    expect(OfflineManager.createPack).not.toHaveBeenCalled();
  });

  it('dos pantallas a la vez descargan la misma zona una sola vez', async () => {
    let release: (packs: unknown[]) => void = () => undefined;
    jest.mocked(OfflineManager.getPacks).mockReturnValueOnce(
      new Promise<unknown[]>((resolve) => {
        release = resolve;
      }) as never,
    );

    const first = ensureOfflineArea('round:r2', bounds);
    await ensureOfflineArea('round:r2', bounds);
    release([]);
    await first;

    expect(OfflineManager.createPack).toHaveBeenCalledTimes(1);
  });
});
