import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PhotoGallery } from './photo-gallery';

const photos = [
  { id: 'p1', thumbnailUrl: 'https://x/t1.jpg', fullUrl: 'https://x/f1.jpg' },
  { id: 'p2', thumbnailUrl: 'https://x/t2.jpg', fullUrl: 'https://x/f2.jpg' },
];

describe('PhotoGallery', () => {
  it('sin fotos lo dice en vez de mostrar una grilla vacía', () => {
    render(<PhotoGallery photos={[]} caption="Portón" />);
    expect(screen.getByText('El vigilador no adjuntó fotos.')).toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('cada miniatura abre la foto completa y las flechas recorren las fotos dando la vuelta', async () => {
    render(<PhotoGallery photos={photos} caption="Portón" />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Ampliar foto 1 de 2' }));
    const dialog = await screen.findByRole('dialog');
    expect(screen.getByRole('heading', { name: 'Foto 1 de 2' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Foto 1: Portón' })).toHaveAttribute(
      'src',
      'https://x/f1.jpg',
    );

    await user.click(screen.getByRole('button', { name: /Siguiente/ }));
    expect(screen.getByRole('heading', { name: 'Foto 2 de 2' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Siguiente/ }));
    expect(screen.getByRole('heading', { name: 'Foto 1 de 2' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Anterior/ }));
    expect(screen.getByRole('heading', { name: 'Foto 2 de 2' })).toHaveTextContent('Foto 2 de 2');

    fireEvent.keyDown(dialog, { key: 'ArrowLeft' });
    expect(screen.getByRole('heading', { name: 'Foto 1 de 2' })).toBeInTheDocument();
    fireEvent.keyDown(dialog, { key: 'ArrowRight' });
    expect(screen.getByRole('heading', { name: 'Foto 2 de 2' })).toBeInTheDocument();
    fireEvent.keyDown(dialog, { key: 'Enter' });
    expect(screen.getByRole('heading', { name: 'Foto 2 de 2' })).toBeInTheDocument();
  });

  it('Escape cierra el visor', async () => {
    render(<PhotoGallery photos={photos} caption="Portón" />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Ampliar foto 2 de 2' }));
    expect(await screen.findByRole('heading', { name: 'Foto 2 de 2' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('con una sola foto el visor no ofrece recorrerlas', async () => {
    render(<PhotoGallery photos={photos.slice(0, 1)} caption="Frente" />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Ampliar foto 1 de 1' }));
    expect(await screen.findByRole('heading', { name: 'Foto 1 de 1' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Siguiente|Anterior/ })).not.toBeInTheDocument();
  });
});
