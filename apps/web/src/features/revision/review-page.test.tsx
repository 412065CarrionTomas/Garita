import { fireEvent, screen, waitFor, within, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { apiGet, apiPost } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import { detail, installRevisionApi, item, queue, queueRequests } from '@/test/revision-fixtures';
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

it('busca en la API al dejar de tipear', async () => {
  const user = userEvent.setup();
  renderPage();
  await screen.findByRole('list', { name: 'Ventanas en revisión' });
  await user.type(screen.getByRole('searchbox', { name: 'Buscar ventanas' }), 'interna');
  await waitFor(() => {
    expect(apiGet).toHaveBeenCalledWith(
      '/ventanas-ronda/en-revision?estado=pendientes&q=interna&pagina=1&porPagina=10',
      expect.anything(),
    );
  });
  // Solo el término completo: no una consulta por letra.
  expect(apiGet).not.toHaveBeenCalledWith(expect.stringContaining('q=int&'), expect.anything());
});

it('cambiar un filtro suelta la ventana elegida', async () => {
  const user = userEvent.setup();
  renderPage('w2');
  await screen.findByRole('option', { name: 'Depósito' });
  await user.selectOptions(screen.getByLabelText('Predio'), 'p1');
  expect(mockNavigate).toHaveBeenCalledWith(
    { pathname: '/revision', search: 'predio=p1' },
    { replace: true },
  );
});

it('sin resultados no deja el detalle de otra ronda', async () => {
  window.history.replaceState({}, '', '/revision?predio=p9');
  jest
    .mocked(apiGet)
    .mockImplementation((url, schema) =>
      Promise.resolve(
        schema.parse(url.startsWith('/predios') ? [] : { ...queue, total: 0, items: [] }) as never,
      ),
    );
  renderWithQueryClient(<ReviewPage />);
  expect(await screen.findByText('Ninguna ventana coincide con los filtros')).toBeVisible();
  expect(screen.queryByRole('article')).not.toBeInTheDocument();
});

it('pide a la API las rondas del rango de fechas elegido', async () => {
  window.history.replaceState(
    {},
    '',
    '/revision?estado=resueltas&desde=2026-11-20&hasta=2026-11-22',
  );
  renderPage();
  await screen.findByRole('list', { name: 'Ventanas resueltas' });
  expect(apiGet).toHaveBeenCalledWith(
    '/ventanas-ronda/en-revision?estado=resueltas&desde=2026-11-20&hasta=2026-11-22&pagina=1&porPagina=10',
    expect.anything(),
  );
  expect(screen.getByLabelText('Rondas desde')).toHaveValue('2026-11-20');
  expect(screen.getByRole('button', { name: 'Quitar fechas' })).toBeVisible();
});

it('ignora un rango invertido de la URL', async () => {
  window.history.replaceState({}, '', '/revision?desde=2026-11-22&hasta=2026-11-20');
  renderPage();
  await screen.findByRole('list', { name: 'Ventanas en revisión' });
  expect(apiGet).toHaveBeenCalledWith(
    '/ventanas-ronda/en-revision?estado=pendientes&pagina=1&porPagina=10',
    expect.anything(),
  );
});

it('recorta el texto de la URL a lo que la API acepta', async () => {
  window.history.replaceState({}, '', `/revision?q=${'a'.repeat(150)}&predio=${'p'.repeat(150)}`);
  renderPage();
  await screen.findByRole('list', { name: 'Ventanas en revisión' });
  expect(apiGet).toHaveBeenCalledWith(
    `/ventanas-ronda/en-revision?estado=pendientes&q=${'a'.repeat(100)}&predio=${'p'.repeat(100)}&pagina=1&porPagina=10`,
    expect.anything(),
  );
});

it('al cambiar de filtro no pide la primera ventana de la bandeja anterior', async () => {
  const user = userEvent.setup();
  renderPage();
  await screen.findByRole('heading', { name: 'Perimetral · ventana 1' });
  jest.mocked(apiGet).mockClear();
  // La consulta nueva tarda: mientras tanto la bandeja vieja sigue visible, sin elegir nada.
  jest
    .mocked(apiGet)
    .mockImplementation((url, schema) =>
      url.includes('predio=p1')
        ? new Promise<never>(() => undefined)
        : Promise.resolve(schema.parse(url.startsWith('/predios') ? [] : detail) as never),
    );
  await user.selectOptions(await screen.findByLabelText('Predio'), 'p1');
  await waitFor(() => {
    expect(apiGet).toHaveBeenCalledWith(expect.stringContaining('predio=p1'), expect.anything());
  });
  // La ventana vieja no vuelve a abrirse ni queda como elegida mientras llega la nueva bandeja.
  expect(apiGet).not.toHaveBeenCalledWith('/ventanas-ronda/w1', expect.anything());
  expect(screen.queryByRole('heading', { name: 'Perimetral · ventana 1' })).not.toBeInTheDocument();
  expect(screen.getByRole('list', { name: 'Ventanas en revisión' })).toBeVisible();
  expect(screen.queryByText('No hay rondas en revisión')).not.toBeInTheDocument();
});

it('con la bandeja vacía, cambiar un filtro muestra que está cargando', async () => {
  const user = userEvent.setup();
  const empty = { ...queue, count: 0, overdue: 0, total: 0, items: [] };
  jest.mocked(apiGet).mockImplementation((url, schema) => {
    // La consulta con predio tarda: lo que se ve mientras tanto es la bandeja vacía anterior.
    if (url.includes('predio=p1')) return new Promise<never>(() => undefined);
    const body = url.startsWith('/ventanas-ronda/en-revision')
      ? empty
      : url.startsWith('/predios')
        ? [{ id: 'p1', name: 'Depósito' }]
        : detail;
    return Promise.resolve(schema.parse(body) as never);
  });
  renderWithQueryClient(<ReviewPage />);
  expect(await screen.findByText('No hay rondas en revisión')).toBeVisible();
  await user.selectOptions(await screen.findByLabelText('Predio'), 'p1');
  await waitFor(() => {
    expect(apiGet).toHaveBeenCalledWith(expect.stringContaining('predio=p1'), expect.anything());
  });
  expect(screen.getByText('Cargando ventanas…')).toBeInTheDocument();
  expect(screen.queryByText('Ninguna ventana coincide con los filtros')).not.toBeInTheDocument();
  expect(screen.queryByText('No quedan otras rondas en revisión.')).not.toBeInTheDocument();
});

it('una página fuera de rango vuelve a la última sin cerrar la decisión abierta', async () => {
  // Página 2 de 25 ventanas: al resolverse casi todas, la página deja de existir.
  window.history.replaceState({}, '', '/revision?pagina=2');
  let total = 25;
  jest.mocked(apiGet).mockImplementation((url, schema) => {
    // La primera página tarda: la decisión tiene que seguir abierta mientras tanto.
    if (url.includes('pagina=1&')) return new Promise<never>(() => undefined);
    const body = url.startsWith('/ventanas-ronda/en-revision')
      ? { ...queue, total, items: total > 10 ? queue.items : [] }
      : url.startsWith('/predios')
        ? [{ id: 'p1', name: 'Depósito' }]
        : detail;
    return Promise.resolve(schema.parse(body) as never);
  });
  const user = userEvent.setup();
  routeId = 'w1';
  renderWithQueryClient(<ReviewPage />);
  const flagged = await screen.findByRole('region', { name: 'Lecturas a decidir (1)' });
  await user.click(within(flagged).getByRole('button', { name: 'Invalidar' }));
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  total = 2;
  act(() => {
    window.dispatchEvent(new Event('visibilitychange'));
  });
  await waitFor(() => {
    expect(apiGet).toHaveBeenCalledWith(expect.stringContaining('pagina=1&'), expect.anything());
  });
  expect(window.location.search).toBe('');
  expect(mockNavigate).not.toHaveBeenCalled();
  expect(screen.getByRole('dialog')).toBeInTheDocument();
});

it('al entrar a una página que ya no existe carga la primera sin mostrar un vacío falso', async () => {
  window.history.replaceState({}, '', '/revision?pagina=2');
  const outOfRange = { ...queue, total: 5, items: [] };
  jest.mocked(apiGet).mockImplementation((url, schema) => {
    if (url.startsWith('/ventanas-ronda/en-revision')) {
      // La primera página tarda: mientras tanto no hay nada que decir de la bandeja.
      if (url.includes('pagina=1&')) return new Promise<never>(() => undefined);
      return Promise.resolve(schema.parse(outOfRange) as never);
    }
    return Promise.resolve(schema.parse(url.startsWith('/predios') ? [] : detail) as never);
  });
  renderWithQueryClient(<ReviewPage />);
  expect(await screen.findByText('Cargando ventanas…')).toBeInTheDocument();
  expect(screen.queryByText('No hay rondas en revisión')).not.toBeInTheDocument();
  expect(screen.queryByText('No quedan otras rondas en revisión.')).not.toBeInTheDocument();
});

it('ordena las marcas de cada ventana por gravedad y pinta el borde según la peor', async () => {
  renderPage(undefined, detail, {
    ...queue,
    total: 3,
    items: [
      {
        ...item('w1', 'Perimetral'),
        flags: {
          grave: 1,
          media: 0,
          leve: 1,
          types: ['location_unverifiable', 'simulated_location'],
        },
      },
      {
        ...item('w2', 'Interna'),
        severityLevel: 'media',
        overdue: false,
        guardName: null,
        flags: { grave: 0, media: 1, leve: 0, types: ['tipo_nuevo'] },
      },
      {
        ...item('w3', 'Garita'),
        severityLevel: null,
        flags: { grave: 0, media: 0, leve: 0, types: [] },
      },
    ],
  });
  const grave = await screen.findByRole('button', { name: /Perimetral · Ventana 1/ });
  const [first, second] = within(grave).getAllByText(/^Ubicación/);
  expect(first).toHaveTextContent('Ubicación simulada');
  expect(second).toHaveTextContent('Ubicación sin verificar');
  // El color del borde no se lee: la gravedad también va escrita en el chip de la marca.
  expect(within(grave).getByText('Grave:')).toBeInTheDocument();

  const media = screen.getByRole('button', { name: /Interna · Ventana 1/ });
  // Un tipo que la API no conoce se muestra con su nombre técnico y sin "más de 24 h".
  expect(within(media).getByText('tipo_nuevo')).toBeVisible();
  expect(within(media).getByText('Sin vigilador')).toBeVisible();
  expect(within(media).queryByText(/más de 24 h/)).not.toBeInTheDocument();

  const none = screen.getByRole('button', { name: /Garita · Ventana 1/ });
  expect(within(none).getByText('Sin marcas vigentes')).toBeVisible();
});

it('la lista de resueltas dice quién validó o recalculó cada ventana', async () => {
  window.history.replaceState({}, '', '/revision?estado=resueltas');
  renderPage(undefined, detail, {
    ...queue,
    items: [
      {
        ...item('w1', 'Perimetral'),
        status: 'complete',
        resolution: {
          kind: 'validate',
          decidedAt: '2026-01-02T10:00:00Z',
          decidedBy: 'Ana Paz',
          comment: 'Recorrido verificado',
        },
      },
      {
        ...item('w2', 'Interna'),
        status: 'incomplete',
        resolution: {
          kind: 'invalidate',
          decidedAt: '2026-01-02T11:00:00Z',
          decidedBy: 'Luis Ruiz',
          comment: 'GPS simulado',
        },
      },
    ],
  });
  const validated = await screen.findByRole('button', { name: /Perimetral · Ventana 1/ });
  expect(within(validated).getByText('Validada')).toBeVisible();
  expect(validated).toHaveTextContent('por Ana Paz');
  const recalculated = screen.getByRole('button', { name: /Interna · Ventana 1/ });
  expect(within(recalculated).getByText('Recalculada')).toBeVisible();
  expect(recalculated).toHaveTextContent('por Luis Ruiz');
});

it('sin ventanas resueltas en 30 días lo dice la pantalla', async () => {
  window.history.replaceState({}, '', '/revision?estado=resueltas');
  renderPage(undefined, detail, { ...queue, total: 0, items: [] });
  expect(
    await screen.findByText('No se resolvió ninguna ventana en los últimos 30 días'),
  ).toBeVisible();
});

it('con una ventana abierta y ninguna otra resuelta, la lista lo dice al lado del detalle', async () => {
  window.history.replaceState({}, '', '/revision?estado=resueltas');
  renderPage('w1', detail, { ...queue, total: 0, items: [] });
  expect(await screen.findByText('No hay otras ventanas resueltas.')).toBeVisible();
  expect(await screen.findByRole('heading', { name: 'Perimetral · ventana 1' })).toBeVisible();
});

it('limpiar filtros vuelve a la bandeja pendiente, y en resueltas se queda en resueltas', async () => {
  window.history.replaceState({}, '', '/revision?predio=p1&gravedad=grave');
  const user = userEvent.setup();
  const first = renderPage();
  await user.click(await screen.findByRole('button', { name: 'Limpiar filtros' }));
  await waitFor(() => {
    expect(apiGet).toHaveBeenCalledWith(
      '/ventanas-ronda/en-revision?estado=pendientes&pagina=1&porPagina=10',
      expect.anything(),
    );
  });
  expect(window.location.search).toBe('');
  first.unmount();

  window.history.replaceState({}, '', '/revision?estado=resueltas&predio=p1');
  renderPage();
  await user.click(await screen.findByRole('button', { name: 'Limpiar filtros' }));
  expect(window.location.search).toBe('?estado=resueltas');
});

it('cambiar entre pendientes y resueltas cambia la consulta y suelta los filtros', async () => {
  window.history.replaceState({}, '', '/revision?predio=p1&gravedad=grave');
  const user = userEvent.setup();
  renderPage();
  // Con filtros aplicados: al cambiar de pestaña la consulta tiene que soltarlos.
  await waitFor(() => {
    expect(queueRequests().at(-1)).toContain('predio=p1');
    expect(queueRequests().at(-1)).toContain('gravedad=grave');
  });
  await user.click(screen.getByRole('button', { name: 'Resueltas' }));
  await waitFor(() => {
    expect(queueRequests().at(-1)).toContain('estado=resueltas');
  });
  expect(queueRequests().at(-1)).not.toContain('predio=');
  expect(queueRequests().at(-1)).not.toContain('gravedad=');
  expect(window.location.search).toBe('?estado=resueltas');
  await user.click(screen.getByRole('button', { name: /^Pendientes/ }));
  expect(window.location.search).toBe('');
  await waitFor(() => {
    expect(queueRequests().at(-1)).toContain('estado=pendientes');
  });
  expect(queueRequests().at(-1)).not.toContain('predio=');
});

it('filtra por gravedad y al volver a "todas" saca el filtro de la consulta', async () => {
  const user = userEvent.setup();
  renderPage();
  await user.selectOptions(await screen.findByLabelText('Gravedad'), 'grave');
  await waitFor(() => {
    expect(apiGet).toHaveBeenCalledWith(
      expect.stringContaining('gravedad=grave'),
      expect.anything(),
    );
  });
  await user.selectOptions(screen.getByLabelText('Gravedad'), 'Gravedad: todas');
  await waitFor(() => {
    expect(window.location.search).toBe('');
  });
});

it('filtra por fechas de ronda y se pueden quitar', async () => {
  const user = userEvent.setup();
  renderPage();
  fireEvent.change(await screen.findByLabelText('Rondas desde'), {
    target: { value: '2026-11-20' },
  });
  await waitFor(() => {
    expect(apiGet).toHaveBeenCalledWith(
      expect.stringContaining('desde=2026-11-20'),
      expect.anything(),
    );
  });
  await user.click(screen.getByRole('button', { name: 'Quitar fechas' }));
  expect(window.location.search).toBe('');
});

it('si falla la bandeja, avisa y reintenta', async () => {
  let fails = 1;
  jest.mocked(apiGet).mockImplementation((url, schema) => {
    if (url.startsWith('/ventanas-ronda/en-revision') && fails > 0) {
      fails -= 1;
      return Promise.reject(new Error('red'));
    }
    const body = url.startsWith('/ventanas-ronda/en-revision')
      ? queue
      : url.startsWith('/predios')
        ? [{ id: 'p1', name: 'Depósito' }]
        : detail;
    return Promise.resolve(schema.parse(body) as never);
  });
  const user = userEvent.setup();
  renderWithQueryClient(<ReviewPage />);
  expect(await screen.findByText(/No pudimos cargar las ventanas/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect(await screen.findByRole('list', { name: 'Ventanas en revisión' })).toBeVisible();
});

it('tocar una fila de la bandeja elige esa ventana', async () => {
  const user = userEvent.setup();
  renderPage();
  await user.click(await screen.findByRole('button', { name: /Interna · Ventana 1/ }));
  expect(mockNavigate).toHaveBeenCalledWith(
    { pathname: '/revision/w2', search: '' },
    { replace: true },
  );
});

it('la paginación de la bandeja pide la página elegida y la primera queda sin parámetro', async () => {
  const user = userEvent.setup();
  renderPage(undefined, detail, { ...queue, total: 25 });
  const nav = await screen.findByRole('navigation', { name: 'Páginas de ventanas' });
  await user.click(within(nav).getByRole('button', { name: 'Página 2' }));
  expect(window.location.search).toBe('?pagina=2');
  await waitFor(() => {
    expect(queueRequests().at(-1)).toContain('pagina=2');
  });
  await user.click(within(nav).getByRole('button', { name: 'Página 1' }));
  expect(window.location.search).toBe('');
  await waitFor(() => {
    expect(queueRequests().at(-1)).toContain('pagina=1');
  });
});

it('una página que ya no existe vuelve a la última que tiene ventanas', async () => {
  window.history.replaceState({}, '', '/revision?pagina=5');
  renderPage(undefined, detail, { ...queue, total: 25 });
  await waitFor(() => {
    expect(window.location.search).toBe('?pagina=3');
  });
  expect(queueRequests().at(-1)).toContain('pagina=3');
});

it('al validar la última ventana de la bandeja vuelve a la lista sin ventana elegida', async () => {
  jest.mocked(apiPost).mockResolvedValue({ ...detail, status: 'complete' });
  const user = userEvent.setup();
  renderPage(undefined, detail, { ...queue, total: 1, items: [item('w1', 'Perimetral')] });
  await user.click(await screen.findByRole('button', { name: 'Validar ventana' }));
  const dialog = screen.getByRole('dialog');
  await user.type(within(dialog).getByLabelText(/Motivo/), 'Recorrido verificado por cámara');
  await user.click(within(dialog).getByRole('button', { name: 'Validar ventana' }));
  await waitFor(() => {
    expect(mockNavigate).toHaveBeenCalledWith(
      { pathname: '/revision', search: '' },
      { replace: true },
    );
  });
});
