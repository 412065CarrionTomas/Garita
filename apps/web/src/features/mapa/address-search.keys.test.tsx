import { fireEvent, screen } from '@testing-library/react';
import { renderWithQueryClient } from '@/test/render';
import { AddressSearch } from './address-search';

const photon = {
  ok: true,
  json: () =>
    Promise.resolve({
      features: [
        { geometry: { coordinates: [-58, -34] }, properties: { name: 'Primera', city: 'Ciudad' } },
        { geometry: { coordinates: [-59, -35] }, properties: { name: 'Ultima', city: 'Ciudad' } },
      ],
    }),
} as Response;

beforeEach(() => {
  jest.mocked(fetch).mockResolvedValue(photon);
});

async function openList(onSelect = jest.fn()) {
  renderWithQueryClient(<AddressSearch onSelect={onSelect} />);
  const input = screen.getByRole('combobox');
  fireEvent.change(input, { target: { value: 'Calle' } });
  await screen.findAllByRole('option');
  return { input, onSelect };
}

describe('AddressSearch con teclado y mouse', () => {
  it('las flechas recorren las sugerencias en círculo y marcan la activa', async () => {
    const { input } = await openList();
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input).toHaveAttribute('aria-activedescendant', expect.stringMatching(/-option-0$/));
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input).toHaveAttribute('aria-activedescendant', expect.stringMatching(/-option-1$/));
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input).toHaveAttribute('aria-activedescendant', expect.stringMatching(/-option-0$/));
  });

  it('Enter elige la sugerencia activa con sus coordenadas', async () => {
    const { input, onSelect } = await openList();
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSelect).toHaveBeenCalledWith(-35, -59, 'Ultima, Ciudad');
    expect(input).toHaveValue('Ultima, Ciudad');
  });

  it('un clic en una sugerencia la elige sin quitarle el foco al campo', async () => {
    const { onSelect } = await openList();
    const mousedown = fireEvent.mouseDown(screen.getByRole('option', { name: 'Primera, Ciudad' }));
    expect(mousedown).toBe(false);
    expect(onSelect).toHaveBeenCalledWith(-34, -58, 'Primera, Ciudad');
  });

  it('Escape cierra la lista sin elegir nada', async () => {
    const { input, onSelect } = await openList();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('al salir del campo cierra la lista', async () => {
    const { input } = await openList();
    fireEvent.blur(input);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('con una respuesta fallida no muestra sugerencias', async () => {
    jest.mocked(fetch).mockResolvedValue({ ok: false, status: 503 } as Response);
    renderWithQueryClient(<AddressSearch onSelect={jest.fn()} />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Calle' } });
    // El aviso aparece cuando la búsqueda ya falló: no hace falta esperar un plazo fijo.
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo buscar la dirección');
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
  });
});
