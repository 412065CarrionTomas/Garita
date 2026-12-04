import { render, screen } from '@testing-library/react';
import { ErrorBoundary } from './error-boundary';

function Broken({ fail }: { fail: boolean }): React.ReactElement {
  if (fail) throw new Error('falla de render');
  return <p>Todo bien</p>;
}

describe('ErrorBoundary', () => {
  let consoleError: jest.SpyInstance;

  beforeEach(() => {
    // React registra en consola los errores de render que el límite atrapa.
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    consoleError.mockRestore();
  });

  it('renderiza los hijos cuando no hay error', () => {
    render(
      <ErrorBoundary>
        <Broken fail={false} />
      </ErrorBoundary>,
    );
    expect(screen.getByText('Todo bien')).toBeInTheDocument();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('muestra el aviso de página completa cuando un hijo falla al renderizar', () => {
    render(
      <ErrorBoundary>
        <Broken fail />
      </ErrorBoundary>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Ocurrió un error inesperado.');
    expect(screen.getByRole('button', { name: 'Recargar la página' })).toBeInTheDocument();
  });

  it('muestra el fallback pedido en lugar del aviso de página completa', () => {
    render(
      <ErrorBoundary fallback={<p>Bloque no disponible</p>}>
        <Broken fail />
      </ErrorBoundary>,
    );
    expect(screen.getByText('Bloque no disponible')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
