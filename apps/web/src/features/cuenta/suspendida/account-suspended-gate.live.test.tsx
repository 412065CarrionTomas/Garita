import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { SUSPENSION_MESSAGES } from '@garita/shared';
import { AccountSuspendedGate } from './account-suspended-gate';

// El shim de react-router no expone `key` de la ubicación, y el gate la necesita para saber
// cuándo se entró de nuevo a una pantalla. Acá la ubicación se simula con key explícita.
let mockLocation = { pathname: '/', key: 'inicial' };
jest.mock('react-router', () => ({
  ...jest.requireActual<object>('react-router'),
  useLocation: () => mockLocation,
}));

function gate(role: 'admin' | 'supervisor' | 'client') {
  return (
    <MemoryRouter>
      <AccountSuspendedGate suspended role={role}>
        <p>Contenido en vivo</p>
      </AccountSuspendedGate>
    </MemoryRouter>
  );
}

function renderGate(pathname: string, role: 'admin' | 'supervisor' | 'client' = 'supervisor') {
  mockLocation = { pathname, key: 'inicial' };
  return render(gate(role));
}

function announceSuspension(detail: unknown) {
  act(() => {
    window.dispatchEvent(new CustomEvent('garita:account-suspended', { detail }));
  });
}

describe('AccountSuspendedGate en pantallas en vivo', () => {
  it('deja ver la pantalla en vivo hasta que el servidor niega una consulta propia', () => {
    renderGate('/supervision');
    expect(screen.getByText('Contenido en vivo')).toBeInTheDocument();
    announceSuspension('/supervision/turnos/t1');
    expect(screen.queryByText('Contenido en vivo')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(SUSPENSION_MESSAGES.supervisor);
  });

  it('ignora negativas de otras pantallas y avisos sin ruta', () => {
    renderGate('/supervision');
    announceSuspension('/predios');
    announceSuspension(42);
    act(() => {
      window.dispatchEvent(new Event('garita:account-suspended'));
    });
    expect(screen.getByText('Contenido en vivo')).toBeInTheDocument();
  });

  it('en el detalle de un turno compara la consulta con el id del turno', () => {
    renderGate('/supervision/turnos/t1');
    announceSuspension('/turnos/otro/puntos');
    expect(screen.getByText('Contenido en vivo')).toBeInTheDocument();
    announceSuspension('/turnos/t1/puntos');
    expect(screen.queryByText('Contenido en vivo')).not.toBeInTheDocument();
  });

  it('en avisos y alertas compara la ruta sin la query', () => {
    renderGate('/alertas-panico/p1');
    announceSuspension('/alertas-panico/p1?desde=ayer');
    expect(screen.queryByText('Contenido en vivo')).not.toBeInTheDocument();
  });

  it('una negativa vale solo para la entrada donde llegó: al entrar de nuevo se ve en vivo otra vez', () => {
    const { rerender } = renderGate('/supervision');
    announceSuspension('/supervision/turnos/t1');
    expect(screen.queryByText('Contenido en vivo')).not.toBeInTheDocument();
    mockLocation = { pathname: '/supervision', key: 'segunda-entrada' };
    rerender(gate('supervisor'));
    expect(screen.getByText('Contenido en vivo')).toBeInTheDocument();
  });

  it('las preferencias de avisos no son pantalla en vivo y se bloquean', () => {
    renderGate('/avisos/preferencias');
    expect(screen.queryByText('Contenido en vivo')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(SUSPENSION_MESSAGES.supervisor);
  });

  it('a un cliente lo bloquea de inmediato, sin pantalla en vivo', () => {
    renderGate('/reportes', 'client');
    expect(screen.getByRole('status')).toHaveTextContent(SUSPENSION_MESSAGES.client);
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });

  it('el enlace a suscripción aparece solo para el admin', () => {
    const { unmount } = renderGate('/resumen', 'admin');
    expect(screen.getByRole('link', { name: 'Suscripción y pago' })).toHaveAttribute(
      'href',
      '/suscripcion',
    );
    unmount();
    renderGate('/resumen', 'supervisor');
    expect(screen.queryByRole('link', { name: 'Suscripción y pago' })).not.toBeInTheDocument();
  });
});
