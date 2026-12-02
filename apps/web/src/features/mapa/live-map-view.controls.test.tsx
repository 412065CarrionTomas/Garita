import { fireEvent, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { renderWithQueryClient } from '@/test/render';
import { LiveMapView, RouteLayers, type LiveMapRoute, type LiveMapSite } from './live-map-view';

interface MapInstance {
  hasImage: jest.Mock<boolean, [string]>;
  addImage: jest.Mock;
  on: jest.Mock;
  off: jest.Mock;
}
interface MapRef {
  getMap: () => MapInstance;
  zoomIn: jest.Mock;
  zoomOut: jest.Mock;
  flyTo: jest.Mock;
  fitBounds: jest.Mock;
}

// Un mapa de MapLibre con lo que usa la vista: controles de zoom, encuadre e imágenes del estilo.
const mockMapRef: { current: MapRef | undefined } = { current: undefined };

jest.mock('react-map-gl/maplibre', () => ({
  __esModule: true,
  default: ({ children }: { children?: ReactNode }) => <div data-testid="map">{children}</div>,
  Marker: ({
    latitude,
    longitude,
    children,
  }: {
    latitude: number;
    longitude: number;
    children?: ReactNode;
  }) => (
    <div data-testid="marker" data-lat={latitude} data-lng={longitude}>
      {children}
    </div>
  ),
  Source: ({ children }: { children?: ReactNode }) => <>{children}</>,
  Layer: () => null,
  useMap: () => ({ current: mockMapRef.current }),
}));

const styleResponse = {
  ok: true,
  status: 200,
  json: () => Promise.resolve({ version: 8, sources: {}, layers: [] }),
} as Response;

const site = (id: string, lat: number, lng: number): LiveMapSite => ({
  id,
  name: `Predio ${id}`,
  lat,
  lng,
  label: '1/2',
  description: '1 de 2 ventanas completas',
  state: 'normal',
});

function makeMap() {
  const instance: MapInstance = {
    hasImage: jest.fn(() => false),
    addImage: jest.fn(),
    on: jest.fn(),
    off: jest.fn(),
  };
  return {
    instance,
    ref: {
      getMap: () => instance,
      zoomIn: jest.fn(),
      zoomOut: jest.fn(),
      flyTo: jest.fn(),
      fitBounds: jest.fn(),
    } satisfies MapRef,
  };
}

beforeEach(() => {
  jest.mocked(fetch).mockResolvedValue(styleResponse);
  mockMapRef.current = undefined;
});

describe('controles del mapa', () => {
  it('acercar y alejar usan el zoom del mapa', async () => {
    const { ref } = makeMap();
    mockMapRef.current = ref;
    renderWithQueryClient(<LiveMapView sites={[site('s1', -31.4, -64.2)]} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Acercar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Alejar' }));
    expect(ref.zoomIn).toHaveBeenCalledTimes(1);
    expect(ref.zoomOut).toHaveBeenCalledTimes(1);
  });

  it('ver todo vuela al único lugar que se muestra con zoom 17', async () => {
    const { ref } = makeMap();
    mockMapRef.current = ref;
    renderWithQueryClient(<LiveMapView sites={[site('s1', -31.4, -64.2)]} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ver todo' }));
    expect(ref.flyTo).toHaveBeenCalledWith({ center: [-64.2, -31.4], zoom: 17 });
  });

  it('ver todo encuadra varios predios con sus coordenadas en orden lng, lat', async () => {
    const { ref } = makeMap();
    mockMapRef.current = ref;
    renderWithQueryClient(
      <LiveMapView sites={[site('s1', -31.4, -64.2), site('s2', -31.5, -64.1)]} />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Ver todo' }));
    expect(ref.fitBounds).toHaveBeenCalledWith(
      [
        [-64.2, -31.5],
        [-64.1, -31.4],
      ],
      { padding: 72 },
    );
    expect(ref.flyTo).not.toHaveBeenCalled();
  });

  it('sin mapa cargado los controles no hacen nada', async () => {
    renderWithQueryClient(<LiveMapView sites={[site('s1', -31.4, -64.2)]} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Acercar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ver todo' }));
    expect(screen.getByRole('button', { name: 'Alejar' })).toBeInTheDocument();
  });
});

describe('ícono de arco de la ruta en el estilo', () => {
  it('registra la flecha una vez y la vuelve a registrar si el estilo la pierde', () => {
    const { ref, instance } = makeMap();
    mockMapRef.current = ref;
    const { unmount } = renderWithQueryClient(<RouteLayers points={[]} routes={[]} dark={false} />);
    expect(instance.addImage).toHaveBeenCalledWith('route-arrow', expect.anything(), { sdf: true });
    const missing = (instance.on.mock.calls as unknown as [string, unknown][]).find(
      ([event]) => event === 'styleimagemissing',
    )?.[1] as (event: { id: string }) => void;
    instance.hasImage.mockReturnValue(true);
    missing({ id: 'otra' });
    expect(instance.addImage).toHaveBeenCalledTimes(1);
    instance.hasImage.mockReturnValue(false);
    missing({ id: 'route-arrow' });
    expect(instance.addImage).toHaveBeenCalledTimes(2);
    unmount();
    expect(instance.off).toHaveBeenCalledWith('styleimagemissing', missing);
  });
});

describe('marcadores y recorrido', () => {
  const points = [
    { id: 'p1', name: 'Portón', lat: -31.4, lng: -64.2, status: 'missed' as const },
    { id: 'p2', name: 'Depósito', lat: -31.41, lng: -64.21, status: 'done' as const },
  ];
  const routes: LiveMapRoute[] = [
    {
      checkpointIds: ['p1', 'p2'],
      route: {
        v: 1,
        closed: false,
        legs: [
          {
            from: [-64.2, -31.4],
            to: [-64.21, -31.41],
            waypoints: [[-64.205, -31.405]],
            sections: [
              {
                mode: 'streets',
                via: [],
                geometry: [
                  [-64.2, -31.4],
                  [-64.205, -31.405],
                ],
                fallback: false,
              },
              {
                mode: 'manual',
                via: [],
                geometry: [
                  [-64.205, -31.405],
                  [-64.21, -31.41],
                ],
                fallback: false,
              },
            ],
          },
        ],
      },
    },
  ];

  it('marca el punto sin registro y el registrado con su número y su estado', async () => {
    mockMapRef.current = makeMap().ref;
    renderWithQueryClient(<LiveMapView sites={[]} points={points} selectedPointId="p1" />);
    expect(
      await screen.findByRole('button', { name: 'Punto 1, Portón: Sin registro' }),
    ).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Punto 2, Depósito: Registrado' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });

  it('dibuja el cambio de modo sobre el recorrido, pero no en el editor', async () => {
    mockMapRef.current = makeMap().ref;
    const { container, unmount } = renderWithQueryClient(
      <LiveMapView sites={[]} points={points} routes={routes} />,
    );
    await screen.findByRole('button', { name: 'Punto 1, Portón: Sin registro' });
    expect(container.querySelectorAll('[data-testid="marker"]')).toHaveLength(3);
    unmount();

    const editor = renderWithQueryClient(
      <RouteLayers points={points} routes={routes} dark editor />,
    );
    expect(editor.container.querySelectorAll('[data-testid="marker"]')).toHaveLength(0);
  });

  it('avisa qué predio se apunta al pasar el mouse y deja de avisarlo al salir', async () => {
    const onHover = jest.fn();
    const onSelect = jest.fn();
    mockMapRef.current = makeMap().ref;
    renderWithQueryClient(
      <LiveMapView
        sites={[site('s1', -31.4, -64.2), site('s2', -31.5, -64.1)]}
        selectedSiteId="s1"
        onHoverSite={onHover}
        onSelectSite={onSelect}
      />,
    );
    const other = await screen.findByRole('button', {
      name: 'Predio s2: 1 de 2 ventanas completas',
    });
    fireEvent.mouseEnter(other.parentElement ?? other);
    expect(onHover).toHaveBeenLastCalledWith('s2');
    fireEvent.mouseLeave(other.parentElement ?? other);
    expect(onHover).toHaveBeenLastCalledWith(null);
    fireEvent.click(screen.getByRole('button', { name: 'Predio s2: 1 de 2 ventanas completas' }));
    expect(onSelect).toHaveBeenCalledWith('s2');
  });
});
