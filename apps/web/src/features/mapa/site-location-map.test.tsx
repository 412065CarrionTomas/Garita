import { fireEvent, screen, waitFor } from '@testing-library/react';
import type * as ReactModule from 'react';
import type { ComponentProps } from 'react';
import type { Map as MapInstance } from 'maplibre-gl';
import { renderWithQueryClient } from '@/test/render';
import { ClientSitesMap, SiteMapLocation } from './site-location-map';

const mockMapInstance = { easeTo: jest.fn(), getZoom: jest.fn(() => 9) };
const mockMapRef: { current: MapInstance | undefined } = { current: undefined };

// El mapa real no dibuja en jsdom: se reemplaza por una versión que deja ver props y eventos.
jest.mock('react-map-gl/maplibre', () => {
  const react = jest.requireActual<typeof ReactModule>('react');
  interface MarkerProps {
    latitude: number;
    longitude: number;
    draggable?: boolean;
    onDrag?: (event: { lngLat: { lat: number; lng: number } }) => void;
    onDragEnd?: (event: { lngLat: { lat: number; lng: number } }) => void;
    children?: React.ReactNode;
  }
  const Marker = react.forwardRef<{ getElement: () => HTMLDivElement | null }, MarkerProps>(
    function Marker({ latitude, longitude, draggable, onDrag, onDragEnd, children }, ref) {
      const element = react.useRef<HTMLDivElement>(null);
      react.useImperativeHandle(ref, () => ({ getElement: () => element.current }));
      return (
        <div
          ref={element}
          data-testid="marker"
          data-latitude={latitude}
          data-longitude={longitude}
          data-draggable={String(draggable === true)}
        >
          {onDrag && (
            <button
              type="button"
              aria-label={`Arrastrar ${String(latitude)}`}
              onClick={(event) => {
                event.stopPropagation();
                onDrag({ lngLat: { lat: 11, lng: 21 } });
              }}
            >
              arrastrar
            </button>
          )}
          {onDragEnd && (
            <button
              type="button"
              aria-label={`Soltar ${String(latitude)}`}
              onClick={(event) => {
                event.stopPropagation();
                onDragEnd({ lngLat: { lat: 10, lng: 20 } });
              }}
            >
              soltar
            </button>
          )}
          {children}
        </div>
      );
    },
  );
  return {
    __esModule: true,
    default: ({
      children,
      onClick,
      initialViewState,
    }: {
      children?: React.ReactNode;
      onClick?: (event: { lngLat: { lat: number; lng: number } }) => void;
      initialViewState?: object;
    }) => (
      <div
        data-testid="map"
        data-view={JSON.stringify(initialViewState)}
        onClick={() => {
          onClick?.({ lngLat: { lat: 12, lng: 22 } });
        }}
      >
        {children}
      </div>
    ),
    Marker,
    useMap: () => ({ current: mockMapRef.current }),
  };
});

// Estilo del mapa: el mismo que en live-map-view.test.tsx.
const styleResponse = {
  ok: true,
  status: 200,
  json: () => Promise.resolve({ version: 8, sources: {}, layers: [] }),
} as Response;

const baseProps: ComponentProps<typeof SiteMapLocation> = {
  latitude: -31.4,
  longitude: -64.2,
  onChange: jest.fn(),
};

beforeEach(() => {
  jest.mocked(fetch).mockResolvedValue(styleResponse);
  mockMapRef.current = mockMapInstance as unknown as MapInstance;
  mockMapInstance.easeTo.mockClear();
});

describe('SiteMapLocation', () => {
  it('muestra el sustituto cuando el estilo del mapa no se puede cargar', async () => {
    jest.mocked(fetch).mockRejectedValue(new TypeError('sin red'));
    renderWithQueryClient(
      <SiteMapLocation {...baseProps} unavailable={<p>Cargá las coordenadas a mano</p>} />,
    );
    expect(
      await screen.findByText('Cargá las coordenadas a mano', {}, { timeout: 5000 }),
    ).toBeVisible();
  });

  it('con un predio sin ubicar, centra en la zona por defecto y no pone marcador', async () => {
    renderWithQueryClient(<SiteMapLocation {...baseProps} latitude={0} longitude={0} />);
    expect(
      screen.getByText('Buscá la dirección o hacé clic en el mapa para ubicar el predio.'),
    ).toBeVisible();
    expect(await screen.findByTestId('map')).toHaveAttribute(
      'data-view',
      expect.stringContaining('"zoom":11'),
    );
    expect(screen.queryByRole('button', { name: /Soltar/ })).not.toBeInTheDocument();
  });

  it('con un predio ubicado, centra en él, deja arrastrar el marcador y avisa el nuevo punto', async () => {
    const onChange = jest.fn();
    renderWithQueryClient(<SiteMapLocation {...baseProps} onChange={onChange} />);
    expect(screen.getByText('Ajustá la ubicación arrastrando el marcador.')).toBeVisible();
    expect(await screen.findByTestId('map')).toHaveAttribute(
      'data-view',
      expect.stringContaining('"zoom":16'),
    );
    expect(mockMapInstance.easeTo).toHaveBeenCalledWith({ center: [-64.2, -31.4], zoom: 15 });

    fireEvent.click(screen.getByRole('button', { name: 'Soltar -31.4' }));
    expect(onChange).toHaveBeenCalledWith(10, 20);
  });

  it('al hacer clic en el mapa avisa esa posición', async () => {
    const onChange = jest.fn();
    renderWithQueryClient(<SiteMapLocation {...baseProps} onChange={onChange} />);
    fireEvent.click(await screen.findByTestId('map'));
    expect(onChange).toHaveBeenCalledWith(12, 22);
  });

  it('no mueve el mapa mientras el marcador espera un mapa listo', async () => {
    mockMapRef.current = undefined;
    renderWithQueryClient(<SiteMapLocation {...baseProps} />);
    expect(await screen.findByTestId('marker')).toBeInTheDocument();
    expect(mockMapInstance.easeTo).not.toHaveBeenCalled();
  });

  it('oculta el buscador cuando search es false', async () => {
    renderWithQueryClient(<SiteMapLocation {...baseProps} search={false} />);
    await screen.findByTestId('map');
    expect(screen.queryByLabelText('Buscar dirección')).not.toBeInTheDocument();
    expect(screen.queryByText(/Ajustá la ubicación/)).not.toBeInTheDocument();
  });

  it('muestra los demás predios como puntos de referencia, con y sin rótulo', async () => {
    renderWithQueryClient(
      <SiteMapLocation
        {...baseProps}
        others={[
          { id: 'o1', name: 'Depósito Sur', latitude: '-31.5', longitude: '-64.3', label: '2' },
          { id: 'o2', name: 'Planta Este', latitude: -31.6, longitude: -64.4 },
        ]}
      />,
    );
    expect(await screen.findByTitle('Depósito Sur')).toHaveTextContent('2');
    expect(screen.getByTitle('Planta Este')).toBeInTheDocument();
    expect(screen.getByTitle('Planta Este')).not.toHaveTextContent(/\d/);
  });
});

describe('ClientSitesMap', () => {
  it('avisa cuando el cliente no tiene predios activos', () => {
    renderWithQueryClient(<ClientSitesMap sites={[]} />);
    expect(screen.getByText('Este cliente no tiene predios activos.')).toBeInTheDocument();
  });

  it('un solo predio se centra en él con zoom 15 y su rótulo bajo el pin', async () => {
    renderWithQueryClient(
      <ClientSitesMap
        sites={[{ id: 's1', name: 'Depósito', latitude: '-31.4', longitude: -64.2, label: '3' }]}
      />,
    );
    expect(await screen.findByTestId('map')).toHaveAttribute(
      'data-view',
      expect.stringContaining('"zoom":15'),
    );
    expect(screen.getAllByTestId('marker')).toHaveLength(2);
    expect(screen.getByText('3')).toBeInTheDocument();
  });

  it('varios predios se encuadran juntos y el alto fijo se aplica al contenedor', async () => {
    const { container } = renderWithQueryClient(
      <ClientSitesMap
        height={420}
        sites={[
          { id: 's1', name: 'A', latitude: -31.4, longitude: -64.2 },
          { id: 's2', name: 'B', latitude: '-31.5', longitude: '-64.1', draggable: true },
        ]}
      />,
    );
    const view = await screen.findByTestId('map');
    expect(view).toHaveAttribute('data-view', expect.stringContaining('"bounds"'));
    expect(container.firstElementChild).toHaveStyle({ height: '420px' });
    expect(container.firstElementChild).not.toHaveClass('h-96');
  });

  it('sin alto indicado usa la franja por defecto', async () => {
    const { container } = renderWithQueryClient(
      <ClientSitesMap sites={[{ id: 's1', name: 'A', latitude: -31.4, longitude: -64.2 }]} />,
    );
    await screen.findByTestId('map');
    expect(container.firstElementChild).toHaveClass('h-96');
  });

  it('avisa el arrastre en curso y al soltar el pin, con el id del predio', async () => {
    const onMove = jest.fn();
    const onDrop = jest.fn();
    renderWithQueryClient(
      <ClientSitesMap
        onMove={onMove}
        onDrop={onDrop}
        sites={[{ id: 's1', name: 'A', latitude: -31.4, longitude: -64.2, draggable: true }]}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Arrastrar -31.4' }));
    expect(onMove).toHaveBeenLastCalledWith('s1', 11, 21);
    fireEvent.click(screen.getByRole('button', { name: 'Soltar -31.4' }));
    expect(onMove).toHaveBeenLastCalledWith('s1', 10, 20);
    expect(onDrop).toHaveBeenCalledWith(10, 20);
  });

  it('un pin sin onMove ni onDrop no falla al arrastrarse ni soltarse', async () => {
    renderWithQueryClient(
      <ClientSitesMap sites={[{ id: 's1', name: 'A', latitude: -31.4, longitude: -64.2 }]} />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Arrastrar -31.4' }));
    fireEvent.click(screen.getByRole('button', { name: 'Soltar -31.4' }));
    expect(screen.getByTestId('map')).toBeInTheDocument();
  });

  it('mantener apretado un pin 300 ms avisa onHold con su id', async () => {
    const onHold = jest.fn();
    renderWithQueryClient(
      <ClientSitesMap
        onHold={onHold}
        sites={[{ id: 's1', name: 'A', latitude: -31.4, longitude: -64.2 }]}
      />,
    );
    const pin = (await screen.findAllByTestId('marker'))[0];
    fireEvent.pointerDown(pin, { button: 0, clientX: 10, clientY: 10 });
    await waitFor(
      () => {
        expect(onHold).toHaveBeenCalledWith('s1');
      },
      { timeout: 1000 },
    );
  });

  it('no cuenta como pulsación larga el clic derecho, ni un dedo que se corre o se levanta', async () => {
    const onHold = jest.fn();
    renderWithQueryClient(
      <ClientSitesMap
        onHold={onHold}
        sites={[{ id: 's1', name: 'A', latitude: -31.4, longitude: -64.2 }]}
      />,
    );
    const pin = (await screen.findAllByTestId('marker'))[0];

    fireEvent.pointerDown(pin, { button: 2, clientX: 0, clientY: 0 });
    fireEvent.pointerDown(pin, { button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(pin, { clientX: 30, clientY: 0 });
    fireEvent.pointerDown(pin, { button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerUp(pin);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(onHold).not.toHaveBeenCalled();
  });

  it('un movimiento chico del dedo no cancela la pulsación larga', async () => {
    const onHold = jest.fn();
    renderWithQueryClient(
      <ClientSitesMap
        onHold={onHold}
        sites={[{ id: 's1', name: 'A', latitude: -31.4, longitude: -64.2 }]}
      />,
    );
    const pin = (await screen.findAllByTestId('marker'))[0];
    fireEvent.pointerDown(pin, { button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(pin, { clientX: 2, clientY: 2 });
    await waitFor(
      () => {
        expect(onHold).toHaveBeenCalledWith('s1');
      },
      { timeout: 1000 },
    );
  });

  it('quita los escuchadores del pin al desmontarlo', async () => {
    const onHold = jest.fn();
    const { unmount } = renderWithQueryClient(
      <ClientSitesMap
        onHold={onHold}
        sites={[{ id: 's1', name: 'A', latitude: -31.4, longitude: -64.2 }]}
      />,
    );
    const pin = (await screen.findAllByTestId('marker'))[0];
    unmount();
    fireEvent.pointerDown(pin, { button: 0, clientX: 0, clientY: 0 });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(onHold).not.toHaveBeenCalled();
  });
});
