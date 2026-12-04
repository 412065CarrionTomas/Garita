import { render, screen, within } from '@testing-library/react';
import { ModeChangeMark, ModeIcon, OutsideMark, RouteLegend } from './route-legend';

describe('RouteLegend', () => {
  it('no dibuja nada si no hay líneas ni marcadores que explicar', () => {
    const { container } = render(<RouteLegend kinds={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('muestra solo las líneas que aparecen en el mapa, con su trazo', () => {
    const { container } = render(<RouteLegend kinds={['streets', 'manual', 'fallback']} />);
    const lines = within(screen.getByRole('list', { name: 'Líneas' })).getAllByRole('listitem');
    expect(lines.map((item) => item.textContent)).toEqual([
      'Por calles',
      'Trazo libre',
      'Sin calcular o falló (recta)',
    ]);
    const dashes = [...container.querySelectorAll('line')].map((line) =>
      line.getAttribute('stroke-dasharray'),
    );
    expect(dashes).toEqual([null, '8 4', '0.5 5']);
    expect(screen.queryByRole('list', { name: 'Marcadores' })).not.toBeInTheDocument();
  });

  it('con puntos de control, lo explica como punto que se escanea y sin líneas no muestra la lista', () => {
    render(<RouteLegend kinds={[]} checkpoints />);
    expect(screen.getByText('Punto de control: se escanea')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Líneas' })).not.toBeInTheDocument();
  });

  it('con puntos fuera de la ronda, lo marca tenue', () => {
    render(<RouteLegend kinds={['streets']} outside />);
    expect(screen.getByText('Punto del predio fuera de la ronda')).toBeInTheDocument();
    expect(screen.queryByText('Punto de control: se escanea')).not.toBeInTheDocument();
  });

  it('en el editor explica guías, cambios de modo y que el recorrido es orientativo', () => {
    render(<RouteLegend kinds={['streets', 'manual']} markers />);
    const markers = screen.getByRole('list', { name: 'Marcadores' });
    expect(within(markers).getByText('Punto de control: se escanea')).toBeInTheDocument();
    expect(within(markers).getByText('Punto de guía: solo da forma')).toBeInTheDocument();
    expect(within(markers).getByText('Cambio de modo')).toBeInTheDocument();
    expect(
      screen.getByText('El recorrido es una guía: solo se controlan los puntos de control.'),
    ).toBeInTheDocument();
  });
});

describe('marcas del mapa', () => {
  it('el cambio de modo muestra el modo anterior y el siguiente', () => {
    const { container } = render(<ModeChangeMark from="streets" to="manual" />);
    // Cada mitad se distingue por su ícono: primero el modo anterior, después el siguiente.
    const icons = container.querySelectorAll('svg');
    expect(icons).toHaveLength(2);
    const [before, after] = icons;
    expect(before).toHaveClass('lucide-route');
    expect(after).toHaveClass('lucide-pen-line');
  });

  it('los íconos de modo y el punto fuera de la ronda se dibujan', () => {
    const { container } = render(
      <>
        <ModeIcon mode="streets" />
        <ModeIcon mode="manual" className="size-5" />
        <OutsideMark />
      </>,
    );
    expect(container.querySelectorAll('svg')).toHaveLength(2);
    expect(container.querySelector('.opacity-60')).toBeInTheDocument();
  });
});
