import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type * as ReactType from 'react';
import type * as DatabaseModule from '@/lib/db/database';
import { AccessibilityInfo, Animated, AppState } from 'react-native';
import { colors, touch } from '@garita/tokens';
import { useCameraPermissions } from 'expo-camera';
import type { ShiftOfflineData } from '@garita/shared';
import { nfcAvailability } from '@/lib/nfc';
import { ThemeProvider, ThemeSwitch } from '@/ui';
import { setScanActionsForTesting } from './scan-action';
import { ScannerScreen } from './scanner-screen';

jest.mock('@/lib/nfc', () => ({
  nfcAvailability: jest.fn(),
  cancelNfcRead: jest.fn(async () => undefined),
  readFactoryUid: jest.fn(async () => '04AABBCC'),
  readNfcTag: jest.fn(async () => ({ uid: '04AABBCC' })),
}));

const mockBack = jest.fn();
const mockReplace = jest.fn();
const mockCanGoBack = jest.fn(() => true);
const mockCreateRepository = jest.fn();
jest.mock('@/lib/db/database', () => ({
  ...jest.requireActual<typeof DatabaseModule>('@/lib/db/database'),
  createDefaultFieldRepository: () => mockCreateRepository(),
}));
jest.mock('expo-router', () => ({
  useFocusEffect: (callback: () => void) => {
    const React = jest.requireActual('react') as typeof ReactType;
    React.useEffect(callback, [callback]);
  },
  useRouter: () => ({
    back: mockBack,
    replace: mockReplace,
    canGoBack: () => mockCanGoBack(),
  }),
}));

const shiftData: ShiftOfflineData = {
  shift: {
    id: 'shift-1',
    siteId: 'site-1',
    siteName: 'Depósito Ruta 9',
    startsAt: '2026-10-14T22:00:00.000Z',
    endsAt: '2026-10-15T06:00:00.000Z',
    timezone: 'UTC',
    assignmentId: 'assign-1',
  },
  rounds: [
    {
      roundId: 'round-1',
      roundVersionId: 'v-1',
      name: 'Perimetral',
      frequencyMinutes: 120,
      windowStartLocal: '22:00',
      windowEndLocal: '06:00',
      graceMinutes: 15,
      checkpointIds: ['cp-porton'],
    },
  ],
  windows: [
    {
      roundId: 'round-1',
      index: 0,
      startUtc: '2026-10-14T22:00:00.000Z',
      endUtc: '2026-10-15T00:00:00.000Z',
      label: '22:00–00:00',
    },
  ],
  checkpoints: [
    {
      id: 'cp-porton',
      name: 'Portón trasero',
      qrVersion: 1,
      nfcUid: null,
      isIndoor: false,
    },
  ],
  serverTime: { serverNowUtc: '2026-10-14T22:00:00.000Z' },
};

describe('<ScannerScreen />', () => {
  const requestPermissionMock = jest.fn();

  beforeEach(() => {
    AppState.currentState = 'active';
    jest.clearAllMocks();
    jest.mocked(nfcAvailability).mockResolvedValue('ready');
    jest
      .mocked(useCameraPermissions)
      .mockReturnValue([
        { granted: true, status: 'granted', canAskAgain: true, expires: 'never' } as never,
        requestPermissionMock,
        jest.fn() as never,
      ]);

    setScanActionsForTesting({
      now: () => new Date('2026-10-14T22:30:00.000Z'),
      online: async () => true,
      permissions: async () => 'ok',
      location: async () => ({
        status: 'ok',
        latitude: -34.6,
        longitude: -58.4,
        accuracyMeters: 10,
        simulation: 'not_simulated',
        takenAt: '2026-10-14T22:30:00.000Z',
      }),
      nfc: async () => 'on',
      uuid: () => '0199c2c6-958d-7a4a-9f4f-f2ca1b852040',
      send: jest.fn(async (request) =>
        request.scannedValue === 'invalid-qr' || request.method === 'nfc'
          ? {
              result: 'rejected' as const,
              recordId: request.recordId,
              reason:
                request.method === 'nfc' ? ('tag_not_associated' as const) : ('malformed' as const),
            }
          : {
              result: 'recorded' as const,
              recordId: '0199c2c6-958d-7a4a-9f4f-f2ca1b852040',
              checkpointId: 'cp-porton',
              countedFor: [{ roundId: 'round-1', windowIndex: 0, late: false }],
              outOfWindow: false,
            },
      ),
      repository: async () =>
        ({
          getSyncMeta: jest.fn(async () =>
            JSON.stringify({
              serverTime: '2026-10-14T22:30:00.000Z',
              elapsedMs: 1000,
              bootId: 'test-boot',
              offsetMs: 0,
            }),
          ),
          getShiftData: jest.fn(async () => shiftData),
          setSyncMeta: jest.fn(async () => undefined),
          saveCheckpointRecord: jest.fn(async () => undefined),
          listCheckpointRecords: jest.fn(async () => []),
          addPendingEvent: jest.fn(async () => undefined),
          markPendingEventSent: jest.fn(async () => undefined),
          updateCheckpointRecordServerResult: jest.fn(async () => undefined),
        }) as never,
      feedback: jest.fn(async () => undefined),
      triggerSync: jest.fn(),
    });
  });

  it('mounts exactly one NFC reader when camera permission is granted', async () => {
    await render(<ScannerScreen shiftData={shiftData} />);
    expect(await screen.findByRole('button', { name: 'Leer etiqueta' })).toBeOnTheScreen();
    expect(screen.getAllByRole('button', { name: 'Leer etiqueta' })).toHaveLength(1);
  });

  it('shows permission explanation and NFC alternative when camera permission is not granted', async () => {
    jest
      .mocked(useCameraPermissions)
      .mockReturnValue([
        { granted: false, status: 'denied', canAskAgain: true, expires: 'never' } as never,
        requestPermissionMock,
        jest.fn() as never,
      ]);

    await act(async () => {
      render(<ScannerScreen shiftData={shiftData} />);
      await Promise.resolve();
    });

    expect(screen.getByText('Permiso de cámara necesario')).toBeOnTheScreen();
    expect(
      screen.getByText(/Se requiere acceso a la cámara para escanear los códigos QR/),
    ).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Habilitar permiso de cámara' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Leer etiqueta' })).toBeOnTheScreen();

    // Clicking enable camera requests permission
    const enableButton = screen.getByRole('button', { name: 'Habilitar permiso de cámara' });
    await act(async () => {
      enableButton.props.onClick?.() ?? enableButton.props.onPress?.();
    });
    expect(requestPermissionMock).toHaveBeenCalledTimes(1);

    const nfcButton = screen.getByRole('button', { name: 'Leer etiqueta' });
    await act(async () => {
      nfcButton.props.onClick?.() ?? nfcButton.props.onPress?.();
    });
    expect(
      screen.getByText(
        'Etiqueta no válida para este turno. Intento guardado; se verificará al enviar.',
      ),
    ).toBeOnTheScreen();
  });

  it('renders camera view, toggles linterna, and navigates back', async () => {
    await act(async () => {
      render(<ScannerScreen shiftData={shiftData} />);
      await Promise.resolve();
    });

    expect(screen.getByTestId('camera-view')).toBeOnTheScreen();
    expect(screen.getByText('Linterna: OFF')).toBeOnTheScreen();

    // Toggle torch on
    const torchButton = screen.getByRole('button', { name: 'Encender linterna' });
    await act(async () => {
      torchButton.props.onClick?.() ?? torchButton.props.onPress?.();
    });
    expect(screen.getByText('Linterna: ON')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Apagar linterna' })).toBeOnTheScreen();

    // Back button
    const backButton = screen.getByRole('button', { name: 'Volver a la ronda' });
    await act(async () => {
      backButton.props.onClick?.() ?? backButton.props.onPress?.();
    });
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it('measures scan confirmation time and confirms in under 5 seconds', async () => {
    const onComplete = jest.fn();

    await act(async () => {
      await render(<ScannerScreen shiftData={shiftData} onScanComplete={onComplete} />);
      await Promise.resolve();
    });

    const cameraView = screen.getByTestId('camera-view');
    const startTime = performance.now();

    // Simulate QR code detection by CameraView
    await act(async () => {
      cameraView.props.onBarcodeScanned({
        type: 'qr',
        data: 'GQR1.cp-porton.1.signature123456789012345678901234567890',
      });
      await Promise.resolve();
    });

    const elapsed = performance.now() - startTime;
    // Requirement: Del QR en cuadro a la confirmación pasan menos de 5 segundos (<5000 ms)
    expect(elapsed).toBeLessThan(5000);

    expect(screen.getByText('Portón trasero registrado')).toBeOnTheScreen();
    expect(screen.getByRole('alert')).toHaveTextContent('Portón trasero registrado');
    expect(screen.getByRole('alert')).toHaveProp('accessibilityLiveRegion', 'assertive');
    expect(screen.getByRole('alert')).toHaveStyle({ backgroundColor: colors.light.successSoft });
    expect(onComplete).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'counted',
        message: 'Portón trasero registrado',
      }),
    );

    // Escanear otro punto resets scanner state
    const continueButton = screen.getByRole('button', { name: 'Escanear otro punto' });
    await act(async () => {
      continueButton.props.onClick?.() ?? continueButton.props.onPress?.();
    });
    expect(screen.queryByText('Portón trasero registrado')).toBeNull();
  });

  it.each(['Claro', 'Oscuro'])(
    'keeps camera controls dark and touchable in %s mode',
    async (mode) => {
      await render(
        <ThemeProvider>
          <ThemeSwitch />
          <ScannerScreen shiftData={shiftData} />
        </ThemeProvider>,
      );
      await fireEvent.press(screen.getByLabelText(mode));

      expect(screen.getByTestId('camera-view')).toHaveStyle({
        backgroundColor: colors.dark.background,
      });
      expect(screen.getByText('Apuntá al código QR del punto')).toHaveStyle({
        color: colors.dark.foreground,
        backgroundColor: `${colors.dark.background}D9`,
      });
      for (const name of ['Volver a la ronda', 'Encender linterna']) {
        expect(screen.getByRole('button', { name })).toHaveStyle({
          minHeight: touch.min,
          backgroundColor: `${colors.dark.background}D9`,
        });
      }
      expect(screen.getByText('← Volver')).toHaveStyle({ color: colors.dark.foreground });
      await fireEvent.press(screen.getByLabelText('Encender linterna'));
      expect(screen.getByText('Linterna: ON')).toHaveStyle({ color: colors.dark.foreground });
    },
  );

  it.each(['light', 'dark'] as const)(
    'announces a rejected scan and offers both recovery actions in %s mode',
    async (scheme) => {
      await render(
        <ThemeProvider>
          <ThemeSwitch />
          <ScannerScreen shiftData={shiftData} />
        </ThemeProvider>,
      );
      await fireEvent.press(screen.getByLabelText(scheme === 'light' ? 'Claro' : 'Oscuro'));
      await act(async () => {
        screen
          .getByTestId('camera-view')
          .props.onBarcodeScanned({ type: 'qr', data: 'invalid-qr' });
      });
      expect(screen.getByRole('alert')).toHaveProp('accessibilityLiveRegion', 'assertive');
      expect(screen.getByRole('alert')).toHaveStyle({ backgroundColor: colors[scheme].dangerSoft });
      expect(screen.getByRole('button', { name: 'Escanear otro punto' })).toBeOnTheScreen();
      expect(screen.getAllByRole('button', { name: 'Volver a la ronda' })).toHaveLength(2);
    },
  );

  it('shows the existing loading messages without mounting the camera', async () => {
    const view = await render(<ScannerScreen shiftData={null} />);
    expect(
      screen.getByRole('progressbar', { name: 'Cargando datos del turno...' }),
    ).toBeOnTheScreen();
    expect(screen.queryByTestId('camera-view')).toBeNull();

    jest
      .mocked(useCameraPermissions)
      .mockReturnValue([null, requestPermissionMock, jest.fn() as never]);
    await view.unmount();
    await render(<ScannerScreen shiftData={shiftData} />);
    expect(
      screen.getByRole('progressbar', { name: 'Verificando permisos de cámara...' }),
    ).toBeOnTheScreen();
    expect(screen.queryByTestId('camera-view')).toBeNull();
  });

  it('keeps processing feedback light on the dark camera surface', async () => {
    let finishFeedback = () => {};
    setScanActionsForTesting({
      feedback: () =>
        new Promise<void>((resolve) => {
          finishFeedback = resolve;
        }),
    });
    await render(<ScannerScreen shiftData={shiftData} />);
    await act(async () => {
      screen.getByTestId('camera-view').props.onBarcodeScanned({
        type: 'qr',
        data: 'GQR1.cp-porton.1.signature123456789012345678901234567890',
      });
    });
    expect(screen.getByText('Procesando escaneo...')).toHaveStyle({
      color: colors.dark.foreground,
    });
    expect(screen.queryByRole('alert')).toBeNull();
    await act(async () => {
      finishFeedback();
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Portón trasero registrado');
  });

  function cameraScanner() {
    return screen.getByTestId('camera-view').props;
  }

  type RenderResult = Awaited<ReturnType<typeof render>>;
  function reticleOf(view: RenderResult) {
    const match = view.container.queryAll(
      (node) => node.props.importantForAccessibility === 'no-hide-descendants',
    )[0];
    if (!match) throw new Error('No se encontró el visor');
    return match;
  }

  it('carga el turno desde la base local cuando no llega por props', async () => {
    mockCreateRepository.mockResolvedValue({ getShiftData: jest.fn(async () => shiftData) });
    await render(<ScannerScreen />);
    expect(await screen.findByRole('button', { name: 'Leer etiqueta' })).toBeOnTheScreen();
  });

  it('sigue con la cámara sin turno si la base local no se puede leer', async () => {
    mockCreateRepository.mockRejectedValue(new Error('base bloqueada'));
    await render(<ScannerScreen />);
    expect(await screen.findByTestId('camera-view')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Leer etiqueta' })).toBeNull();
  });

  it('avisa que no hay turno activo al escanear si la base local no tiene datos', async () => {
    const onComplete = jest.fn();
    mockCreateRepository.mockResolvedValue({ getShiftData: jest.fn(async () => null) });
    await render(<ScannerScreen onScanComplete={onComplete} />);
    await screen.findByTestId('camera-view');
    await act(async () => {
      cameraScanner().onBarcodeScanned({ type: 'qr', data: 'GQR1.cp-porton.1.sig' });
    });
    const error = {
      status: 'error',
      message: 'No hay turno activo para registrar puntos',
    };
    expect(screen.getByRole('alert')).toHaveTextContent(error.message);
    expect(onComplete).toHaveBeenCalledWith(error);
  });

  it('muestra un mensaje genérico si el escaneo no se puede procesar', async () => {
    const onComplete = jest.fn();
    setScanActionsForTesting({
      repository: async () => {
        throw new Error('base bloqueada');
      },
    });
    await render(<ScannerScreen shiftData={shiftData} onScanComplete={onComplete} />);
    await act(async () => {
      cameraScanner().onBarcodeScanned({ type: 'qr', data: 'GQR1.cp-porton.1.sig' });
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Error al procesar el código QR');
    expect(onComplete).toHaveBeenCalledWith({
      status: 'error',
      message: 'Error al procesar el código QR',
    });
  });

  it('ignora lecturas vacías y la misma lectura repetida antes de que se actualice la pantalla', async () => {
    const feedback = jest.fn(async () => undefined);
    setScanActionsForTesting({ feedback });
    await render(<ScannerScreen shiftData={shiftData} />);
    const scan = {
      type: 'qr',
      data: 'GQR1.cp-porton.1.sig1234567890123456789012345678901234567890',
    };
    await act(async () => {
      cameraScanner().onBarcodeScanned({ type: 'qr', data: '' });
      cameraScanner().onBarcodeScanned(scan);
      cameraScanner().onBarcodeScanned(scan);
    });
    expect(feedback).toHaveBeenCalledTimes(1);
  });

  it('anima la línea del visor cuando el sistema no pide reducir movimiento y la detiene al salir', async () => {
    const loopStart = jest.fn();
    const loopStop = jest.fn();
    const loop = jest
      .spyOn(Animated, 'loop')
      .mockReturnValue({ start: loopStart, stop: loopStop } as never);
    const reduceMotion = jest.mocked(AccessibilityInfo.isReduceMotionEnabled);
    const original = reduceMotion.getMockImplementation();
    reduceMotion.mockResolvedValueOnce(false);
    try {
      const view = await render(<ScannerScreen shiftData={shiftData} />);
      await act(async () => {
        fireEvent(reticleOf(view), 'layout', { nativeEvent: { layout: { height: 300 } } });
      });
      expect(loopStart).toHaveBeenCalledTimes(1);
      await view.unmount();
      expect(loopStop).toHaveBeenCalledTimes(1);
    } finally {
      loop.mockRestore();
      reduceMotion.mockReset();
      reduceMotion.mockImplementation(original);
    }
  });

  it('no anima la línea del visor si el sistema pide reducir movimiento', async () => {
    const loop = jest.spyOn(Animated, 'loop');
    const reduceMotion = jest.mocked(AccessibilityInfo.isReduceMotionEnabled);
    const original = reduceMotion.getMockImplementation();
    reduceMotion.mockResolvedValueOnce(true);
    try {
      const view = await render(<ScannerScreen shiftData={shiftData} />);
      await act(async () => {
        fireEvent(reticleOf(view), 'layout', { nativeEvent: { layout: { height: 300 } } });
      });
      expect(loop).not.toHaveBeenCalled();
    } finally {
      loop.mockRestore();
      reduceMotion.mockReset();
      reduceMotion.mockImplementation(original);
    }
  });

  it('deja la línea quieta si no se puede consultar la preferencia de movimiento', async () => {
    const loop = jest.spyOn(Animated, 'loop');
    const reduceMotion = jest.mocked(AccessibilityInfo.isReduceMotionEnabled);
    const original = reduceMotion.getMockImplementation();
    reduceMotion.mockRejectedValueOnce(new Error('sin preferencia'));
    try {
      const view = await render(<ScannerScreen shiftData={shiftData} />);
      await act(async () => {
        fireEvent(reticleOf(view), 'layout', { nativeEvent: { layout: { height: 300 } } });
      });
      expect(loop).not.toHaveBeenCalled();
    } finally {
      loop.mockRestore();
      reduceMotion.mockReset();
      reduceMotion.mockImplementation(original);
    }
  });

  it('vuelve a la ronda por el turno cuando no hay historial de navegación', async () => {
    mockCanGoBack.mockReturnValueOnce(false);
    await render(<ScannerScreen shiftData={shiftData} />);
    fireEvent.press(screen.getByRole('button', { name: 'Volver a la ronda' }));
    expect(mockReplace).toHaveBeenCalledWith('/turno/shift-1');
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('vuelve al inicio del guardia cuando no hay turno ni historial de navegación', async () => {
    mockCreateRepository.mockResolvedValue({ getShiftData: jest.fn(async () => null) });
    mockCanGoBack.mockReturnValueOnce(false);
    await render(<ScannerScreen />);
    await screen.findByTestId('camera-view');
    fireEvent.press(screen.getByRole('button', { name: 'Volver a la ronda' }));
    expect(mockReplace).toHaveBeenCalledWith('/(guard)');
  });

  it('conserva el resultado del último escaneo si el permiso de cámara se pierde', async () => {
    const view = await render(<ScannerScreen shiftData={shiftData} />);
    await act(async () => {
      cameraScanner().onBarcodeScanned({
        type: 'qr',
        data: 'GQR1.cp-porton.1.sig1234567890123456789012345678901234567890',
      });
    });
    jest
      .mocked(useCameraPermissions)
      .mockReturnValue([
        { granted: false, status: 'denied', canAskAgain: true, expires: 'never' } as never,
        requestPermissionMock,
        jest.fn() as never,
      ]);
    await view.rerender(<ScannerScreen shiftData={shiftData} />);
    expect(screen.getByText('Permiso de cámara necesario')).toBeOnTheScreen();
    expect(screen.getByText('Portón trasero registrado')).toBeOnTheScreen();
  });
});
