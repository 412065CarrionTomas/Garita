import { render, screen } from '@testing-library/react';
import { Panel } from './panel';

describe('Panel', () => {
  it('muestra el título como encabezado y el cuerpo como grupo nombrado por ese título', () => {
    render(
      <Panel title="Predios" actions={<button type="button">Nuevo</button>}>
        <p>Contenido</p>
      </Panel>,
    );
    const heading = screen.getByRole('heading', { name: 'Predios' });
    const group = screen.getByRole('group', { name: 'Predios' });
    expect(group).toHaveAttribute('tabindex', '0');
    expect(group).toContainElement(screen.getByText('Contenido'));
    expect(screen.getByRole('button', { name: 'Nuevo' })).toBeInTheDocument();
    expect(group.getAttribute('aria-labelledby')).toBe(heading.id);
  });

  it('omite la zona de acciones cuando no hay ninguna', () => {
    const { container } = render(<Panel title="Rondas">Vacío</Panel>);
    expect(container.querySelector('header > div')).toBeNull();
  });

  it('aplica la clase de cuerpo al área desplazable', () => {
    render(
      <Panel title="Turnos" bodyClassName="max-h-64">
        Lista
      </Panel>,
    );
    expect(screen.getByRole('group', { name: 'Turnos' })).toHaveClass('max-h-64');
  });
});
