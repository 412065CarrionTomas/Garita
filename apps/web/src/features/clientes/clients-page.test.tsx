import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithQueryClient } from '@/test/render';
import { apiGet, apiPatch, apiPost, ApiError } from '@/lib/api-client';
import { ClientsPage } from './clients-page';

jest.mock('@/lib/api-client', () => {
  class ApiError extends Error {
    readonly status: number | undefined;
    readonly body: unknown;
    constructor(message: string, status?: number, body?: unknown) {
      super(message);
      this.status = status;
      this.body = body;
    }
  }
  return {
    apiGet: jest.fn((path: string) =>
      path.endsWith('/impacto-baja')
        ? Promise.resolve({
            shiftsToCancel: 4,
            weeklySchedulesToEnd: 1,
            inProgressShiftsToClose: 2,
            shifts: [
              { id: 'shift-1', startsAt: '2026-10-20T10:00:00Z', endsAt: '2026-10-20T18:00:00Z' },
            ],
          })
        : Promise.resolve({
            items: [
              {
                id: 'client-1',
                name: 'Cliente Norte',
                firstName: 'Ana',
                lastName: 'Prueba',
                position: null,
                phone: '+541112345678',
                email: 'ana@example.invalid',
                taxId: null,
                status: path.includes('estado=inactive') ? 'inactive' : 'active',
                _count: { sites: 3 },
              },
            ],
            pagina: 1,
            total: 1,
            paginas: 1,
            resumen: { active: 1, inactive: 2 },
          }),
    ),
    apiPost: jest.fn(() =>
      Promise.reject(
        new ApiError('HTTP 409', 409, { message: 'Ya existe un cliente con ese CUIT' }),
      ),
    ),
    apiPatch: jest.fn(() => Promise.resolve({ id: 'client' })),
    ApiError,
  };
});

const rowAction = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(await screen.findByRole('button', { name: 'Más acciones de Cliente Norte' }));
  await user.click(await screen.findByRole('menuitem', { name }));
};

describe('ClientsPage', () => {
  it('muestra contacto, predios y busca y filtra en el backend sin botón', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<ClientsPage />);
    expect(await screen.findByText('ana@example.invalid')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '3 predios de Cliente Norte' })).toHaveAttribute(
      'href',
      '/clientes/client-1',
    );
    await user.type(screen.getByRole('searchbox', { name: 'Buscar clientes' }), 'norte');
    await waitFor(() => {
      expect(apiGet).toHaveBeenLastCalledWith(
        expect.stringContaining('buscar=norte'),
        expect.anything(),
      );
    });
    const summary = screen.getByRole('group', { name: 'Resumen de clientes' });
    await user.click(within(summary).getByRole('button', { name: /Inactivos/ }));
    await waitFor(() => {
      expect(apiGet).toHaveBeenLastCalledWith(
        expect.stringContaining('estado=inactive'),
        expect.anything(),
      );
    });
    // Un cliente ya dado de baja no ofrece darlo de baja otra vez.
    await user.click(await screen.findByRole('button', { name: 'Más acciones de Cliente Norte' }));
    expect(await screen.findByRole('menuitem', { name: 'Editar' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Dar de baja' })).not.toBeInTheDocument();
  });

  it('abre el alta desde el encabezado y permite cancelar sin enviar', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<ClientsPage />);
    expect(screen.queryByLabelText('Empresa o razón social')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Nuevo cliente' }));
    expect(screen.getByRole('dialog', { name: 'Nuevo cliente' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Nuevo cliente' })).toHaveFocus();
  });

  it('valida los campos obligatorios antes de enviar', async () => {
    renderWithQueryClient(<ClientsPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Nuevo cliente' }));
    fireEvent.change(screen.getByLabelText('Empresa o razón social'), {
      target: { value: 'Cliente' },
    });
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Ana' } });
    fireEvent.change(screen.getByLabelText('Apellido'), { target: { value: 'Paz' } });
    fireEvent.change(screen.getByLabelText('Teléfono'), { target: { value: '123' } });
    fireEvent.change(screen.getByLabelText('Correo'), { target: { value: 'correo-inválido' } });
    const form = screen
      .getByRole('button', { name: 'Registrar y enviar invitación' })
      .closest('form');
    if (!form) throw new Error('No se encontró el formulario de clientes');
    fireEvent.submit(form);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('muestra el conflicto enviado por la API', async () => {
    renderWithQueryClient(<ClientsPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Nuevo cliente' }));
    for (const [label, value] of [
      ['Empresa o razón social', 'Cliente'],
      ['Nombre', 'Ana'],
      ['Apellido', 'Paz'],
      ['Teléfono', '12345678'],
      ['Correo', 'ana@example.invalid'],
    ] as const) {
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    }
    const form = screen
      .getByRole('button', { name: 'Registrar y enviar invitación' })
      .closest('form');
    if (!form) throw new Error('No se encontró el formulario de clientes');
    fireEvent.submit(form);
    expect(await screen.findByRole('alert')).toHaveTextContent('Ya existe un cliente con ese CUIT');
  });

  it('abre la edición completa y permite validar, guardar, cancelar y cerrar con Escape', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<ClientsPage />);
    await rowAction(user, 'Editar');
    expect(screen.getByRole('dialog', { name: 'Editar cliente' })).toBeInTheDocument();
    const dialog = screen.getByRole('dialog');
    const email = within(dialog).getByLabelText('Correo');
    await user.clear(email);
    await user.type(email, 'correo-inválido');
    expect(email).toHaveProperty('validity.typeMismatch', true);
    await user.clear(email);
    await user.type(email, 'ana@example.invalid');
    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    await rowAction(user, 'Editar');
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('muestra la baja en cascada en una confirmación accesible', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<ClientsPage />);
    await rowAction(user, 'Dar de baja');
    const dialog = screen.getByRole('alertdialog', { name: 'Dar de baja al cliente' });
    expect(dialog).toHaveTextContent('Se cancelarán 4 turnos');
    expect(
      within(dialog).getByRole('list', { name: 'Turnos que se cancelarán' }).children,
    ).toHaveLength(1);
    expect(dialog).toHaveTextContent('terminarán 1 programaciones semanales');
    expect(dialog).toHaveTextContent('se cerrarán 2 turnos en curso');
    await user.click(screen.getByRole('button', { name: 'Confirmar baja' }));
    await waitFor(() => {
      expect(apiPost).toHaveBeenCalledWith(
        '/clientes/client-1/baja',
        { confirm: true },
        expect.anything(),
        expect.anything(),
      );
    });
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
  });

  it.each([
    ['sent', 'Enviamos la invitación a su correo'],
    ['failed', 'no pudimos enviar la invitación'],
  ])('avisa el resultado del envío al registrar (%s)', async (invitationStatus, text) => {
    jest.mocked(apiPost).mockResolvedValueOnce({ id: 'c', invitationStatus });
    renderWithQueryClient(<ClientsPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Nuevo cliente' }));
    for (const [label, value] of [
      ['Empresa o razón social', 'Cliente'],
      ['Nombre', 'Ana'],
      ['Apellido', 'Paz'],
      ['Teléfono', '12345678'],
      ['Correo', 'ana@example.invalid'],
    ] as const)
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: 'Registrar y enviar invitación' }));
    expect(await screen.findByText(new RegExp(text))).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('reactiva un cliente dado de baja tras confirmar e informa el acceso', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<ClientsPage />);
    const summary = await screen.findByRole('group', { name: 'Resumen de clientes' });
    await user.click(within(summary).getByRole('button', { name: /Inactivos/ }));
    expect(await screen.findByRole('cell', { name: 'Inactivo' })).toBeInTheDocument();
    await rowAction(user, 'Reactivar');
    const dialog = screen.getByRole('alertdialog', { name: 'Reactivar cliente' });
    expect(dialog).toHaveTextContent('todos sus predios');
    jest.mocked(apiPost).mockResolvedValueOnce({ access: 'invited' });
    await user.click(within(dialog).getByRole('button', { name: 'Reactivar' }));
    expect(await screen.findByText(/Enviamos una invitación nueva/)).toBeInTheDocument();
    expect(apiPost).toHaveBeenLastCalledWith(
      '/clientes/client-1/reactivar',
      {},
      expect.anything(),
      expect.anything(),
    );
  });

  it('muestra el conflicto de la API al editar', async () => {
    const user = userEvent.setup();
    jest
      .mocked(apiPatch)
      .mockRejectedValueOnce(
        new ApiError('HTTP 409', 409, { message: 'Ese correo ya está en uso' }),
      );
    renderWithQueryClient(<ClientsPage />);
    await rowAction(user, 'Editar');
    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Ese correo ya está en uso');
  });
});

const CLIENT = {
  id: 'client-1',
  name: 'Cliente Norte',
  firstName: 'Ana',
  lastName: 'Prueba',
  position: null,
  phone: '+541112345678',
  email: 'ana@example.invalid',
  taxId: null,
  status: 'active',
  _count: { sites: 3 },
};

const defaultGet = jest.mocked(apiGet).getMockImplementation();
// resetAllMocks borra las implementaciones de la factoría: se restauran en cada test.
const defaults = {
  apiPost: jest.mocked(apiPost).getMockImplementation(),
  apiPatch: jest.mocked(apiPatch).getMockImplementation(),
};
beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(apiGet).mockImplementation(defaultGet);
  jest.mocked(apiPost).mockImplementation(defaults.apiPost);
  jest.mocked(apiPatch).mockImplementation(defaults.apiPatch);
});

/** Respuesta paginada del listado, con la forma que espera la pantalla. */
function listOf(items: unknown[], total = items.length) {
  return { items, pagina: 1, total, paginas: 1, resumen: { active: 1, inactive: 2 } };
}

/** Responde las consultas que cumplan `matches`; el resto sigue con el mock original. */
function answerGet(matches: (path: string) => boolean, answer: (path: string) => Promise<unknown>) {
  if (!defaultGet) throw new Error('Falta el mock por defecto de apiGet');
  jest
    .mocked(apiGet)
    .mockImplementation((path, schema) =>
      matches(path) ? answer(path) : defaultGet(path, schema),
    );
}

function formOf(button: HTMLElement) {
  const form = button.closest('form');
  if (!form) throw new Error('El botón no está dentro de un formulario');
  return form;
}

/** Parámetros de la última consulta del listado. */
const lastQuery = () => {
  const [path = ''] = jest.mocked(apiGet).mock.lastCall ?? [];
  return new URLSearchParams(path.split('?')[1]);
};

const inactivos = () =>
  within(screen.getByRole('group', { name: 'Resumen de clientes' })).getByRole('button', {
    name: /Inactivos/,
  });

describe('ClientsPage: ramas del listado, edición, baja y reactivación', () => {
  afterEach(() => {
    jest.mocked(apiGet).mockImplementation(defaultGet);
  });

  it('muestra el CUIT formateado y lo carga en el formulario de edición', async () => {
    const user = userEvent.setup();
    answerGet(
      (path) => path.startsWith('/clientes?'),
      () => Promise.resolve(listOf([{ ...CLIENT, taxId: '20123456789' }])),
    );
    renderWithQueryClient(<ClientsPage />);
    expect(await screen.findByText('CUIT 20-12345678-9')).toBeInTheDocument();
    await rowAction(user, 'Editar');
    expect(screen.getByLabelText('CUIT (opcional)')).toHaveValue('20-12345678-9');
  });

  it('muestra el error de carga del listado', async () => {
    answerGet(
      (path) => path.startsWith('/clientes?'),
      () => Promise.reject(new ApiError('HTTP 500', 500)),
    );
    renderWithQueryClient(<ClientsPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No se pudieron cargar los clientes.',
    );
  });

  it('vuelve a la última página con resultados si la lista se achica', async () => {
    const user = userEvent.setup();
    answerGet(
      (path) => path.startsWith('/clientes?'),
      (path) => Promise.resolve(path.includes('pagina=2') ? listOf([], 5) : listOf([CLIENT], 11)),
    );
    renderWithQueryClient(<ClientsPage />);
    await user.click(await screen.findByRole('button', { name: 'Página 2' }));
    await waitFor(() => {
      expect(apiGet).toHaveBeenCalledWith(expect.stringContaining('pagina=2'), expect.anything());
    });
    await waitFor(() => {
      expect(apiGet).toHaveBeenLastCalledWith(
        expect.stringContaining('pagina=1'),
        expect.anything(),
      );
    });
    expect(await screen.findByRole('button', { name: 'Página 1' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('el contador de estado se desmarca al pulsarlo otra vez y "Limpiar filtros" quita el estado', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<ClientsPage />);
    await user.click(await screen.findByRole('button', { name: /Inactivos/ }));
    await waitFor(() => {
      expect(apiGet).toHaveBeenLastCalledWith(
        expect.stringContaining('estado=inactive'),
        expect.anything(),
      );
    });
    await user.click(inactivos());
    await waitFor(() => {
      expect(apiGet).toHaveBeenLastCalledWith(
        expect.not.stringContaining('estado='),
        expect.anything(),
      );
    });
    await user.click(inactivos());
    await waitFor(() => {
      expect(apiGet).toHaveBeenLastCalledWith(
        expect.stringContaining('estado=inactive'),
        expect.anything(),
      );
    });
    await user.click(await screen.findByRole('button', { name: 'Limpiar filtros' }));
    await waitFor(() => {
      expect(apiGet).toHaveBeenLastCalledWith(
        expect.not.stringContaining('estado='),
        expect.anything(),
      );
    });
  });

  it('ordena en el servidor por la columna elegida y el tercer clic vuelve al orden por defecto', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<ClientsPage />);
    await user.click(await screen.findByRole('button', { name: 'Contacto' }));
    await waitFor(() => {
      expect(apiGet).toHaveBeenLastCalledWith(
        expect.stringContaining('orden=contacto&sentido=asc'),
        expect.anything(),
      );
    });
    await user.click(screen.getByRole('button', { name: 'Cliente' }));
    await user.click(screen.getByRole('button', { name: 'Cliente' }));
    await waitFor(() => {
      expect(apiGet).toHaveBeenLastCalledWith(
        expect.stringContaining('orden=nombre&sentido=desc'),
        expect.anything(),
      );
    });
    await user.click(screen.getByRole('button', { name: 'Cliente' }));
    await waitFor(() => {
      expect(apiGet).toHaveBeenLastCalledWith(
        expect.stringContaining('orden=nombre&sentido=asc'),
        expect.anything(),
      );
    });
  });

  it('avisa que el filtro no encontró clientes', async () => {
    const user = userEvent.setup();
    answerGet(
      (path) => path.includes('estado=inactive'),
      () => Promise.resolve(listOf([], 0)),
    );
    renderWithQueryClient(<ClientsPage />);
    await user.click(await screen.findByRole('button', { name: /Inactivos/ }));
    expect(await screen.findByText('No hay clientes para mostrar')).toBeInTheDocument();
  });

  it('ofrece crear el primer cliente desde el estado vacío', async () => {
    const user = userEvent.setup();
    answerGet(
      (path) => path.startsWith('/clientes?'),
      () => Promise.resolve(listOf([], 0)),
    );
    renderWithQueryClient(<ClientsPage />);
    await screen.findByText('Todavía no hay clientes');
    const [, fromEmptyState] = screen.getAllByRole('button', { name: 'Nuevo cliente' });
    if (!fromEmptyState) throw new Error('Falta el botón del estado vacío');
    await user.click(fromEmptyState);
    expect(await screen.findByRole('dialog', { name: 'Nuevo cliente' })).toBeInTheDocument();
  });

  it('cambia cuántos clientes se ven por página y vuelve a la primera', async () => {
    const user = userEvent.setup();
    const firstPage = Array.from({ length: 10 }, (_, i) => ({
      ...CLIENT,
      id: `c${i}`,
      name: `Cliente ${i}`,
    }));
    const pageOf = (path: string) => (path.includes('pagina=2') ? [CLIENT] : firstPage);
    answerGet(
      (path) => path.startsWith('/clientes?'),
      (path) => Promise.resolve(listOf(pageOf(path), 25)),
    );
    renderWithQueryClient(<ClientsPage />);
    await user.click(await screen.findByRole('button', { name: 'Página 2' }));
    await waitFor(() => {
      expect(lastQuery().get('pagina')).toBe('2');
    });
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Por página' }), '20');
    await waitFor(() => {
      expect(lastQuery().get('porPagina')).toBe('20');
    });
    expect(lastQuery().get('pagina')).toBe('1');
  });

  it('valida la edición antes de guardar y se cierra con Escape', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<ClientsPage />);
    await rowAction(user, 'Editar');
    const dialog = screen.getByRole('dialog', { name: 'Editar cliente' });
    await user.clear(within(dialog).getByLabelText('Empresa o razón social'));
    fireEvent.submit(formOf(within(dialog).getByRole('button', { name: 'Guardar cambios' })));
    expect(await within(dialog).findByRole('alert')).toBeInTheDocument();
    expect(apiPatch).not.toHaveBeenCalled();
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('avisa si el cliente se guardó pero no se pudo reenviar la invitación al editar', async () => {
    const user = userEvent.setup();
    jest.mocked(apiPatch).mockResolvedValueOnce({ id: 'client-1', invitationStatus: 'failed' });
    renderWithQueryClient(<ClientsPage />);
    await rowAction(user, 'Editar');
    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/no pudimos enviar la invitación/);
  });

  it('avisa si no se pudo consultar el impacto de la baja y no deja confirmarla', async () => {
    const user = userEvent.setup();
    answerGet(
      (path) => path.endsWith('/impacto-baja'),
      () => Promise.reject(new ApiError('HTTP 500', 500)),
    );
    renderWithQueryClient(<ClientsPage />);
    await rowAction(user, 'Dar de baja');
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo consultar el impacto');
    expect(screen.getByRole('button', { name: 'Confirmar baja' })).toBeDisabled();
  });

  it('al confirmar la baja vuelve a consultar el listado', async () => {
    const user = userEvent.setup();
    jest.mocked(apiPost).mockResolvedValueOnce({ id: 'client-1' });
    renderWithQueryClient(<ClientsPage />);
    await rowAction(user, 'Dar de baja');
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Confirmar baja' })).toBeEnabled();
    });
    await user.click(screen.getByRole('button', { name: 'Confirmar baja' }));
    await waitFor(() => {
      expect(apiGet).toHaveBeenLastCalledWith(
        expect.stringContaining('/clientes?'),
        expect.anything(),
      );
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  describe('reactivación', () => {
    const openReactivation = async (user: ReturnType<typeof userEvent.setup>) => {
      renderWithQueryClient(<ClientsPage />);
      await user.click(await screen.findByRole('button', { name: /Inactivos/ }));
      await screen.findByRole('cell', { name: 'Inactivo' });
      await rowAction(user, 'Reactivar');
      return within(screen.getByRole('alertdialog', { name: 'Reactivar cliente' }));
    };

    it('avisa que el acceso del contacto no se pudo restablecer', async () => {
      const user = userEvent.setup();
      const dialog = await openReactivation(user);
      jest.mocked(apiPost).mockResolvedValueOnce({ access: 'failed' });
      await user.click(dialog.getByRole('button', { name: 'Reactivar' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(
        /no pudimos restablecer el acceso/,
      );
    });

    it('muestra el error de la API si no se pudo reactivar', async () => {
      const user = userEvent.setup();
      const dialog = await openReactivation(user);
      jest.mocked(apiPost).mockRejectedValueOnce(new ApiError('HTTP 500', 500));
      await user.click(dialog.getByRole('button', { name: 'Reactivar' }));
      expect(await dialog.findByRole('alert')).toBeInTheDocument();
    });

    it('se cierra con Escape cuando no hay un envío en curso', async () => {
      const user = userEvent.setup();
      await openReactivation(user);
      await user.keyboard('{Escape}');
      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      });
    });

    it('no se cierra con Escape mientras se envía la reactivación', async () => {
      const user = userEvent.setup();
      const dialog = await openReactivation(user);
      jest.mocked(apiPost).mockReturnValueOnce(new Promise<never>(() => undefined));
      await user.click(dialog.getByRole('button', { name: 'Reactivar' }));
      await user.keyboard('{Escape}');
      expect(screen.getByRole('alertdialog', { name: 'Reactivar cliente' })).toBeInTheDocument();
    });
  });
});
