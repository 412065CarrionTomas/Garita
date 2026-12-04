import { render } from '@testing-library/react-native';
import type * as ReactModule from 'react';
import type { GuardRoundVersion } from '@garita/shared';
import { colors as palettes } from '@garita/tokens';
import { ensureOfflineArea } from './offline-area';
import { RouteMap, roundStyle } from './route-map';

// Los componentes de MapLibre dependen del motor nativo: se reemplazan por elementos que guardan sus props.
jest.mock('@maplibre/maplibre-react-native', () => {
  const { createElement } = jest.requireActual<typeof ReactModule>('react');
  const element = (name: string) =>
    function MockElement({ children, ...props }: { children?: ReactModule.ReactNode }) {
      return createElement(name, props, children);
    };
  return {
    Camera: element('camera'),
    GeoJSONSource: element('geojson-source'),
    Layer: element('layer'),
    Map: element('map'),
    NativeUserLocation: element('native-user-location'),
  };
});
jest.mock('./offline-area', () => ({ ensureOfflineArea: jest.fn(async () => undefined) }));
jest.mock('@/config/env', () => ({
  env: { EXPO_PUBLIC_MAP_STYLE_URL: 'https://estilo.test/positron.json' },
}));

const checkpoints = [
  { id: 'a', name: 'Portón', latitude: -31.4, longitude: -64.2, isIndoor: false },
  { id: 'b', name: 'Galpón', latitude: -31.5, longitude: -64.1, isIndoor: true },
];

function version(id: string, roundId: string, points = checkpoints): GuardRoundVersion {
  return {
    id,
    roundId,
    name: 'Perimetral',
    frequencyMinutes: 60,
    windowStartLocal: '22:00',
    windowEndLocal: '06:00',
    checkpoints: points,
    route: null,
  };
}

/** Busca un elemento del mapa por su id de capa o fuente. */
function findById(view: Awaited<ReturnType<typeof render>>, id: string) {
  return view.container.queryAll((node) => node.props.id === id)[0];
}

describe('RouteMap', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('no dibuja nada ni descarga el área si no hay rondas', async () => {
    const view = await render(<RouteMap versions={[]} label="Mapa vacío" />);
    expect(view.toJSON()).toBeNull();
    expect(ensureOfflineArea).not.toHaveBeenCalled();
  });

  it('dibuja una ronda con su trazo, sus puntos y el encuadre, y descarga su zona', async () => {
    const view = await render(<RouteMap versions={[version('v1', 'r1')]} label="Ronda" />);

    expect(view.container.queryAll((node) => node.type === 'map')).toHaveLength(1);
    expect(findById(view, 'route-line-0')).toBeDefined();
    expect(findById(view, 'points-circle')).toBeDefined();
    expect(findById(view, 'points-label')).toBeDefined();
    expect(view.container.queryAll((node) => node.type === 'native-user-location')).toHaveLength(0);
    expect(view.container.queryAll((node) => node.type === 'camera')).toHaveLength(1);
    expect(ensureOfflineArea).toHaveBeenCalledWith('round:r1', [
      expect.any(Number),
      expect.any(Number),
      expect.any(Number),
      expect.any(Number),
    ]);
  });

  it('muestra la ubicación del vigilador solo cuando el turno está en curso', async () => {
    const view = await render(<RouteMap versions={[version('v1', 'r1')]} label="Vivo" live />);
    expect(view.container.queryAll((node) => node.type === 'native-user-location')).toHaveLength(1);
  });

  it('usa un trazo y una tinta distintos para cada ronda cuando hay varias', async () => {
    const view = await render(
      <RouteMap
        versions={[version('v1', 'r1'), version('v2', 'r2')]}
        label="Dos rondas"
        stateOf={(id) => (id === 'a' ? 'done' : 'next')}
      />,
    );

    const second = findById(view, 'route-line-1');
    expect(second?.props.paint['line-dasharray']).toEqual([2, 1.5]);
    expect(second?.props.paint['line-color']).toBe(palettes.light.info);
    const first = findById(view, 'route-line-0');
    expect(first?.props.paint['line-dasharray']).toBeUndefined();
    const circles = findById(view, 'points-circle');
    expect(circles?.props.paint['circle-radius']).toBe(15);
    expect(circles?.props.paint['circle-stroke-color'][0]).toBe('match');
  });

  it('rotula con un trazo común cuando la ronda es única', async () => {
    const view = await render(<RouteMap versions={[version('v1', 'r1')]} label="Una" />);
    const circles = findById(view, 'points-circle');
    expect(circles?.props.paint['circle-radius']).toBe(13);
    expect(circles?.props.paint['circle-stroke-color']).toBe(palettes.light.foreground);
  });

  it('no encuadra ni descarga una zona si la ronda no tiene puntos', async () => {
    const view = await render(<RouteMap versions={[version('v1', 'r1', [])]} label="Sin puntos" />);
    expect(view.container.queryAll((node) => node.type === 'camera')).toHaveLength(0);
    expect(ensureOfflineArea).not.toHaveBeenCalled();
  });

  it('pide el área offline de cada versión con la clave de su ronda', async () => {
    await render(
      <RouteMap versions={[version('v1', 'r1'), version('v1-b', 'r1')]} label="Versiones" />,
    );
    expect(ensureOfflineArea).toHaveBeenCalledTimes(2);
    expect(ensureOfflineArea).toHaveBeenNthCalledWith(1, 'round:r1', expect.any(Array));
    expect(ensureOfflineArea).toHaveBeenNthCalledWith(2, 'round:r1', expect.any(Array));
  });

  it('alterna tres estilos de borde y a partir de la cuarta ronda repite el de la primera', () => {
    expect(roundStyle(0).border).toBe('solid');
    expect(roundStyle(1).border).toBe('dashed');
    expect(roundStyle(2).border).toBe('dotted');
    expect(roundStyle(3)).toEqual(roundStyle(0));
  });
});
