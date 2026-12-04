import { screen, waitFor, within, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { apiGet, apiPost } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import { detail, installRevisionApi, queue, queueRequests, record } from '@/test/revision-fixtures';
import { ReviewPage } from './review-page';

jest.mock('@/lib/api-client', () => ({ apiGet: jest.fn(), apiPost: jest.fn() }));
let routeId: string | undefined;
const mockNavigate = jest.fn();
jest.mock('react-router', () => ({
  ...jest.requireActual<Record<string, unknown>>('@/test/react-router'),
  useParams: () => ({ id: routeId }),
  useNavigate: () => mockNavigate,
}));

beforeEach(() => {
  // Solo se reinician los mocks de la API: los jest.mock con factory conservan sus implementaciones.
  jest.mocked(apiGet).mockReset();
  jest.mocked(apiPost).mockReset();
  mockNavigate.mockReset();
  routeId = undefined;
  window.history.replaceState({}, '', '/revision');
});

function renderPage(id?: string, windowBody: object = detail, queueBody: object = queue) {
  routeId = id;
  installRevisionApi(windowBody, queueBody);
  return renderWithQueryClient(<ReviewPage />);
}

it('invalida una lectura marcada con su motivo', async () => {
  jest.mocked(apiPost).mockResolvedValue(detail);
  const user = userEvent.setup();
  renderPage('w1');
  const flagged = await screen.findByRole('region', { name: 'Lecturas a decidir (1)' });
  await user.click(within(flagged).getByRole('button', { name: 'Invalidar' }));
  const dialog = screen.getByRole('dialog');
  await user.click(within(dialog).getByRole('button', { name: 'Invalidar registro' }));
  expect(within(dialog).getByRole('alert')).toHaveTextContent('entre 5 y 500');
  await user.type(within(dialog).getByLabelText(/Motivo/), 'GPS simulado confirmado');
  await user.click(within(dialog).getByRole('button', { name: 'Invalidar registro' }));
  await waitFor(() => {
    expect(apiPost).toHaveBeenCalledWith(
      '/registros-puntos/r1/invalidar',
      { comment: 'GPS simulado confirmado' },
      expect.anything(),
      expect.anything(),
    );
  });
  expect(apiPost).toHaveBeenCalledTimes(1);
});

it('si invalidar varias falla a mitad, avisa y el reintento no repite las guardadas', async () => {
  const two = {
    ...detail,
    records: [record, { ...record, id: 'r2', checkpointName: 'Galpón' }],
  };
  jest
    .mocked(apiPost)
    .mockResolvedValueOnce(two)
    .mockRejectedValueOnce(new Error('red'))
    .mockResolvedValue(two);
  const user = userEvent.setup();
  renderPage('w1', two);
  await user.click(await screen.findByRole('button', { name: 'Invalidar los 2' }));
  const dialog = screen.getByRole('dialog');
  await user.type(within(dialog).getByLabelText(/Motivo/), 'GPS simulado en ambas');
  await user.click(within(dialog).getByRole('button', { name: 'Invalidar 2 marcados' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('Se guardaron 1 de 2');
  await user.click(within(dialog).getByRole('button', { name: 'Invalidar 2 marcados' }));
  await waitFor(() => {
    expect(apiPost).toHaveBeenCalledTimes(3);
  });
  // El reintento solo manda la que faltaba.
  expect(jest.mocked(apiPost).mock.calls.map((call) => call[0])).toEqual([
    '/registros-puntos/r1/invalidar',
    '/registros-puntos/r2/invalidar',
    '/registros-puntos/r2/invalidar',
  ]);
});

it('en una ventana resuelta se puede restituir una lectura invalidada', async () => {
  const resolved = {
    ...detail,
    status: 'incomplete',
    records: [{ ...record, invalidated: true }],
    decisions: [
      {
        id: 'd1',
        kind: 'invalidate',
        checkpointRecordId: 'r1',
        comment: 'GPS simulado',
        decidedAt: '2026-01-02T10:00:00Z',
        decidedBy: 'Ana Paz',
      },
    ],
  };
  renderPage('w1', resolved);
  expect(await screen.findByText(/recalculada por Ana Paz/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Restituir' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Validar ventana' })).not.toBeInTheDocument();
});

it('al validar avisa y pasa a la siguiente ventana', async () => {
  jest.mocked(apiPost).mockResolvedValue({ ...detail, status: 'complete' });
  const user = userEvent.setup();
  renderPage();
  await user.click(await screen.findByRole('button', { name: 'Validar ventana' }));
  const dialog = screen.getByRole('dialog');
  await user.type(within(dialog).getByLabelText(/Motivo/), 'Recorrido verificado por cámara');
  await user.click(within(dialog).getByRole('button', { name: 'Validar ventana' }));
  expect(await screen.findByText(/Perimetral · ventana 1 \(Depósito\) validada/)).toBeVisible();
});

it('un fallo parcial sin ventana en la URL no cierra el diálogo aunque la ventana salga', async () => {
  const two = {
    ...detail,
    records: [record, { ...record, id: 'r2', checkpointName: 'Galpón' }],
  };
  let pendingItems = queue.items;
  jest.mocked(apiGet).mockImplementation((url, schema) => {
    const body = url.startsWith('/ventanas-ronda/en-revision')
      ? { ...queue, items: pendingItems }
      : url.startsWith('/predios')
        ? []
        : two;
    return Promise.resolve(schema.parse(body) as never);
  });
  jest
    .mocked(apiPost)
    .mockImplementationOnce(() => {
      // La primera invalidación saca w1 de la bandeja.
      pendingItems = queue.items.filter((i) => i.id !== 'w1');
      return Promise.resolve({ ...two, status: 'incomplete' });
    })
    .mockRejectedValueOnce(new Error('red'));
  const user = userEvent.setup();
  renderWithQueryClient(<ReviewPage />);
  await user.click(await screen.findByRole('button', { name: 'Invalidar los 2' }));
  const dialog = screen.getByRole('dialog');
  await user.type(within(dialog).getByLabelText(/Motivo/), 'GPS simulado en ambas');
  await user.click(within(dialog).getByRole('button', { name: 'Invalidar 2 marcados' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('Se guardaron 1 de 2');
  // Sigue la misma ventana (el modal oculta el fondo a la accesibilidad).
  expect(
    screen.getByRole('heading', { name: 'Perimetral · ventana 1', hidden: true }),
  ).toBeInTheDocument();
});

it('al restituir en una ventana resuelta confirma con un aviso', async () => {
  const resolved = {
    ...detail,
    status: 'incomplete',
    records: [{ ...record, invalidated: true }],
  };
  jest.mocked(apiPost).mockResolvedValue({ ...resolved, status: 'in_review' });
  const user = userEvent.setup();
  renderPage('w1', resolved);
  await user.click(await screen.findByRole('button', { name: 'Restituir' }));
  const dialog = screen.getByRole('dialog');
  await user.type(within(dialog).getByLabelText(/Motivo/), 'El GPS fallaba ese día');
  await user.click(within(dialog).getByRole('button', { name: 'Restituir registro' }));
  expect(await screen.findByText(/Registro restituido en Perimetral · ventana 1/)).toBeVisible();
});

/** Una lectura de prueba con las marcas dadas (una por tipo, para que la clave de cada una sea única). */
it('cancelar o Escape cierran la decisión sin guardar nada', async () => {
  const user = userEvent.setup();
  renderPage('w1');
  const flagged = await screen.findByRole('region', { name: 'Lecturas a decidir (1)' });
  await user.click(within(flagged).getByRole('button', { name: 'Invalidar' }));
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancelar' }));
  await waitFor(() => {
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  await user.click(within(flagged).getByRole('button', { name: 'Invalidar' }));
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  await user.keyboard('{Escape}');
  await waitFor(() => {
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  expect(apiPost).not.toHaveBeenCalled();
});

it('mientras se guarda la decisión no se puede cerrar y el botón dice Guardando', async () => {
  const resolvers: ((value: unknown) => void)[] = [];
  jest.mocked(apiPost).mockImplementation(
    () =>
      new Promise((resolve) => {
        resolvers.push(resolve);
      }),
  );
  const user = userEvent.setup();
  renderPage('w1');
  const flagged = await screen.findByRole('region', { name: 'Lecturas a decidir (1)' });
  await user.click(within(flagged).getByRole('button', { name: 'Invalidar' }));
  const dialog = screen.getByRole('dialog');
  await user.type(within(dialog).getByLabelText(/Motivo/), 'GPS simulado confirmado');
  await user.click(within(dialog).getByRole('button', { name: 'Invalidar registro' }));
  expect(within(dialog).getByRole('button', { name: 'Guardando…' })).toBeDisabled();
  await user.keyboard('{Escape}');
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  act(() => {
    resolvers[0]?.(detail);
  });
  expect(await screen.findByText(/Registro invalidado en Perimetral/)).toBeVisible();
  await waitFor(() => {
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

it('si el primer guardado falla, avisa y el reintento vuelve a intentarlo', async () => {
  jest.mocked(apiPost).mockRejectedValueOnce(new Error('red')).mockResolvedValueOnce(detail);
  const user = userEvent.setup();
  renderPage('w1');
  const flagged = await screen.findByRole('region', { name: 'Lecturas a decidir (1)' });
  await user.click(within(flagged).getByRole('button', { name: 'Invalidar' }));
  const dialog = screen.getByRole('dialog');
  await user.type(within(dialog).getByLabelText(/Motivo/), 'GPS simulado confirmado');
  await user.click(within(dialog).getByRole('button', { name: 'Invalidar registro' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(
    'No pudimos guardar la decisión.',
  );
  await user.click(within(dialog).getByRole('button', { name: 'Invalidar registro' }));
  await waitFor(() => {
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  expect(apiPost).toHaveBeenCalledTimes(2);
});

it('invalidar una lectura que deja la ventana incompleta avisa y pasa a la siguiente', async () => {
  jest.mocked(apiPost).mockResolvedValue({ ...detail, status: 'incomplete' });
  const user = userEvent.setup();
  renderPage('w1');
  const flagged = await screen.findByRole('region', { name: 'Lecturas a decidir (1)' });
  await user.click(within(flagged).getByRole('button', { name: 'Invalidar' }));
  const dialog = screen.getByRole('dialog');
  await user.type(within(dialog).getByLabelText(/Motivo/), 'GPS simulado confirmado');
  await user.click(within(dialog).getByRole('button', { name: 'Invalidar registro' }));
  expect(
    await screen.findByText('Perimetral · ventana 1 (Depósito) quedó incompleta.'),
  ).toBeVisible();
  await waitFor(() => {
    expect(mockNavigate).toHaveBeenCalledWith(
      { pathname: '/revision/w2', search: '' },
      { replace: true },
    );
  });
});

it('si la respuesta trae otra ventana, el aviso no toma su estado', async () => {
  jest.mocked(apiPost).mockResolvedValue({ ...detail, id: 'w9', status: 'incomplete' });
  const user = userEvent.setup();
  renderPage('w1');
  const flagged = await screen.findByRole('region', { name: 'Lecturas a decidir (1)' });
  await user.click(within(flagged).getByRole('button', { name: 'Invalidar' }));
  const dialog = screen.getByRole('dialog');
  await user.type(within(dialog).getByLabelText(/Motivo/), 'GPS simulado confirmado');
  await user.click(within(dialog).getByRole('button', { name: 'Invalidar registro' }));
  expect(
    await screen.findByText('Registro invalidado en Perimetral · ventana 1 (Depósito).'),
  ).toBeVisible();
  expect(mockNavigate).not.toHaveBeenCalled();
});

it('al restituir, un estado sin etiqueta se muestra tal cual en el aviso', async () => {
  const resolved = {
    ...detail,
    status: 'incomplete',
    records: [{ ...record, invalidated: true }],
  };
  jest.mocked(apiPost).mockResolvedValue({ ...resolved, status: 'nuevo_estado' });
  const user = userEvent.setup();
  renderPage('w1', resolved);
  await user.click(await screen.findByRole('button', { name: 'Restituir' }));
  const dialog = screen.getByRole('dialog');
  await user.type(within(dialog).getByLabelText(/Motivo/), 'El GPS fallaba ese día');
  await user.click(within(dialog).getByRole('button', { name: 'Restituir registro' }));
  expect(
    await screen.findByText(
      'Registro restituido en Perimetral · ventana 1 (Depósito): la ventana está nuevo_estado.',
    ),
  ).toBeVisible();
});

it('cancelar después de un guardado parcial cierra el diálogo y refresca la bandeja', async () => {
  const two = {
    ...detail,
    records: [record, { ...record, id: 'r2', checkpointName: 'Galpón' }],
  };
  jest.mocked(apiPost).mockResolvedValueOnce(two).mockRejectedValueOnce(new Error('red'));
  const user = userEvent.setup();
  renderPage('w1', two);
  await user.click(await screen.findByRole('button', { name: 'Invalidar los 2' }));
  const dialog = screen.getByRole('dialog');
  await user.type(within(dialog).getByLabelText(/Motivo/), 'GPS simulado en ambas');
  await user.click(within(dialog).getByRole('button', { name: 'Invalidar 2 marcados' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('Se guardaron 1 de 2');
  const queueBefore = queueRequests().length;
  await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
  await waitFor(() => {
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  expect(apiPost).toHaveBeenCalledTimes(2);
  // Cancelar refresca la bandeja: sin esto la ventana guardada quedaría con datos viejos.
  await waitFor(() => {
    expect(queueRequests().length).toBeGreaterThan(queueBefore);
  });
});

it('invalidar que saca la ventana de revisión con un estado sin etiqueta lo muestra tal cual', async () => {
  jest.mocked(apiPost).mockResolvedValue({ ...detail, status: 'nuevo_estado' });
  const user = userEvent.setup();
  renderPage('w1');
  const flagged = await screen.findByRole('region', { name: 'Lecturas a decidir (1)' });
  await user.click(within(flagged).getByRole('button', { name: 'Invalidar' }));
  const dialog = screen.getByRole('dialog');
  await user.type(within(dialog).getByLabelText(/Motivo/), 'GPS simulado confirmado');
  await user.click(within(dialog).getByRole('button', { name: 'Invalidar registro' }));
  expect(
    await screen.findByText('Perimetral · ventana 1 (Depósito) quedó nuevo_estado.'),
  ).toBeVisible();
});
