import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { apiPost } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import { ResolvePanicDialog } from './resolve-dialog';

jest.mock('@/lib/api-client', () => ({ apiPost: jest.fn() }));

beforeEach(() => {
  jest.resetAllMocks();
});

describe('ResolvePanicDialog, cierre y errores', () => {
  it('si el servidor no la resuelve, avisa y deja corregir', async () => {
    jest.mocked(apiPost).mockRejectedValueOnce(new Error('409'));
    const onClose = jest.fn();
    renderWithQueryClient(<ResolvePanicDialog id="a1" onClose={onClose} />);
    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText('Resultado'), 'test');
    await user.type(screen.getByLabelText('Comentario'), 'Prueba del botón');
    await user.click(screen.getByRole('button', { name: 'Guardar resolución' }));
    expect(
      await screen.findByText(/No se pudo resolver\. Revisá si alguien ya cambió el estado/),
    ).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    // El diálogo sigue abierto porque el padre no recibió el cierre.
    expect(onClose).not.toHaveBeenCalled();
  });

  it('Cancelar y la tecla Escape cierran el diálogo sin resolver', async () => {
    const onClose = jest.fn();
    renderWithQueryClient(<ResolvePanicDialog id="a1" onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(2);
    });
    expect(apiPost).not.toHaveBeenCalled();
  });
});
