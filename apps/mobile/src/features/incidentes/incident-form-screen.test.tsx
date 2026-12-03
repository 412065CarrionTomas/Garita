import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import type { PendingFieldEvent, ShiftOfflineData } from '@garita/shared';
import * as ImagePicker from 'expo-image-picker';
import { createDefaultFieldRepository } from '@/lib/db/database';
import { readClock } from '@/lib/clock/clock';
import { getCurrentLocation } from '@/lib/location';
import { processSyncQueue } from '@/lib/cola';
import { reduceIncidentPhoto } from '@/lib/fotos/reduce-photo';
import { processIncidentPhotos } from '@/lib/fotos/photo-queue';
import { IncidentFormScreen } from './incident-form-screen';

jest.mock('expo-router', () => ({ useRouter: () => ({ back: jest.fn() }) }));
jest.mock('expo-image-picker', () => ({
  requestMediaLibraryPermissionsAsync: jest.fn(),
  launchImageLibraryAsync: jest.fn(),
  requestCameraPermissionsAsync: jest.fn(),
  launchCameraAsync: jest.fn(),
}));
jest.mock('@/lib/db/database', () => ({ createDefaultFieldRepository: jest.fn() }));
jest.mock('@/lib/clock/clock', () => ({ readClock: jest.fn() }));
jest.mock('@/lib/location', () => ({ getCurrentLocation: jest.fn() }));
jest.mock('@/lib/cola', () => ({ processSyncQueue: jest.fn() }));
jest.mock('@/lib/fotos/reduce-photo', () => ({ reduceIncidentPhoto: jest.fn() }));
jest.mock('@/lib/fotos/photo-queue', () => ({ processIncidentPhotos: jest.fn() }));

const shiftData = {
  shift: {
    id: 'shift-1',
    siteId: 'site-1',
    siteName: 'Predio norte',
    startsAt: '2026-10-21T08:00:00.000Z',
    endsAt: '2026-10-21T16:00:00.000Z',
    timezone: 'UTC',
    assignmentId: 'assignment-1',
  },
  rounds: [],
  windows: [],
  checkpoints: [],
  serverTime: { serverNowUtc: '2026-10-21T09:00:00.000Z' },
} satisfies ShiftOfflineData;

describe('<IncidentFormScreen />', () => {
  it('persists photos before sending the event and processes them after event sync finishes', async () => {
    const addPendingEvent = jest.fn(async () => undefined);
    const addIncidentPhoto = jest.fn(async () => undefined);
    jest.mocked(createDefaultFieldRepository).mockResolvedValue({
      addPendingEvent,
      addIncidentPhoto,
    } as never);
    jest.mocked(readClock).mockResolvedValue({
      deviceTime: '2026-10-21T09:00:00.000Z',
      trustedAt: null,
      elapsedMs: 0,
      bootId: 'boot-1',
      timeStatus: 'unverifiable',
      referenceOffsetMs: null,
    });
    jest.mocked(getCurrentLocation).mockRejectedValue(new Error('sin ubicación'));
    jest
      .mocked(ImagePicker.requestMediaLibraryPermissionsAsync)
      .mockResolvedValue({ granted: true } as never);
    jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValue({
      canceled: false,
      assets: [{ uri: 'file:///chosen.jpg', width: 100, height: 100 }],
    } as never);
    let finishReduction!: (photo: Awaited<ReturnType<typeof reduceIncidentPhoto>>) => void;
    jest.mocked(reduceIncidentPhoto).mockReturnValue(
      new Promise((resolve) => {
        finishReduction = resolve;
      }),
    );
    let finishSync!: (result: Awaited<ReturnType<typeof processSyncQueue>>) => void;
    jest.mocked(processSyncQueue).mockReturnValue(
      new Promise((resolve) => {
        finishSync = resolve;
      }),
    );
    const view = await render(
      <IncidentFormScreen shiftId="00000000-0000-4000-8000-000000000001" shiftData={shiftData} />,
    );
    await fireEvent.press(view.getByLabelText('Elegir de galería'));
    await fireEvent.press(view.getByLabelText('Guardar incidente'));
    await waitFor(() => expect(reduceIncidentPhoto).toHaveBeenCalled());
    expect(processSyncQueue).not.toHaveBeenCalled();
    await act(async () => {
      finishReduction({ uri: 'file:///reduced.jpg' } as never);
    });
    await waitFor(() => expect(processSyncQueue).toHaveBeenCalled());
    expect(addIncidentPhoto).toHaveBeenCalled();
    expect(processIncidentPhotos).not.toHaveBeenCalled();
    await act(async () => {
      finishSync({ processed: 1, batchesSent: 1, success: true, rejected: 0 });
    });
    expect(processIncidentPhotos).toHaveBeenCalled();
  });
  it('still processes photos when the sync queue fails', async () => {
    jest.mocked(processIncidentPhotos).mockClear();
    jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValue({
      canceled: false,
      assets: [{ uri: 'file:///chosen.jpg', width: 100, height: 100 }],
    } as never);
    jest.mocked(reduceIncidentPhoto).mockResolvedValue({ uri: 'file:///reduced.jpg' } as never);
    jest.mocked(processSyncQueue).mockRejectedValue(new Error('sync'));
    const view = await render(
      <IncidentFormScreen shiftId="00000000-0000-4000-8000-000000000001" shiftData={shiftData} />,
    );
    await fireEvent.press(view.getByLabelText('Elegir de galería'));
    await fireEvent.press(view.getByLabelText('Guardar incidente'));
    await waitFor(() => expect(processIncidentPhotos).toHaveBeenCalled());
  });
  it('marks exactly one incident type as selected', async () => {
    const { getByLabelText } = await render(
      <IncidentFormScreen shiftId="shift-1" shiftData={shiftData} />,
    );
    expect(getByLabelText('Intrusión').props.accessibilityState.selected).toBe(true);
    await fireEvent.press(getByLabelText('Otro'));
    expect(getByLabelText('Intrusión').props.accessibilityState.selected).toBe(false);
    expect(getByLabelText('Otro').props.accessibilityState.selected).toBe(true);
  });

  it('requires a description for Otro and enables saving when supplied', async () => {
    const { getByLabelText, getByText, queryByText } = await render(
      <IncidentFormScreen shiftId="shift-1" shiftData={shiftData} />,
    );
    await fireEvent.press(getByLabelText('Otro'));
    expect(getByText('Describí el incidente para continuar.')).toBeOnTheScreen();
    expect(getByLabelText('Guardar incidente').props.accessibilityState.disabled).toBe(true);

    await fireEvent.changeText(getByLabelText('Descripción'), 'Demora del relevo');
    expect(queryByText('Describí el incidente para continuar.')).toBeNull();
    expect(getByLabelText('Guardar incidente').props.accessibilityState.disabled).toBe(false);
  });

  describe('fotos, descripción y errores', () => {
    const baseRepo = () => {
      const addPendingEvent = jest.fn(async (_event: PendingFieldEvent) => undefined);
      const addIncidentPhoto = jest.fn(async () => undefined);
      jest
        .mocked(createDefaultFieldRepository)
        .mockResolvedValue({ addPendingEvent, addIncidentPhoto } as never);
      return { addPendingEvent, addIncidentPhoto };
    };

    beforeEach(() => {
      jest.clearAllMocks();
      jest.mocked(readClock).mockResolvedValue({
        deviceTime: '2026-10-21T09:00:00.000Z',
        trustedAt: null,
        elapsedMs: 0,
        bootId: 'boot-1',
        timeStatus: 'unverifiable',
        referenceOffsetMs: null,
      } as never);
      jest.mocked(getCurrentLocation).mockRejectedValue(new Error('sin ubicación'));
      jest.mocked(processSyncQueue).mockResolvedValue({
        processed: 0,
        batchesSent: 0,
        success: true,
        rejected: 0,
      });
      jest.mocked(reduceIncidentPhoto).mockResolvedValue({ uri: 'file:///reduced.jpg' } as never);
    });

    it('si el permiso de cámara no se concede, avisa y no abre la cámara', async () => {
      jest
        .mocked(ImagePicker.requestCameraPermissionsAsync)
        .mockResolvedValueOnce({ granted: false } as never);
      const view = await render(<IncidentFormScreen shiftId="shift-1" shiftData={shiftData} />);
      await fireEvent.press(view.getByLabelText('Tomar foto'));
      expect(
        await view.findByText('Se necesita permiso para acceder a las fotos.'),
      ).toBeOnTheScreen();
      expect(ImagePicker.launchCameraAsync).not.toHaveBeenCalled();
    });

    it('agrega la foto de la cámara y no agrega nada si el usuario cancela', async () => {
      jest
        .mocked(ImagePicker.requestCameraPermissionsAsync)
        .mockResolvedValue({ granted: true } as never);
      jest.mocked(ImagePicker.launchCameraAsync).mockResolvedValueOnce({
        canceled: true,
        assets: null,
      } as never);
      const view = await render(<IncidentFormScreen shiftId="shift-1" shiftData={shiftData} />);
      await fireEvent.press(view.getByLabelText('Tomar foto'));
      expect(view.getByText('Fotos (0/5)')).toBeOnTheScreen();

      jest.mocked(ImagePicker.launchCameraAsync).mockResolvedValueOnce({
        canceled: false,
        assets: [{ uri: 'file:///camara.jpg', width: 640, height: 480 }],
      } as never);
      await fireEvent.press(view.getByLabelText('Tomar foto'));
      expect(view.getByText('Fotos (1/5)')).toBeOnTheScreen();
    });

    it('guarda la descripción recortada junto con el incidente', async () => {
      const { addPendingEvent } = baseRepo();
      const view = await render(<IncidentFormScreen shiftId="shift-1" shiftData={shiftData} />);
      await fireEvent.press(view.getByLabelText('Otro'));
      await fireEvent.changeText(view.getByLabelText('Descripción'), '   Puerta forzada   ');
      await act(async () => {
        await fireEvent.press(view.getByLabelText('Guardar incidente'));
      });
      await waitFor(() => expect(addPendingEvent).toHaveBeenCalled());
      expect(addPendingEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({ description: 'Puerta forzada', type: 'other' }),
        }),
      );
    });

    it('si el incidente se guardó pero una foto no se puede preparar, lo dice sin perder el incidente', async () => {
      const { addPendingEvent, addIncidentPhoto } = baseRepo();
      jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValueOnce({
        canceled: false,
        assets: [{ uri: 'file:///rota.jpg', width: 100, height: 100 }],
      } as never);
      jest
        .mocked(ImagePicker.requestMediaLibraryPermissionsAsync)
        .mockResolvedValueOnce({ granted: true } as never);
      jest.mocked(reduceIncidentPhoto).mockRejectedValueOnce(new Error('foto ilegible'));
      const view = await render(<IncidentFormScreen shiftId="shift-1" shiftData={shiftData} />);
      await fireEvent.press(view.getByLabelText('Elegir de galería'));
      await act(async () => {
        await fireEvent.press(view.getByLabelText('Guardar incidente'));
      });
      expect(
        await view.findByText('Incidente guardado. No se pudieron preparar todas las fotos.'),
      ).toBeOnTheScreen();
      expect(addPendingEvent).toHaveBeenCalled();
      expect(addIncidentPhoto).not.toHaveBeenCalled();
    });

    it('muestra el motivo si el reloj falla antes de guardar nada', async () => {
      baseRepo();
      jest.mocked(readClock).mockRejectedValueOnce(new Error('reloj bloqueado'));
      const view = await render(<IncidentFormScreen shiftId="shift-1" shiftData={shiftData} />);
      await act(async () => {
        await fireEvent.press(view.getByLabelText('Guardar incidente'));
      });
      expect(await view.findByText('reloj bloqueado')).toBeOnTheScreen();
    });

    it('con un error que no es de texto muestra el aviso genérico', async () => {
      baseRepo();
      jest.mocked(readClock).mockRejectedValueOnce('sin detalle');
      const view = await render(<IncidentFormScreen shiftId="shift-1" shiftData={shiftData} />);
      await act(async () => {
        await fireEvent.press(view.getByLabelText('Guardar incidente'));
      });
      expect(await view.findByText('No pudimos guardar el incidente.')).toBeOnTheScreen();
    });

    it('sigue aunque la cola de fotos falle después de la sincronización', async () => {
      const { addPendingEvent } = baseRepo();
      jest.mocked(processIncidentPhotos).mockRejectedValueOnce(new Error('cola caída'));
      const view = await render(<IncidentFormScreen shiftId="shift-1" shiftData={shiftData} />);
      await act(async () => {
        await fireEvent.press(view.getByLabelText('Guardar incidente'));
      });
      await waitFor(() => expect(processIncidentPhotos).toHaveBeenCalled());
      expect(addPendingEvent).toHaveBeenCalled();
      expect(view.queryByText('No pudimos guardar el incidente.')).toBeNull();
      expect(view.getByLabelText('Guardar incidente')).toBeOnTheScreen();
    });

    it('genera el identificador del incidente aunque el entorno no tenga crypto', async () => {
      const { addPendingEvent } = baseRepo();
      const original = globalThis.crypto;
      Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });
      try {
        const view = await render(<IncidentFormScreen shiftId="shift-1" shiftData={shiftData} />);
        await act(async () => {
          await fireEvent.press(view.getByLabelText('Guardar incidente'));
        });
        await waitFor(() => expect(addPendingEvent).toHaveBeenCalled());
        const id = addPendingEvent.mock.calls[0]?.[0]?.id;
        expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      } finally {
        Object.defineProperty(globalThis, 'crypto', { value: original, configurable: true });
      }
    });
  });
});
