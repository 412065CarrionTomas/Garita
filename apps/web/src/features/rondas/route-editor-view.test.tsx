import type { ReactNode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { RoundRoute, RouteInput } from '@garita/shared';
import type { MapLayerMouseEvent } from 'maplibre-gl';
import type { MarkerProps } from 'react-map-gl/maplibre';
import { Layer, Marker } from 'react-map-gl/maplibre';
import { BaseMap } from '../mapa/base-map';
import {
  RouteEditorView,
  type RouteEditorPoint,
  type RouteEditorProps,
  type RouteSelection,
} from './route-editor-view';
import { partKey } from './route-draft';

// El mapa de MapLibre no se dibuja en jsdom: se simula el mapa y se capturan los props de cada capa.
interface FakeMap {
  resize: jest.Mock;
  fitBounds: jest.Mock;
  easeTo: jest.Mock;
  getContainer: jest.Mock;
  on: jest.Mock<unknown, [string, ...unknown[]]>;
  off: jest.Mock;
  getMap: jest.Mock;
}

function createFakeMap(): FakeMap {
  const map: FakeMap = {
    resize: jest.fn(),
    fitBounds: jest.fn(),
    easeTo: jest.fn(),
    getContainer: jest.fn(() => document.createElement('div')),
    on: jest.fn<unknown, [string, ...unknown[]]>(),
    off: jest.fn(),
    getMap: jest.fn(),
  };
  map.getMap.mockImplementation(() => map);
  return map;
}

let mockMap: FakeMap;
// Compartido con el mock de useMap: un test puede quitar el mapa y se restaura en el siguiente.
const mockMapRef: { current: FakeMap | undefined } = { current: undefined };

jest.mock('../mapa/base-map', () => ({
  BaseMap: jest.fn(({ children }: { children?: ReactNode }) => (
    <div data-testid="base-map">{children}</div>
  )),
}));
jest.mock('../mapa/live-map-view', () => ({ RouteLayers: jest.fn(() => null) }));
jest.mock('../mapa/map-style', () => ({
  ...jest.requireActual<object>('../mapa/map-style'),
  useDark: jest.fn(() => false),
}));
jest.mock('react-map-gl/maplibre', () => ({
  useMap: jest.fn(() => mockMapRef),
  Marker: jest.fn(({ children }: { children?: ReactNode }) => <div>{children}</div>),
  Layer: jest.fn(() => null),
}));

type MapFeature = NonNullable<MapLayerMouseEvent['features']>[number];
type MarkerClick = Parameters<NonNullable<MarkerProps['onClick']>>[0];
type MarkerDrag = Parameters<NonNullable<MarkerProps['onDragEnd']>>[0];

/** Clic o puntero sobre el mapa, con las líneas bajo el puntero: lo que el editor lee del evento. */
function mapEvent(
  lng: number,
  lat: number,
  features: Partial<MapFeature>[] = [],
): MapLayerMouseEvent {
  // MapLibre no emite eventos en jsdom: se arma solo la parte que el editor usa.
  return { lngLat: { lng, lat }, features } as MapLayerMouseEvent;
}

/** Clic sobre un marcador: el editor frena su propagación y usa el evento original. */
function markerClick(originalEvent: MouseEvent): MarkerClick {
  return { originalEvent } as MarkerClick;
}

/** Fin de arrastre de un marcador: el editor toma la posición donde se soltó. */
function markerDrag(lng: number, lat: number): MarkerDrag {
  return { lngLat: { lng, lat } } as MarkerDrag;
}

const points: RouteEditorPoint[] = [
  { id: 'a', name: 'Portón', lat: -31.4, lng: -64.2 },
  { id: 'b', name: 'Depósito', lat: -31.41, lng: -64.21 },
  { id: 'c', name: 'Garita', lat: -31.402, lng: -64.202 },
];
const route: RouteInput = {
  closed: false,
  legs: [
    {
      waypoints: [[-64.205, -31.405]],
      sections: [
        { mode: 'streets', via: [] },
        { mode: 'manual', via: [[-64.207, -31.407]] },
      ],
    },
  ],
};
const display: RoundRoute = {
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
          via: [[-64.207, -31.407]],
          geometry: [
            [-64.205, -31.405],
            [-64.21, -31.41],
          ],
          fallback: false,
        },
      ],
    },
  ],
};

function renderView(overrides: Partial<RouteEditorProps> = {}) {
  return render(
    <RouteEditorView
      points={points}
      selected={['a', 'b']}
      route={route}
      display={display}
      {...overrides}
    />,
  );
}

/** Último render del mapa: sus props son lo que el editor le pide (cursor, clics, interacción). */
function mapProps() {
  const props = jest.mocked(BaseMap).mock.lastCall?.[0];
  if (!props) throw new Error('El mapa no se renderizó');
  return props;
}

/** Último render del marcador en esa posición: sus props son los handlers del editor. */
function markerAt(latitude: number, longitude: number): MarkerProps {
  const found = jest
    .mocked(Marker)
    .mock.calls.filter(([props]) => props.latitude === latitude && props.longitude === longitude)
    .at(-1);
  if (!found) throw new Error(`Sin marcador en ${String(latitude)}, ${String(longitude)}`);
  return found[0];
}

const lineFeature = (leg: number, section: number): Partial<MapFeature>[] => [
  { properties: { leg, section } },
];

class ResizeObserverStub {
  static instances: ResizeObserverStub[] = [];
  readonly observe = jest.fn();
  readonly disconnect = jest.fn();
  readonly callback: () => void;
  constructor(callback: () => void) {
    this.callback = callback;
    ResizeObserverStub.instances.push(this);
  }
}

// Globales que un test reemplaza: al terminar vuelven a su valor (o desaparecen si no existían).
const restores: (() => void)[] = [];
function stubGlobal(target: object, key: string, value: unknown) {
  const original = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, writable: true, value });
  restores.push(() => {
    if (original) Object.defineProperty(target, key, original);
    else Reflect.deleteProperty(target, key);
  });
}

beforeEach(() => {
  mockMap = createFakeMap();
  mockMapRef.current = mockMap;
});

afterEach(() => {
  jest.clearAllMocks();
  for (const restore of restores.splice(0).reverse()) restore();
  ResizeObserverStub.instances = [];
});

describe('RouteEditorView', () => {
  describe('encuadre', () => {
    it('en vista previa encuadra la ronda y la vuelve a encuadrar al cambiar de alto, hasta que alguien mueve el mapa', () => {
      stubGlobal(globalThis, 'ResizeObserver', ResizeObserverStub);
      renderView();
      expect(mockMap.fitBounds).toHaveBeenCalledTimes(1);
      expect(mockMap.resize).toHaveBeenCalled();
      const [observer] = ResizeObserverStub.instances;
      expect(observer?.observe).toHaveBeenCalledWith(mockMap.getContainer.mock.results[0]?.value);

      act(() => {
        observer?.callback();
      });
      expect(mockMap.fitBounds).toHaveBeenCalledTimes(2);

      // Un arrastre de la persona corta el seguimiento; el propio encuadre (sin evento) no.
      const dragstart = mockMap.on.mock.calls.find(
        ([name]) => name === 'dragstart',
      )?.[1] as (event: { originalEvent?: unknown }) => void;
      act(() => {
        dragstart({});
      });
      expect(observer?.disconnect).not.toHaveBeenCalled();
      act(() => {
        dragstart({ originalEvent: new Event('mousedown') });
      });
      expect(observer?.disconnect).toHaveBeenCalledTimes(1);
    });

    it('sin ResizeObserver encuadra igual y deja de escuchar el mapa al desmontar', () => {
      const { unmount } = renderView();
      expect(mockMap.fitBounds).toHaveBeenCalledTimes(1);
      expect(mockMap.on).toHaveBeenCalledWith('dragstart', expect.any(Function));
      unmount();
      expect(mockMap.off).toHaveBeenCalledWith('dragstart', expect.any(Function));
      expect(mockMap.off).toHaveBeenCalledWith('zoomstart', expect.any(Function));
      expect(mockMap.off).toHaveBeenCalledWith('rotatestart', expect.any(Function));
    });

    it('con el mapa editable encuadra una vez y no escucha los movimientos', () => {
      renderView({ onRouteChange: jest.fn() });
      expect(mockMap.fitBounds).toHaveBeenCalledTimes(1);
      expect(mockMap.on).not.toHaveBeenCalledWith('dragstart', expect.any(Function));
    });

    it('si no hay puntos en la ronda encuadra todos los del predio', () => {
      renderView({ selected: [] });
      expect(mockMap.fitBounds).toHaveBeenCalledTimes(1);
    });

    it('sin puntos para encuadrar no mueve el mapa', () => {
      renderView({ points: [], selected: [] });
      expect(mockMap.fitBounds).not.toHaveBeenCalled();
    });

    it('vuelve a encuadrar cuando cambia la ronda, pero no cuando solo se mueve un punto', () => {
      const { rerender } = renderView({ scope: 'ronda-1' });
      expect(mockMap.fitBounds).toHaveBeenCalledTimes(1);
      rerender(
        <RouteEditorView
          points={points.map((p) => ({ ...p, lat: p.lat + 0.001 }))}
          selected={['a', 'b']}
          route={route}
          display={display}
          scope="ronda-1"
        />,
      );
      expect(mockMap.fitBounds).toHaveBeenCalledTimes(1);
      rerender(
        <RouteEditorView
          points={points}
          selected={['a', 'b']}
          route={route}
          display={display}
          scope="ronda-2"
        />,
      );
      expect(mockMap.fitBounds).toHaveBeenCalledTimes(2);
    });

    it('sin mapa todavía no encuadra ni sigue el punto elegido', () => {
      mockMapRef.current = undefined;
      renderView({ selection: { kind: 'point', id: 'b' }, onRouteChange: jest.fn() });
      expect(mockMap.fitBounds).not.toHaveBeenCalled();
      expect(mockMap.easeTo).not.toHaveBeenCalled();
    });
  });

  describe('punto elegido desde la lista', () => {
    it('centra el mapa en el punto con una animación corta', () => {
      renderView({ selection: { kind: 'point', id: 'b' }, onRouteChange: jest.fn() });
      expect(mockMap.easeTo).toHaveBeenCalledWith({
        center: [-64.21, -31.41],
        duration: 300,
      });
    });

    it('con movimiento reducido el mapa salta sin animar', () => {
      stubGlobal(
        window,
        'matchMedia',
        jest.fn(() => ({ matches: true })),
      );
      renderView({ selection: { kind: 'point', id: 'b' }, onRouteChange: jest.fn() });
      expect(mockMap.easeTo).toHaveBeenCalledWith({ center: [-64.21, -31.41], duration: 0 });
    });

    it('si la preferencia no coincide, anima igual', () => {
      stubGlobal(
        window,
        'matchMedia',
        jest.fn(() => ({ matches: false })),
      );
      renderView({ selection: { kind: 'point', id: 'b' }, onRouteChange: jest.fn() });
      expect(mockMap.easeTo).toHaveBeenCalledWith({ center: [-64.21, -31.41], duration: 300 });
    });

    it('ignora un punto que no está en el predio', () => {
      renderView({ selection: { kind: 'point', id: 'zz' }, onRouteChange: jest.fn() });
      expect(mockMap.easeTo).not.toHaveBeenCalled();
    });

    it('ignora en la ronda los ids que ya no están en el predio', () => {
      renderView({ selected: ['a', 'zz'], onPointClick: jest.fn() });
      expect(screen.getByTitle('1. Portón')).toBeInTheDocument();
      expect(screen.queryByTitle(/zz/)).not.toBeInTheDocument();
      expect(screen.getByTitle('Depósito')).toHaveClass('size-3.5');
    });

    it('marca el punto elegido y muestra su orden en la ronda', () => {
      renderView({ selection: { kind: 'point', id: 'a' }, onPointClick: jest.fn() });
      const marker = screen.getByTitle('1. Portón');
      expect(marker).toHaveClass('bg-primary');
      expect(marker).toHaveTextContent('1');
    });

    it('un punto fuera de la ronda se muestra chico y sin número', () => {
      renderView();
      const outside = screen.getByTitle('Garita');
      expect(outside).toHaveTextContent('');
      expect(outside).not.toHaveClass('bg-primary');
      expect(outside).toHaveClass('size-3.5');
    });

    it('sin lista de clic, el punto no se marca como clicable', () => {
      renderView();
      expect(screen.getByTitle('1. Portón')).not.toHaveClass('cursor-pointer');
    });

    it('tocar un punto avisa a la lista y no propaga el clic', () => {
      const onPointClick = jest.fn();
      renderView({ onPointClick });
      const event = new MouseEvent('click');
      const stop = jest.spyOn(event, 'stopPropagation');
      act(() => {
        markerAt(-31.4, -64.2).onClick?.(markerClick(event));
      });
      expect(stop).toHaveBeenCalled();
      expect(onPointClick).toHaveBeenCalledWith('a');
    });
  });

  describe('clic sobre el mapa', () => {
    it('en modo edición, clic sobre una línea elige su parte', () => {
      const onSelect = jest.fn();
      renderView({ onRouteChange: jest.fn(), onSelect });
      act(() => {
        mapProps().onClick?.(mapEvent(-64.3, -31.5, lineFeature(0, 0)));
      });
      expect(onSelect).toHaveBeenCalledWith({ kind: 'part', l: 0, s: 0 });
    });

    it('clic sobre la parte ya elegida suma un punto de guía donde se tocó', () => {
      const onAddVia = jest.fn();
      renderView({
        onRouteChange: jest.fn(),
        onSelect: jest.fn(),
        onAddVia,
        selection: { kind: 'part', l: 0, s: 1 },
      });
      act(() => {
        mapProps().onClick?.(mapEvent(-64.3, -31.5, lineFeature(0, 1)));
      });
      expect(onAddVia).toHaveBeenCalledWith(0, 1, [-64.3, -31.5]);
    });

    it('sin edición, clic sobre la parte elegida solo la vuelve a elegir', () => {
      const onSelect = jest.fn();
      const onAddVia = jest.fn();
      renderView({ onSelect, onAddVia, selection: { kind: 'part', l: 0, s: 1 } });
      act(() => {
        mapProps().onClick?.(mapEvent(-64.3, -31.5, lineFeature(0, 1)));
      });
      expect(onAddVia).not.toHaveBeenCalled();
      expect(onSelect).toHaveBeenCalledWith({ kind: 'part', l: 0, s: 1 });
    });

    it('clic sobre el mapa vacío quita la selección', () => {
      const onSelect = jest.fn();
      renderView({ onRouteChange: jest.fn(), onSelect });
      act(() => {
        mapProps().onClick?.(mapEvent(-64.3, -31.5));
      });
      expect(onSelect).toHaveBeenCalledWith(null);
    });

    it('una capa sin leg ni section cuenta como mapa vacío', () => {
      const onSelect = jest.fn();
      renderView({ onRouteChange: jest.fn(), onSelect });
      act(() => {
        mapProps().onClick?.(mapEvent(-64.3, -31.5, [{ properties: { leg: 0 } }]));
        mapProps().onClick?.(mapEvent(-64.3, -31.5, [{}]));
      });
      expect(onSelect).toHaveBeenNthCalledWith(1, null);
      expect(onSelect).toHaveBeenNthCalledWith(2, null);
    });

    it('con la herramienta de sumar puntos las líneas no responden al clic', () => {
      const onSelect = jest.fn();
      renderView({ onRouteChange: jest.fn(), onSelect, tool: 'chain' });
      act(() => {
        mapProps().onClick?.(mapEvent(-64.3, -31.5, lineFeature(0, 0)));
      });
      expect(onSelect).not.toHaveBeenCalled();
      expect(mapProps().interactiveLayerIds).toEqual([]);
      expect(mapProps().cursor).toBe('crosshair');
    });

    it('en la vista previa el mapa no escucha el mouse', () => {
      renderView();
      expect(mapProps().interactiveLayerIds).toEqual([]);
      expect(mapProps().cursor).toBeUndefined();
    });

    it('el cursor cambia a mano cuando el puntero está sobre una línea editable', () => {
      renderView({ onRouteChange: jest.fn(), onSelect: jest.fn() });
      expect(mapProps().cursor).toBeUndefined();
      act(() => {
        mapProps().onMouseEnter?.(mapEvent(-64.3, -31.5));
      });
      expect(mapProps().cursor).toBe('pointer');
      act(() => {
        mapProps().onMouseLeave?.(mapEvent(-64.3, -31.5));
      });
      expect(mapProps().cursor).toBeUndefined();
    });

    it('sin edición las líneas se pueden elegir pero no cambiar', () => {
      renderView({ onSelect: jest.fn() });
      expect(mapProps().interactiveLayerIds).toEqual(['route-hit']);
    });
  });

  describe('punto fantasma sobre la parte elegida', () => {
    it('sigue al mouse sobre la línea de la parte y se oculta al salir', () => {
      renderView({ onRouteChange: jest.fn(), selection: { kind: 'part', l: 0, s: 0 } });
      // Firma de `on` con capa: (evento, capa, handler).
      const move = mockMap.on.mock.calls.find(([name]) => name === 'mousemove')?.[2];
      const leave = mockMap.on.mock.calls.find(([name]) => name === 'mouseleave')?.[2];
      const ghost = () => document.querySelector('.pointer-events-none.opacity-70');
      expect(ghost()).toBeNull();

      act(() => {
        (move as (event: MapLayerMouseEvent) => void)(mapEvent(-64.3, -31.5, lineFeature(0, 0)));
      });
      expect(ghost()).not.toBeNull();
      expect(jest.mocked(Marker).mock.calls.some(([p]) => p.latitude === -31.5)).toBe(true);

      // Sobre otra parte, el punto fantasma se borra.
      act(() => {
        (move as (event: MapLayerMouseEvent) => void)(mapEvent(-64.3, -31.5, lineFeature(0, 1)));
      });
      expect(ghost()).toBeNull();

      act(() => {
        (move as (event: MapLayerMouseEvent) => void)(mapEvent(-64.3, -31.5));
      });
      expect(ghost()).toBeNull();

      act(() => {
        (move as (event: MapLayerMouseEvent) => void)(mapEvent(-64.3, -31.5, lineFeature(0, 0)));
        (leave as () => void)();
      });
      expect(ghost()).toBeNull();
    });

    it('al desmontar deja de escuchar el mouse del mapa', () => {
      const { unmount } = renderView({
        onRouteChange: jest.fn(),
        selection: { kind: 'part', l: 0, s: 0 },
      });
      unmount();
      expect(mockMap.off).toHaveBeenCalledWith('mousemove', 'route-hit', expect.any(Function));
      expect(mockMap.off).toHaveBeenCalledWith('mouseleave', 'route-hit', expect.any(Function));
    });

    it('sin parte elegida, o sin edición, no hay punto fantasma', () => {
      renderView({ onRouteChange: jest.fn() });
      expect(mockMap.on).not.toHaveBeenCalledWith('mousemove', 'route-hit', expect.any(Function));
    });

    it('sin mapa todavía no escucha el mouse', () => {
      mockMapRef.current = undefined;
      renderView({ onRouteChange: jest.fn(), selection: { kind: 'part', l: 0, s: 0 } });
      expect(mockMap.on).not.toHaveBeenCalledWith('mousemove', 'route-hit', expect.any(Function));
    });

    it('si el mapa no devuelve su instancia tampoco escucha', () => {
      mockMap.getMap.mockReturnValueOnce(undefined);
      renderView({ onRouteChange: jest.fn(), selection: { kind: 'part', l: 0, s: 0 } });
      expect(mockMap.on).not.toHaveBeenCalledWith('mousemove', 'route-hit', expect.any(Function));
    });

    it('resalta la parte elegida con un halo bajo la línea', () => {
      renderView({ selection: { kind: 'part', l: 0, s: 1 }, onRouteChange: jest.fn() });
      expect(jest.mocked(Layer).mock.calls.some(([props]) => props.id === 'route-active')).toBe(
        true,
      );
    });

    it('sin parte elegida no hay halo', () => {
      renderView({ onRouteChange: jest.fn() });
      expect(jest.mocked(Layer).mock.calls.some(([props]) => props.id === 'route-active')).toBe(
        false,
      );
    });
  });

  describe('cambios de modo', () => {
    const modeTitle = 'Cambio de modo: arrastralo para moverlo; clic derecho lo elimina';

    it('tocar un cambio de modo lo elige', () => {
      const onSelect = jest.fn();
      renderView({ onRouteChange: jest.fn(), onSelect });
      const event = new MouseEvent('click');
      act(() => {
        markerAt(-31.405, -64.205).onClick?.(markerClick(event));
      });
      expect(onSelect).toHaveBeenCalledWith({ kind: 'waypoint', l: 0, k: 0 });
    });

    it('arrastrarlo mueve el cambio de modo a donde se soltó', () => {
      const onRouteChange = jest.fn();
      renderView({ onRouteChange });
      act(() => {
        markerAt(-31.405, -64.205).onDragEnd?.(markerDrag(-64.3, -31.5));
      });
      expect(onRouteChange).toHaveBeenCalledWith(
        expect.objectContaining({
          legs: [expect.objectContaining({ waypoints: [[-64.3, -31.5]] })],
        }),
      );
    });

    it('clic derecho lo quita y une sus dos partes', () => {
      const onRouteChange = jest.fn();
      renderView({ onRouteChange });
      fireEvent.contextMenu(screen.getByTitle(modeTitle));
      expect(onRouteChange).toHaveBeenCalledWith(
        expect.objectContaining({
          legs: [expect.objectContaining({ waypoints: [] })],
        }),
      );
    });

    it('no lo quita si las dos partes juntas pasan el tope de puntos de guía', () => {
      const onRouteChange = jest.fn();
      const full: RouteInput = {
        closed: false,
        legs: [
          {
            waypoints: [[-64.205, -31.405]],
            sections: [
              {
                mode: 'streets',
                via: Array.from({ length: 30 }, () => [-64.2, -31.4] as [number, number]),
              },
              {
                mode: 'manual',
                via: Array.from({ length: 30 }, () => [-64.21, -31.41] as [number, number]),
              },
            ],
          },
        ],
      };
      renderView({ route: full, onRouteChange });
      fireEvent.contextMenu(screen.getByTitle(modeTitle));
      expect(onRouteChange).not.toHaveBeenCalled();
    });

    it('en la vista previa se ve como cambio de modo y no responde al arrastre', () => {
      renderView();
      const mark = screen.getByTitle('Cambio de modo');
      expect(mark).not.toHaveClass('cursor-grab');
      // Sin edición el clic derecho no quita nada: solo se suprime el menú del navegador.
      expect(fireEvent.contextMenu(mark)).toBe(false);
      expect(markerAt(-31.405, -64.205).draggable).toBe(false);
    });

    it('el cambio de modo elegido se marca con su contorno', () => {
      renderView({ onRouteChange: jest.fn(), selection: { kind: 'waypoint', l: 0, k: 0 } });
      expect(screen.getByTitle(modeTitle)).toHaveClass('outline-foreground');
    });

    it('sin edición, el cambio de modo solo muestra su modo', () => {
      renderView({ onSelect: jest.fn() });
      expect(screen.getByTitle('Cambio de modo')).toBeInTheDocument();
    });
  });

  describe('puntos de guía', () => {
    const viaTitle = 'Punto de guía: arrastralo para moverlo; clic derecho lo elimina';

    it('tocar un punto de guía lo elige', () => {
      const onSelect = jest.fn();
      renderView({ onRouteChange: jest.fn(), onSelect });
      const event = new MouseEvent('click');
      act(() => {
        markerAt(-31.407, -64.207).onClick?.(markerClick(event));
      });
      expect(onSelect).toHaveBeenCalledWith({ kind: 'via', l: 0, s: 1, i: 0 });
    });

    it('arrastrarlo lo mueve y clic derecho lo quita', () => {
      const onRouteChange = jest.fn();
      renderView({ onRouteChange });
      act(() => {
        markerAt(-31.407, -64.207).onDragEnd?.(markerDrag(-64.3, -31.5));
      });
      expect(onRouteChange).toHaveBeenLastCalledWith(
        expect.objectContaining({
          legs: [
            expect.objectContaining({
              sections: [expect.anything(), expect.objectContaining({ via: [[-64.3, -31.5]] })],
            }),
          ],
        }),
      );
      fireEvent.contextMenu(screen.getByTitle(viaTitle));
      expect(onRouteChange).toHaveBeenLastCalledWith(
        expect.objectContaining({
          legs: [
            expect.objectContaining({
              sections: [expect.anything(), expect.objectContaining({ via: [] })],
            }),
          ],
        }),
      );
    });

    it('en la vista previa el punto de guía es solo informativo', () => {
      renderView();
      const via = screen.getByTitle('Punto de guía');
      expect(via).not.toHaveClass('cursor-grab');
      expect(fireEvent.contextMenu(via)).toBe(false);
      expect(markerAt(-31.407, -64.207).draggable).toBe(false);
    });

    it('muestra el número de orden de las partes numeradas', () => {
      renderView({ numbered: new Set([partKey(0, 1)]), onRouteChange: jest.fn() });
      expect(screen.getByTitle(viaTitle)).toHaveTextContent('1');
    });

    it('el punto de guía elegido se marca con su contorno', () => {
      const selection: RouteSelection = { kind: 'via', l: 0, s: 1, i: 0 };
      renderView({ selection, onRouteChange: jest.fn() });
      expect(screen.getByTitle(viaTitle)).toHaveClass('outline-foreground');
    });
  });
});
