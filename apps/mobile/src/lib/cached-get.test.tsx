import { act, renderHook, waitFor } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { z } from 'zod';
import type * as ApiClientModule from './api-client';
import { ApiError, apiGet } from './api-client';
import { auth } from './firebase';
import { cachedNotice, loadError, readCached, useCachedGet, writeCached } from './cached-get';

jest.mock('./api-client', () => ({
  ...jest.requireActual<typeof ApiClientModule>('./api-client'),
  apiGet: jest.fn(),
}));

const schema = z.object({ nombre: z.string() });
const suspendedPayload = {
  code: 'ACCOUNT_SUSPENDED',
  accountStatus: 'suspended',
  message: 'Cuenta suspendida',
};

describe('loadError', () => {
  it('distingue la cuenta suspendida del resto de los fallos', () => {
    expect(loadError(new ApiError('x', 402, suspendedPayload))).toBe('suspended');
    expect(loadError(new ApiError('x', 402, { code: 'OTRO' }))).toBe('failed');
    expect(loadError(new ApiError('x', 500, suspendedPayload))).toBe('failed');
    expect(loadError(new TypeError('Network request failed'))).toBe('failed');
  });
});

describe('copia local en AsyncStorage', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('lee la copia guardada con su fecha', async () => {
    await AsyncStorage.setItem(
      'cache:anon:/turnos',
      JSON.stringify({ savedAt: '2035-01-01T10:00:00.000Z', data: { nombre: 'Predio' } }),
    );
    await expect(readCached('cache:anon:/turnos', schema)).resolves.toEqual({
      savedAt: '2035-01-01T10:00:00.000Z',
      data: { nombre: 'Predio' },
    });
  });

  it('no devuelve copia si no hay nada guardado, si está rota o si ya no cumple el esquema', async () => {
    expect(await readCached('no-existe', schema)).toBeNull();

    await AsyncStorage.setItem('rota', '{no es json');
    expect(await readCached('rota', schema)).toBeNull();

    await AsyncStorage.setItem('sin-fecha', JSON.stringify({ data: { nombre: 'x' } }));
    expect(await readCached('sin-fecha', schema)).toBeNull();

    await AsyncStorage.setItem(
      'otro-formato',
      JSON.stringify({ savedAt: '2035-01-01T10:00:00.000Z', data: { nombre: 3 } }),
    );
    expect(await readCached('otro-formato', schema)).toBeNull();
  });

  it('si el almacenamiento no responde, sigue sin copia', async () => {
    jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(new Error('almacenamiento bloqueado'));
    expect(await readCached('bloqueado', schema)).toBeNull();
  });

  it('guarda la respuesta con la hora actual y no falla si el almacenamiento no escribe', async () => {
    await writeCached('cache:anon:/x', { nombre: 'Predio' });
    const saved = JSON.parse((await AsyncStorage.getItem('cache:anon:/x')) ?? 'null') as {
      savedAt: string;
      data: unknown;
    };
    expect(saved.data).toEqual({ nombre: 'Predio' });
    expect(Number.isNaN(Date.parse(saved.savedAt))).toBe(false);

    jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error('lleno'));
    await expect(writeCached('cache:anon:/y', {})).resolves.toBeUndefined();
  });

  it('el aviso dice de cuándo es lo que se está viendo', () => {
    expect(cachedNotice('2035-01-01T10:00:00.000Z')).toMatch(
      /^Sin conexión\. Mostrando lo guardado el .+\.$/,
    );
  });
});

describe('useCachedGet', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    await AsyncStorage.clear();
    Object.defineProperty(auth, 'currentUser', { value: null, configurable: true });
  });

  it('muestra primero la copia local y la reemplaza con la respuesta de la API', async () => {
    await AsyncStorage.setItem(
      'cache:anon:/turnos',
      JSON.stringify({ savedAt: '2035-01-01T10:00:00.000Z', data: { nombre: 'Copia' } }),
    );
    jest.mocked(apiGet).mockResolvedValueOnce({ nombre: 'Fresco' });

    const { result } = await renderHook(() => useCachedGet('/turnos', schema));

    await waitFor(() => expect(result.current.data).toEqual({ nombre: 'Fresco' }));
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
    expect(result.current.savedAt).not.toBe('2035-01-01T10:00:00.000Z');
    expect(await AsyncStorage.getItem('cache:anon:/turnos')).toContain('Fresco');
  });

  it('usa la copia del usuario actual, separada de la de los demás', async () => {
    Object.defineProperty(auth, 'currentUser', {
      value: { uid: 'vigilador-1' },
      configurable: true,
    });
    jest.mocked(apiGet).mockResolvedValueOnce({ nombre: 'Mío' });

    const { result } = await renderHook(() => useCachedGet('/turnos', schema));

    await waitFor(() => expect(result.current.data).toEqual({ nombre: 'Mío' }));
    expect(await AsyncStorage.getItem('cache:vigilador-1:/turnos')).toContain('Mío');
  });

  it('sin señal conserva la copia y avisa del error', async () => {
    await AsyncStorage.setItem(
      'cache:anon:/turnos',
      JSON.stringify({ savedAt: '2035-01-01T10:00:00.000Z', data: { nombre: 'Copia' } }),
    );
    jest.mocked(apiGet).mockRejectedValueOnce(new TypeError('Network request failed'));

    const { result } = await renderHook(() => useCachedGet('/turnos', schema));

    await waitFor(() => expect(result.current.error).toBe('failed'));
    expect(result.current.data).toEqual({ nombre: 'Copia' });
    expect(result.current.savedAt).toBe('2035-01-01T10:00:00.000Z');
    expect(result.current.loading).toBe(false);
  });

  it('con la cuenta suspendida no muestra datos viejos', async () => {
    await AsyncStorage.setItem(
      'cache:anon:/turnos',
      JSON.stringify({ savedAt: '2035-01-01T10:00:00.000Z', data: { nombre: 'Copia' } }),
    );
    jest
      .mocked(apiGet)
      .mockRejectedValueOnce(new ApiError('Cuenta suspendida', 402, suspendedPayload));

    const { result } = await renderHook(() => useCachedGet('/turnos', schema));

    await waitFor(() => expect(result.current.error).toBe('suspended'));
    expect(result.current.data).toBeNull();
    expect(result.current.savedAt).toBeNull();
  });

  it('al pedir de nuevo vuelve a cargar desde la API sin releer la copia', async () => {
    jest.mocked(apiGet).mockRejectedValueOnce(new TypeError('Network request failed'));
    const { result } = await renderHook(() => useCachedGet('/turnos', schema));
    await waitFor(() => expect(result.current.error).toBe('failed'));
    const readsBefore = jest.mocked(AsyncStorage.getItem).mock.calls.length;

    jest.mocked(apiGet).mockResolvedValueOnce({ nombre: 'Reintento' });
    await act(async () => {
      result.current.reload();
    });

    await waitFor(() => expect(result.current.data).toEqual({ nombre: 'Reintento' }));
    expect(result.current.error).toBeNull();
    expect(jest.mocked(AsyncStorage.getItem).mock.calls.length).toBe(readsBefore);
  });

  it('no actualiza la pantalla si se desmonta antes de que llegue la respuesta', async () => {
    let finish: (value: { nombre: string }) => void = () => undefined;
    jest.mocked(apiGet).mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    const { unmount } = await renderHook(() => useCachedGet('/turnos', schema));
    await unmount();

    await act(async () => finish({ nombre: 'Tarde' }));

    // Una respuesta que llega tarde no se guarda como copia de una pantalla que ya no existe.
    expect(await AsyncStorage.getItem('cache:anon:/turnos')).toBeNull();
  });
});
