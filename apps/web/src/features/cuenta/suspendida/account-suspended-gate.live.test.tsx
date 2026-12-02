import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { SUSPENSION_MESSAGES } from '@garita/shared';
import { AccountSuspendedGate } from './account-suspended-gate';

function renderGate(path: string, role: 'admin' | 'supervisor' | 'client' = 'supervisor') {
  window.history.replaceState({}, '', path);
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AccountSuspendedGate suspended role={role}>
        <p>Contenido en vivo</p>
      </AccountSuspendedGate>
    </MemoryRouter>,
  );
}

function announceSuspension(detail: unknown) {
  act(() => {
    window.dispatchEvent(new CustomEvent('garita:account-suspended', { detail }));
  });
}

afterEach(() => {
  window.history.replaceState({}, '', '/');
});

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
    window.dispatchEvent(new Event('garita:account-suspended'));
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

  it('en la pantalla de supervisión el enlace a suscripción solo aparece para el admin', () => {
    renderGate('/resumen', 'admin');
    expect(screen.getByRole('link', { name: 'Suscripción y pago' })).toHaveAttribute(
      'href',
      '/suscripcion',
    );
  });
});
