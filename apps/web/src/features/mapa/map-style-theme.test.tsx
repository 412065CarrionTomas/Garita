import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { LayerSpecification, StyleSpecification } from 'maplibre-gl';
import { recolor, useDark, useSatellitePreference } from './map-style';

const source = 'openmaptiles';
const layers: LayerSpecification[] = [
  { id: 'fondo', type: 'background', paint: { 'background-color': '#000' } },
  { id: 'agua', type: 'fill', source, 'source-layer': 'water' },
  { id: 'orilla', type: 'line', source, 'source-layer': 'waterway' },
  { id: 'parque', type: 'fill', source, 'source-layer': 'park' },
  { id: 'cubierta', type: 'fill', source, 'source-layer': 'landcover' },
  { id: 'edificio', type: 'fill', source, 'source-layer': 'building' },
  { id: 'suelo', type: 'fill', source, 'source-layer': 'landuse' },
  { id: 'ruta', type: 'line', source, 'source-layer': 'transportation' },
  {
    id: 'calle',
    type: 'symbol',
    source,
    'source-layer': 'place',
    layout: { 'text-field': '{name}' },
  },
  { id: 'simbolo', type: 'symbol', source, 'source-layer': 'place' },
  { id: 'transporte', type: 'symbol', source, 'source-layer': 'transit' },
  { id: 'imagen', type: 'raster', source },
];
const base: StyleSpecification = {
  version: 8,
  sources: { [source]: { type: 'vector', url: 'https://tiles.test' } },
  layers,
};

function paintOf(style: StyleSpecification, id: string) {
  const layer = style.layers.find((item) => item.id === id);
  return layer && 'paint' in layer ? layer.paint : undefined;
}

describe('recolor, por capa', () => {
  it('pinta el fondo, el agua, parques, edificios y suelo con la paleta del tema', () => {
    const light = recolor(base, false);
    expect(paintOf(light, 'fondo')).toMatchObject({ 'background-color': '#EEF0F2' });
    expect(paintOf(light, 'agua')).toMatchObject({
      'fill-color': '#D6E0EC',
      'fill-outline-color': '#E3E9F1',
    });
    expect(paintOf(light, 'orilla')).toMatchObject({ 'line-color': '#D6E0EC' });
    expect(paintOf(light, 'parque')).toMatchObject({ 'fill-color': '#E0E8E4' });
    expect(paintOf(light, 'cubierta')).toMatchObject({ 'fill-color': '#E0E8E4' });
    expect(paintOf(light, 'edificio')).toMatchObject({ 'fill-color': '#E1E5EA' });
    expect(paintOf(light, 'suelo')).toMatchObject({
      'fill-color': '#EEF0F2',
      'fill-outline-color': '#EEF0F2',
    });
  });

  it('en el tema oscuro usa la paleta oscura, y las avenidas se distinguen de las calles', () => {
    const dark = recolor(base, true);
    expect(paintOf(dark, 'fondo')).toMatchObject({ 'background-color': '#121B2E' });
    expect(paintOf(dark, 'ruta')).toMatchObject({
      'line-color': [
        'match',
        ['get', 'class'],
        ['motorway', 'trunk', 'primary'],
        '#2B3A5C',
        '#1D2943',
      ],
    });
  });

  it('en las etiquetas usa el nombre en español y descarta comercios y transporte', () => {
    const light = recolor(base, false);
    expect(light.layers.map((layer) => layer.id)).not.toContain('transporte');
    const label = light.layers.find((layer) => layer.id === 'calle');
    expect(label?.layout).toMatchObject({
      'text-field': ['coalesce', ['get', 'name:es'], ['get', 'name']],
    });
    expect(light.layers.find((layer) => layer.id === 'simbolo')).toEqual(layers[9]);
    expect(light.layers.find((layer) => layer.id === 'imagen')).toEqual(layers[11]);
  });
});

describe('useDark', () => {
  afterEach(() => {
    document.documentElement.classList.remove('dark');
  });

  function Theme() {
    return <p>{useDark() ? 'oscuro' : 'claro'}</p>;
  }

  it('sigue la clase dark del documento', async () => {
    render(<Theme />);
    expect(screen.getByText('claro')).toBeInTheDocument();
    act(() => {
      document.documentElement.classList.add('dark');
    });
    await waitFor(() => {
      expect(screen.getByText('oscuro')).toBeInTheDocument();
    });
    act(() => {
      document.documentElement.classList.remove('dark');
    });
    await waitFor(() => {
      expect(screen.getByText('claro')).toBeInTheDocument();
    });
  });
});

describe('useSatellitePreference', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    localStorage.clear();
  });

  function Pref() {
    const [satellite, setSatellite] = useSatellitePreference();
    return (
      <button
        type="button"
        onClick={() => {
          setSatellite(!satellite);
        }}
      >
        {satellite ? 'satélite' : 'mapa'}
      </button>
    );
  }

  it('recuerda la vista satelital en el navegador', () => {
    localStorage.setItem('garita.map.satellite', 'on');
    render(<Pref />);
    expect(screen.getByRole('button', { name: 'satélite' })).toBeInTheDocument();
  });

  it('si el almacenamiento está bloqueado, arranca en mapa y la elección dura la visita', () => {
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('bloqueado');
    });
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('bloqueado');
    });
    render(<Pref />);
    const button = screen.getByRole('button', { name: 'mapa' });
    fireEvent.click(button);
    expect(screen.getByRole('button', { name: 'satélite' })).toBeInTheDocument();
  });
});
