import { screen } from '@testing-library/react';
import { renderWithQueryClient } from '@/test/render';
import { LiveMap } from './live-map';
import { SiteLocation } from './site-location';

const styleResponse = {
  ok: true,
  status: 200,
  json: () => Promise.resolve({ version: 8, sources: {}, layers: [] }),
} as Response;

beforeEach(() => {
  jest.mocked(fetch).mockResolvedValue(styleResponse);
});

describe('carga diferida de los mapas', () => {
  // La primera importación diferida (maplibre, instrumentado con coverage) puede pasar de 1 s.
  it('el mapa de supervisión avisa que carga y luego se muestra', async () => {
    renderWithQueryClient(<LiveMap sites={[]} />);
    expect(screen.getByRole('status')).toHaveTextContent('Cargando mapa…');
    expect(
      await screen.findByRole('button', { name: 'Acercar' }, { timeout: 5000 }),
    ).toBeInTheDocument();
  });

  it('la ubicación del predio carga el mapa y su buscador', async () => {
    renderWithQueryClient(<SiteLocation latitude={-31.4} longitude={-64.2} onChange={jest.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent('Cargando mapa…');
    expect(
      await screen.findByLabelText('Buscar dirección', {}, { timeout: 5000 }),
    ).toBeInTheDocument();
    // El buscador aparece antes que el mapa: se espera también el mapa ya cargado.
    expect(await screen.findByRole('button', { name: 'Satélite' })).toBeInTheDocument();
  });

  it('si el estilo del mapa no carga, la ubicación pasa a carga manual', async () => {
    jest.mocked(fetch).mockRejectedValue(new TypeError('sin red'));
    renderWithQueryClient(<SiteLocation latitude={-31.4} longitude={-64.2} onChange={jest.fn()} />);
    expect(await screen.findByLabelText('Latitud', {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByLabelText('Longitud')).toBeInTheDocument();
  });
});
