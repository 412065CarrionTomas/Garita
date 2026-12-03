import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type * as ReactType from 'react';
import { AppState, Platform } from 'react-native';
import { cancelNfcRead, nfcAvailability, openNfcSettings, readNfcTag } from '@/lib/nfc';
import type { ShiftOfflineData } from '@garita/shared';
import { processScan } from './scan-action';
import { NfcReader } from './nfc-reader';

jest.mock('@/lib/nfc', () => ({
  nfcAvailability: jest.fn(),
  cancelNfcRead: jest.fn(async () => undefined),
  openNfcSettings: jest.fn(async () => undefined),
  readNfcTag: jest.fn(),
}));
jest.mock('./scan-action', () => ({ processScan: jest.fn() }));
jest.mock('expo-router', () => ({
  useFocusEffect: (callback: () => void) => {
    const React = jest.requireActual('react') as typeof ReactType;
    React.useEffect(callback, [callback]);
  },
}));
const data = { checkpoints: [{ nfcUid: '04AABBCC' }] } as ShiftOfflineData;
const originalOS = Platform.OS;
const originalState = AppState.currentState;
beforeEach(() => {
  jest.clearAllMocks();
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  AppState.currentState = 'active';
  jest.mocked(nfcAvailability).mockResolvedValue('ready');
  jest.mocked(processScan).mockResolvedValue({
    status: 'invalid_attempt',
    reason: 'tag_not_associated',
    recordId: 'id',
    message: 'Etiqueta no válida. Intento guardado.',
  });
});
afterAll(() => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: originalOS });
  AppState.currentState = originalState;
});

it('CA1 / BDD1: Android escucha sin botón y cancela al salir', async () => {
  const view = await render(<NfcReader shiftData={data} />);
  await waitFor(() => expect(readNfcTag).toHaveBeenCalledWith(expect.any(Function)));
  const callback = (
    jest.mocked(readNfcTag).mock.calls[0] as unknown as [
      (tag: { uid: string; sdmMessage?: string }) => void,
    ]
  )[0];
  await act(async () => callback({ uid: '04AABBCC', sdmMessage: 'garita:nfc?e=aa&c=bb' }));
  expect(processScan).toHaveBeenCalledWith(
    '04AABBCC',
    data,
    'nfc',
    expect.any(Function),
    'garita:nfc?e=aa&c=bb',
  );
  expect(screen.getByRole('alert')).toHaveTextContent('Etiqueta no válida. Intento guardado.');
  expect(screen.queryByRole('button', { name: 'Leer etiqueta' })).toBeNull();
  await view.unmount();
  await waitFor(() => expect(cancelNfcRead).toHaveBeenCalledTimes(2));
});

it('CA2 / BDD2: iPhone lee solamente al tocar Leer etiqueta', async () => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  jest.mocked(readNfcTag).mockResolvedValue({ uid: '04AABBCC' });
  await render(<NfcReader shiftData={data} />);
  const button = await screen.findByRole('button', { name: 'Leer etiqueta' });
  expect(readNfcTag).not.toHaveBeenCalled();
  await fireEvent.press(button);
  expect(readNfcTag).toHaveBeenCalledWith();
  expect(processScan).toHaveBeenCalled();
});

it('BDD4: apagado informa y abre ajustes', async () => {
  jest.mocked(nfcAvailability).mockResolvedValue('disabled');
  await render(<NfcReader shiftData={data} />);
  expect(await screen.findByText('El NFC está apagado')).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Abrir ajustes' }));
  expect(openNfcSettings).toHaveBeenCalled();
  expect(readNfcTag).not.toHaveBeenCalled();
});

it('CA4: sin NFC no muestra ninguna mención ni acción NFC', async () => {
  jest.mocked(nfcAvailability).mockResolvedValue('unsupported');
  await render(<NfcReader shiftData={data} />);
  await waitFor(() => expect(nfcAvailability).toHaveBeenCalled());
  expect(screen.queryAllByRole('button')).toHaveLength(0);
  expect(screen.queryByText(/NFC|etiqueta/)).toBeNull();
});

it('BDD3: muestra el motivo de etiqueta reemplazada validado por el servidor', async () => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  jest.mocked(readNfcTag).mockResolvedValue({ uid: '04AABBCC' });
  jest.mocked(processScan).mockResolvedValue({
    status: 'invalid_attempt',
    reason: 'tag_replaced',
    recordId: 'id',
    message: 'Etiqueta reemplazada. Intento guardado.',
  });
  await render(<NfcReader shiftData={data} />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Leer etiqueta' }));
  expect(screen.getByRole('alert')).toHaveTextContent('Etiqueta reemplazada. Intento guardado.');
});

it('refreshes the parent after local persistence and after server reconciliation', async () => {
  const onSaved = jest.fn();
  jest.mocked(processScan).mockImplementation((_uid, _data, _method, saved) => {
    const result = {
      status: 'invalid_attempt' as const,
      reason: 'tag_not_associated' as const,
      recordId: 'id',
      message: 'Intento guardado',
    };
    saved?.(result);
    return Promise.resolve(result);
  });
  await render(<NfcReader shiftData={data} onSaved={onSaved} />);
  await waitFor(() => expect(readNfcTag).toHaveBeenCalled());
  const [callback] = jest.mocked(readNfcTag).mock.calls[0] as unknown as [
    (tag: { uid: string }) => void,
  ];
  await act(async () => {
    callback?.({ uid: '04AABBCC' });
  });
  expect(onSaved).toHaveBeenCalledTimes(2);
});

it('no reinicia el lector cuando la pantalla relee el turno y usa los últimos datos', async () => {
  const onResult = jest.fn();
  const view = await render(<NfcReader shiftData={data} onSaved={jest.fn()} onResult={onResult} />);
  await waitFor(() => expect(readNfcTag).toHaveBeenCalledTimes(1));
  const fresh = { checkpoints: [{ nfcUid: '04DDEEFF' }] } as ShiftOfflineData;
  await view.rerender(<NfcReader shiftData={fresh} onSaved={jest.fn()} onResult={onResult} />);
  await act(() => Promise.resolve());
  expect(readNfcTag).toHaveBeenCalledTimes(1);
  expect(cancelNfcRead).toHaveBeenCalledTimes(1);
  const [callback] = jest.mocked(readNfcTag).mock.calls[0] as unknown as [
    (tag: { uid: string }) => void,
  ];
  await act(async () => callback({ uid: '04DDEEFF' }));
  expect(jest.mocked(processScan).mock.calls[0]?.[1]).toBe(fresh);
  expect(onResult).toHaveBeenCalledWith(expect.objectContaining({ status: 'invalid_attempt' }));
  expect(screen.queryByRole('alert')).toBeNull();
});

it('no procesa una etiqueta que llega cuando el lector ya se cerró', async () => {
  const view = await render(<NfcReader shiftData={data} />);
  await waitFor(() => expect(readNfcTag).toHaveBeenCalledTimes(1));
  const [callback] = jest.mocked(readNfcTag).mock.calls[0] as unknown as [
    (tag: { uid: string }) => void,
  ];
  await view.unmount();
  await act(async () => callback({ uid: '04AABBCC' }));
  expect(processScan).not.toHaveBeenCalled();
});

it('descarta una lectura repetida mientras la anterior todavía se guarda', async () => {
  let finish: (value: Awaited<ReturnType<typeof processScan>>) => void = () => undefined;
  jest.mocked(processScan).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await render(<NfcReader shiftData={data} />);
  await waitFor(() => expect(readNfcTag).toHaveBeenCalledTimes(1));
  const [callback] = jest.mocked(readNfcTag).mock.calls[0] as unknown as [
    (tag: { uid: string }) => void,
  ];
  await act(async () => {
    callback({ uid: '04AABBCC' });
    callback({ uid: '04AABBCC' });
  });
  expect(processScan).toHaveBeenCalledTimes(1);
  await act(async () => {
    finish({
      status: 'invalid_attempt',
      reason: 'tag_not_associated',
      recordId: 'id',
      message: 'Guardado',
    });
  });
  expect(screen.getByRole('alert')).toHaveTextContent('Guardado');
});

it('avisa si la lectura falla al guardarse', async () => {
  jest.mocked(processScan).mockRejectedValueOnce(new Error('disco lleno'));
  await render(<NfcReader shiftData={data} />);
  await waitFor(() => expect(readNfcTag).toHaveBeenCalledTimes(1));
  const [callback] = jest.mocked(readNfcTag).mock.calls[0] as unknown as [
    (tag: { uid: string }) => void,
  ];
  await act(async () => callback({ uid: '04AABBCC' }));
  expect(screen.getByRole('alert')).toHaveTextContent(
    'No pudimos guardar la lectura. Volvé a acercar la etiqueta.',
  );
});

it('no inicia la lectura NFC si la app no está en primer plano', async () => {
  AppState.currentState = 'background';
  await render(<NfcReader shiftData={data} />);
  await waitFor(() => expect(cancelNfcRead).toHaveBeenCalled());
  expect(nfcAvailability).not.toHaveBeenCalled();
  expect(readNfcTag).not.toHaveBeenCalled();
  AppState.currentState = 'active';
});

it('en iOS, leer dos veces seguidas espera la primera lectura', async () => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  let finishRead: (tag: { uid: string }) => void = () => undefined;
  jest.mocked(readNfcTag).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishRead = resolve;
      }),
  );
  await render(<NfcReader shiftData={data} />);
  const button = await screen.findByRole('button', { name: 'Leer etiqueta' });
  await act(async () => {
    fireEvent.press(button);
    fireEvent.press(button);
  });
  expect(readNfcTag).toHaveBeenCalledTimes(1);
  await act(async () => {
    finishRead({ uid: '04AABBCC' });
  });
  expect(processScan).toHaveBeenCalledTimes(1);
});

it('en iOS, informa si la lectura se cancela o la etiqueta no se puede leer', async () => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  jest.mocked(readNfcTag).mockRejectedValueOnce(new Error('cancelada'));
  await render(<NfcReader shiftData={data} />);
  await act(async () => {
    fireEvent.press(await screen.findByRole('button', { name: 'Leer etiqueta' }));
  });
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Lectura cancelada o etiqueta no legible. Volvé a intentar.',
  );
});

it('muestra el botón de código QR y lo usa cuando la pantalla lo pide', async () => {
  const onQr = jest.fn();
  jest.mocked(nfcAvailability).mockResolvedValue('unsupported');
  await render(<NfcReader shiftData={data} onQr={onQr} />);
  fireEvent.press(await screen.findByRole('button', { name: 'Escanear código QR' }));
  expect(onQr).toHaveBeenCalledTimes(1);
});

it('destaca el código QR como acción principal si el punto no tiene etiqueta', async () => {
  const onQr = jest.fn();
  const withoutTags = { checkpoints: [{ nfcUid: null }] } as unknown as ShiftOfflineData;
  await render(<NfcReader shiftData={withoutTags} onQr={onQr} />);
  const qr = await screen.findByRole('button', { name: 'Escanear código QR' });
  expect(qr).toBeOnTheScreen();
  expect(
    await screen.findByText('Podés registrar con una etiqueta o con el código QR.'),
  ).toBeOnTheScreen();
});

it('avisa si no se pueden abrir los ajustes del NFC', async () => {
  jest.mocked(nfcAvailability).mockResolvedValue('disabled');
  jest.mocked(openNfcSettings).mockRejectedValueOnce(new Error('sin ajustes'));
  await render(<NfcReader shiftData={data} />);
  await act(async () => {
    fireEvent.press(await screen.findByRole('button', { name: 'Abrir ajustes' }));
  });
  expect(screen.getByText('No pudimos abrir los ajustes.')).toBeOnTheScreen();
});
