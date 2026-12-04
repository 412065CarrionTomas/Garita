import { createElement } from 'react';
import { act, render } from '@testing-library/react-native';
import * as Network from 'expo-network';
import { ApiError, apiDelete, apiRequest } from '@/lib/api-client';
import { cancelNfcRead, readNfcTag } from '@/lib/nfc';
import { NotSecureNfcTag, withSecureNfcTag } from '@/lib/nfc-secure';
import { playSuccessFeedback } from '@/features/escaneo/feedback';
import type * as ApiClientModule from '@/lib/api-client';
import type * as NfcSecureModule from '@/lib/nfc-secure';
import { useTagAssociation, type TagPhase, type TagTarget } from './use-tag-association';

jest.mock('expo-network', () => ({ getNetworkStateAsync: jest.fn() }));
jest.mock('@/lib/api-client', () => ({
  ...jest.requireActual<typeof ApiClientModule>('@/lib/api-client'),
  apiRequest: jest.fn(),
  apiDelete: jest.fn(),
}));
jest.mock('@/lib/nfc', () => ({
  cancelNfcRead: jest.fn(async () => undefined),
  readNfcTag: jest.fn(),
}));
jest.mock('@/lib/nfc-secure', () => ({
  ...jest.requireActual<typeof NfcSecureModule>('@/lib/nfc-secure'),
  withSecureNfcTag: jest.fn(),
}));
jest.mock('@/features/escaneo/feedback', () => ({
  playSuccessFeedback: jest.fn(async () => undefined),
}));

const point: TagTarget = { id: 'point-1', name: 'Portón' };
const onChanged = jest.fn();

async function setup() {
  const latest: { value: ReturnType<typeof useTagAssociation> | null } = { value: null };
  function Probe() {
    latest.value = useTagAssociation(onChanged);
    return null;
  }
  const view = await render(createElement(Probe));
  const hook = () => {
    if (!latest.value) throw new Error('El hook no se montó');
    return latest.value;
  };
  return { hook, view };
}

/** Pasa la acción asociada a la configuración real: el callback recibe una etiqueta de prueba. */
function secureTag(transceive: (apdu: string) => Promise<string> = async () => '9000') {
  return { uid: '04AABBCC', version: '0'.repeat(56), transceive };
}

describe('useTagAssociation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(Network.getNetworkStateAsync).mockResolvedValue({
      isConnected: true,
      isInternetReachable: true,
    } as never);
    jest.mocked(readNfcTag).mockResolvedValue({ uid: '04AABBCC', sdmMessage: 'SUN-1' } as never);
    jest.mocked(apiRequest).mockResolvedValue({ id: 'point-1', status: 'ok' } as never);
    jest.mocked(apiDelete).mockResolvedValue(undefined as never);
  });

  it('arranca sin fase y limpia la lectura al desmontar', async () => {
    const { hook, view } = await setup();
    expect(hook().phase).toEqual({ kind: 'idle' });
    await view.unmount();
    expect(cancelNfcRead).toHaveBeenCalled();
  });

  it('no lee la etiqueta sin conexión y lo informa', async () => {
    jest.mocked(Network.getNetworkStateAsync).mockResolvedValueOnce({
      isConnected: false,
      isInternetReachable: false,
    } as never);
    const { hook } = await setup();
    await act(async () => {
      await hook().associate(point);
    });
    expect(hook().phase).toEqual({
      kind: 'error',
      action: 'associate',
      message: 'Se necesita conexión para asociar una etiqueta.',
    });
    expect(withSecureNfcTag).not.toHaveBeenCalled();
  });

  it('configura una etiqueta segura por pasos y confirma la lectura de prueba', async () => {
    jest
      .mocked(withSecureNfcTag)
      .mockImplementationOnce(
        async (action) => action(secureTag(async (apdu) => `respuesta:${apdu}`) as never) as never,
      );
    jest
      .mocked(apiRequest)
      .mockResolvedValueOnce({ apdu: 'A1', sessionId: 'sesion-1', complete: false } as never)
      .mockResolvedValueOnce({ apdu: null, sessionId: 'sesion-1', complete: true } as never)
      .mockResolvedValueOnce({ id: 'point-1', status: 'ok' } as never);
    const { hook } = await setup();
    await act(async () => {
      await hook().associate(point);
    });
    expect(apiRequest).toHaveBeenNthCalledWith(
      2,
      'POST',
      '/etiquetas-seguras/configuracion/sesion-1/comando',
      expect.anything(),
      { response: 'respuesta:A1' },
    );
    expect(apiRequest).toHaveBeenLastCalledWith(
      'POST',
      '/etiquetas-seguras/configuracion/sesion-1/confirmar',
      expect.anything(),
      { sdmMessage: 'SUN-1' },
    );
    expect(hook().phase).toEqual({ kind: 'done', secure: true });
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(playSuccessFeedback).toHaveBeenCalledTimes(1);
    expect(cancelNfcRead).toHaveBeenCalled();
  });

  it('informa que la configuración no se completó si la API no la da por terminada', async () => {
    jest
      .mocked(withSecureNfcTag)
      .mockImplementationOnce(async (action) => action(secureTag() as never) as never);
    jest
      .mocked(apiRequest)
      .mockResolvedValueOnce({ apdu: null, sessionId: 'sesion-2', complete: false } as never);
    const { hook } = await setup();
    await act(async () => {
      await hook().associate(point);
    });
    expect(hook().phase).toEqual({
      kind: 'error',
      action: 'associate',
      message: 'La configuración no se completó. Volvé a acercar la etiqueta.',
    });
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('pide volver a leer si la lectura de prueba no trae el mensaje SUN', async () => {
    jest
      .mocked(withSecureNfcTag)
      .mockImplementationOnce(async (action) => action(secureTag() as never) as never);
    jest
      .mocked(apiRequest)
      .mockResolvedValueOnce({ apdu: null, sessionId: 'sesion-3', complete: true } as never);
    jest.mocked(readNfcTag).mockResolvedValueOnce({ uid: '04AABBCC' } as never);
    const { hook } = await setup();
    await act(async () => {
      await hook().associate(point);
    });
    expect(hook().phase).toMatchObject({
      kind: 'error',
      message: 'La configuración no se completó. Volvé a acercar la etiqueta.',
    });
  });

  it.each([
    [
      new ApiError('Etiqueta no disponible', 422),
      'Esta etiqueta no está disponible para tu empresa.',
    ],
    [new ApiError('Ya asociada a otro punto', 409), 'Ya asociada a otro punto'],
    [new ApiError('Sin clave maestra', 503), 'Sin clave maestra'],
    [new ApiError('Falla', 500), 'La configuración no se completó. Volvé a acercar la etiqueta.'],
  ])('muestra el motivo del error de configuración %#', async (error, message) => {
    jest.mocked(withSecureNfcTag).mockRejectedValueOnce(error);
    const { hook } = await setup();
    await act(async () => {
      await hook().associate(point);
    });
    expect(hook().phase).toEqual({ kind: 'error', action: 'associate', message });
  });

  it('asocia una etiqueta básica por su UID cuando no es segura', async () => {
    jest.mocked(withSecureNfcTag).mockRejectedValueOnce(new NotSecureNfcTag('04:aa:bb:cc'));
    const { hook } = await setup();
    await act(async () => {
      await hook().associate(point);
    });
    expect(apiRequest).toHaveBeenCalledWith(
      'PUT',
      '/puntos/point-1/etiqueta-nfc',
      expect.anything(),
      { uid: '04AABBCC', confirmMove: false },
    );
    expect(hook().phase).toEqual({ kind: 'done', secure: false });
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it('pide confirmar el movimiento si la etiqueta ya está en otro punto', async () => {
    jest.mocked(withSecureNfcTag).mockRejectedValueOnce(new NotSecureNfcTag('04AABBCC'));
    jest.mocked(apiRequest).mockRejectedValueOnce(
      new ApiError('mover', 409, {
        code: 'NFC_TAG_MOVE_CONFIRMATION_REQUIRED',
        checkpointName: 'Galpón',
      }),
    );
    const { hook } = await setup();
    await act(async () => {
      await hook().associate(point);
    });
    expect(hook().phase).toEqual({
      kind: 'move',
      uid: '04AABBCC',
      otherName: 'Galpón',
    });
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('usa un nombre genérico si el movimiento no informa el otro punto', async () => {
    jest.mocked(withSecureNfcTag).mockRejectedValueOnce(new NotSecureNfcTag('04AABBCC'));
    jest
      .mocked(apiRequest)
      .mockRejectedValueOnce(
        new ApiError('mover', 409, { code: 'NFC_TAG_MOVE_CONFIRMATION_REQUIRED' }),
      );
    const { hook } = await setup();
    await act(async () => {
      await hook().associate(point);
    });
    expect(hook().phase).toMatchObject({ kind: 'move', otherName: 'otro punto' });
  });

  it.each([
    [new ApiError('no disponible', 422), 'Esta etiqueta no está disponible para tu empresa.'],
    [new ApiError('carrera', 409), 'carrera'],
    [
      new TypeError('Network request failed'),
      'No se pudo guardar la etiqueta. Revisá la conexión.',
    ],
  ])('muestra el error al guardar la etiqueta básica %#', async (error, message) => {
    jest.mocked(withSecureNfcTag).mockRejectedValueOnce(new NotSecureNfcTag('04AABBCC'));
    jest.mocked(apiRequest).mockRejectedValueOnce(error);
    const { hook } = await setup();
    await act(async () => {
      await hook().associate(point);
    });
    expect(hook().phase).toEqual({ kind: 'error', action: 'associate', message });
  });

  it('confirma el movimiento de la etiqueta y guarda el cambio', async () => {
    jest.mocked(withSecureNfcTag).mockRejectedValueOnce(new NotSecureNfcTag('04AABBCC'));
    jest.mocked(apiRequest).mockRejectedValueOnce(
      new ApiError('mover', 409, {
        code: 'NFC_TAG_MOVE_CONFIRMATION_REQUIRED',
        checkpointName: 'Galpón',
      }),
    );
    const { hook } = await setup();
    await act(async () => {
      await hook().associate(point);
    });
    await act(async () => {
      await hook().confirmMove(point);
    });
    expect(apiRequest).toHaveBeenLastCalledWith(
      'PUT',
      '/puntos/point-1/etiqueta-nfc',
      expect.anything(),
      { uid: '04AABBCC', confirmMove: true },
    );
    expect(hook().phase).toEqual({ kind: 'done', secure: false });
  });

  it('no confirma ningún movimiento si no hay uno pendiente', async () => {
    const { hook } = await setup();
    await act(async () => {
      await hook().confirmMove(point);
    });
    expect(apiRequest).not.toHaveBeenCalled();
    expect(hook().phase).toEqual({ kind: 'idle' });
  });

  it('descarta el resultado de una asociación cancelada mientras se guardaba', async () => {
    jest.mocked(withSecureNfcTag).mockRejectedValueOnce(new NotSecureNfcTag('04AABBCC'));
    const { hook } = await setup();
    jest.mocked(apiRequest).mockImplementationOnce(async () => {
      hook().reset();
      throw new TypeError('Network request failed');
    });
    await act(async () => {
      await hook().associate(point);
    });
    expect(hook().phase).toEqual({ kind: 'idle' });
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('corta la configuración segura si se cancela antes de terminar', async () => {
    const { hook } = await setup();
    jest.mocked(withSecureNfcTag).mockImplementationOnce(
      async (action) =>
        action(
          secureTag(async () => {
            hook().reset();
            return '9000';
          }) as never,
        ) as never,
    );
    jest
      .mocked(apiRequest)
      .mockResolvedValueOnce({ apdu: 'A1', sessionId: 'sesion-4', complete: false } as never);
    await act(async () => {
      await hook().associate(point);
    });
    expect(hook().phase).toEqual({ kind: 'idle' });
    expect(apiRequest).toHaveBeenCalledTimes(1);
    expect(readNfcTag).not.toHaveBeenCalled();
  });

  it('quita la etiqueta del punto y avisa del cambio', async () => {
    const { hook } = await setup();
    await act(async () => {
      hook().askRemove();
    });
    expect(hook().phase).toEqual({ kind: 'confirmRemove' });
    await act(async () => {
      await hook().remove(point);
    });
    expect(apiDelete).toHaveBeenCalledWith('/puntos/point-1/etiqueta-nfc', expect.anything());
    expect(hook().phase).toEqual({ kind: 'removed' });
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it('informa si no se pudo quitar la etiqueta', async () => {
    jest.mocked(apiDelete).mockRejectedValueOnce(new TypeError('Network request failed'));
    const { hook } = await setup();
    await act(async () => {
      await hook().remove(point);
    });
    expect(hook().phase).toEqual({
      kind: 'error',
      action: 'remove',
      message: 'No se pudo quitar la etiqueta. Revisá la conexión.',
    });
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('no muestra error si la baja se canceló mientras se enviaba', async () => {
    const { hook } = await setup();
    jest.mocked(apiDelete).mockImplementationOnce(async () => {
      hook().reset();
      throw new TypeError('Network request failed');
    });
    await act(async () => {
      await hook().remove(point);
    });
    expect(hook().phase).toEqual({ kind: 'idle' });
  });

  it('no avisa del cambio si la baja se canceló antes de confirmarse', async () => {
    const { hook } = await setup();
    jest.mocked(apiDelete).mockImplementationOnce(async () => {
      hook().reset();
      return undefined as never;
    });
    await act(async () => {
      await hook().remove(point);
    });
    expect(onChanged).not.toHaveBeenCalled();
    expect(hook().phase).toEqual({ kind: 'idle' });
  });

  it('reinicia la hoja y corta la lectura en curso', async () => {
    const { hook } = await setup();
    jest.mocked(cancelNfcRead).mockClear();
    await act(async () => {
      hook().reset();
    });
    expect(hook().phase).toEqual({ kind: 'idle' });
    expect(cancelNfcRead).toHaveBeenCalledTimes(1);
  });

  it('muestra la fase de lectura mientras espera la etiqueta', async () => {
    let finish: () => void = () => undefined;
    jest.mocked(withSecureNfcTag).mockImplementationOnce(
      () =>
        new Promise<never>((_resolve, reject) => {
          finish = () => reject(new Error('cancelado'));
        }),
    );
    const { hook } = await setup();
    let pending: Promise<void> = Promise.resolve();
    await act(async () => {
      pending = hook().associate(point);
    });
    expect(hook().phase).toEqual<TagPhase>({ kind: 'reading' });
    await act(async () => {
      finish();
      await pending;
    });
    expect(hook().phase).toMatchObject({ kind: 'error' });
  });
});
