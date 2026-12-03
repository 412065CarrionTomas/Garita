import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import type { panicAlertSummarySchema } from '@garita/shared';
import type { z } from 'zod';
import type { PanicBanner as PanicBannerType } from './panic-banner';
import { PanicBanner } from './panic-banner';

type PanicAlertSummary = z.infer<typeof panicAlertSummarySchema>;

const alert: PanicAlertSummary = {
  id: '019cbfe6-bdb0-7000-8000-123456789012',
  status: 'active',
  channel: 'sms',
  triggeredAt: '2026-10-13T06:10:00.000Z',
  receivedAt: '2026-10-13T06:10:05.000Z',
  site: { id: 'site', name: 'Depósito Ruta 9' },
  guard: { name: 'Pedro Díaz', phone: null },
  confirmedAt: null,
  confirmedBy: null,
  escalatedAt: null,
  resolvedAt: null,
  outcome: null,
  authenticated: true,
  phoneMismatch: false,
};

type Banner = typeof PanicBannerType;
function renderBanner(props: Parameters<Banner>[0]) {
  return render(
    <MemoryRouter>
      <PanicBanner {...props} />
    </MemoryRouter>,
  );
}

/** Un AudioContext falso: `state` y `resume` se controlan desde cada prueba. */
function fakeAudio(overrides: { state?: string; resume?: () => Promise<void> } = {}) {
  const start = jest.fn();
  const audio = {
    state: overrides.state ?? 'running',
    currentTime: 0,
    destination: {},
    resume: jest.fn(overrides.resume ?? (() => Promise.resolve())),
    close: jest.fn(() => Promise.resolve()),
    createOscillator: () => ({
      connect: jest.fn(),
      frequency: { value: 0 },
      start,
      stop: jest.fn(),
    }),
    createGain: () => ({
      connect: jest.fn(),
      gain: { setValueAtTime: jest.fn(), exponentialRampToValueAtTime: jest.fn() },
    }),
  };
  return { audio, start };
}

/** Reemplaza window.AudioContext y devuelve la función que lo deja como estaba (también si no existía). */
function installAudio(value: unknown) {
  const previous = Object.getOwnPropertyDescriptor(window, 'AudioContext');
  Object.defineProperty(window, 'AudioContext', { configurable: true, writable: true, value });
  return () => {
    if (previous) Object.defineProperty(window, 'AudioContext', previous);
    else Reflect.deleteProperty(window, 'AudioContext');
  };
}

/** Deja correr las promesas pendientes (el then/catch del audio) antes de mirar el resultado. */
async function settle() {
  await act(async () => {
    await new Promise<void>((done) => {
      setTimeout(done, 0);
    });
  });
}

describe('PanicBanner sin audio disponible', () => {
  it('sin AudioContext en el navegador sigue mostrando el aviso visual', () => {
    const restore = installAudio(
      jest.fn(() => {
        throw new Error('sin audio');
      }),
    );
    try {
      renderBanner({ alerts: [alert], count: 1 });
      fireEvent.pointerDown(document);
      expect(screen.getByRole('alert')).toHaveTextContent('Alerta de pánico · 1 activa');
    } finally {
      restore();
    }
  });

  it('un gesto que no habilita el audio no hace sonar nada y se espera el próximo', async () => {
    const { audio, start } = fakeAudio({
      state: 'suspended',
      resume: () => Promise.reject(new Error('Tab no cuenta')),
    });
    const restore = installAudio(jest.fn(() => audio));
    try {
      renderBanner({ alerts: [alert], count: 1 });
      fireEvent.keyDown(document, { key: 'Tab' });
      await waitFor(() => {
        expect(audio.resume).toHaveBeenCalledTimes(1);
      });
      await settle();
      expect(start).not.toHaveBeenCalled();
      // El próximo gesto sí habilita: ahora el audio corre y suena.
      audio.resume.mockResolvedValueOnce(undefined);
      audio.state = 'running';
      fireEvent.pointerDown(document);
      await waitFor(() => {
        expect(start).toHaveBeenCalledTimes(1);
      });
    } finally {
      restore();
    }
  });

  it('dos gestos seguidos antes de que el audio responda hacen sonar una sola vez', async () => {
    const { audio, start } = fakeAudio();
    const restore = installAudio(jest.fn(() => audio));
    try {
      renderBanner({ alerts: [alert], count: 1 });
      fireEvent.pointerDown(document);
      fireEvent.pointerDown(document);
      await waitFor(() => {
        expect(audio.resume).toHaveBeenCalledTimes(2);
      });
      await settle();
      expect(start).toHaveBeenCalledTimes(1);
    } finally {
      restore();
    }
  });

  it('si el audio no quedó corriendo, no suena aunque haya alerta', async () => {
    const { audio, start } = fakeAudio({ state: 'suspended' });
    const restore = installAudio(jest.fn(() => audio));
    try {
      renderBanner({ alerts: [alert], count: 1 });
      fireEvent.pointerDown(document);
      await waitFor(() => {
        expect(audio.resume).toHaveBeenCalled();
      });
      await settle();
      expect(start).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });

  it('sin gestos previos, desmontar no intenta cerrar un audio que nunca se abrió', () => {
    const constructor = jest.fn();
    const restore = installAudio(constructor);
    try {
      const view = renderBanner({ alerts: [], count: 0 });
      view.unmount();
      expect(constructor).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });
});

describe('PanicBanner, textos', () => {
  it('con dos alertas sin datos de sitio, usa un texto genérico y apunta al listado', () => {
    renderBanner({ alerts: [], count: 2 });
    expect(screen.getByRole('alert')).toHaveTextContent('Alerta de pánico · 2 activas');
    expect(screen.getByText(/Hay una emergencia pendiente de confirmar/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Atender alerta' })).toHaveAttribute(
      'href',
      '/alertas-panico',
    );
  });

  it('sin alertas activas no muestra nada', () => {
    const { container } = renderBanner({ alerts: [], count: 0 });
    expect(container).toBeEmptyDOMElement();
  });
});
