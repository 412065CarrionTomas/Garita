import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { apiGet, apiPost } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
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
  jest.clearAllMocks();
  routeId = undefined;
  window.history.replaceState({}, '', '/revision');
});

const record = {
  id: 'r1',
  checkpointName: 'Portón',
  occurredAtDevice: '2026-01-01T10:10:00Z',
  invalidated: false,
  method: 'qr',
  radiusMeters: 30,
  accuracyMeters: 10,
  distanceMeters: 445,
  flags: [{ type: 'simulated_location', severity: 'grave', reason: null, details: null }],
};
const detail = {
  id: 'w1',
  shiftId: 's1',
  siteName: 'Depósito',
  roundName: 'Perimetral',
  timezone: 'UTC',
  status: 'in_review',
  severityLevel: 'grave',
  startsAt: '2026-01-01T10:00:00Z',
  endsAt: '2026-01-01T11:00:00Z',
  inReviewSince: '2026-01-01T11:15:00Z',
  windowIndex: 0,
  recordedCount: 2,
  expectedCount: 2,
  guardName: 'Juan Gómez',
  guardHistory: { days: 30, records: 120, graveFlags: 4, invalidatedRecords: 1 },
  records: [
    record,
    { ...record, id: 'r2', checkpointName: 'Galpón', distanceMeters: 5, flags: [] },
  ],
  decisions: [],
};
const item = (id: string, round: string) => ({
  id,
  status: 'in_review',
  severityLevel: 'grave',
  startsAt: detail.startsAt,
  endsAt: detail.endsAt,
  inReviewSince: detail.inReviewSince,
  windowIndex: 0,
  recordedCount: 2,
  expectedCount: 2,
  overdue: true,
  shift: { id: 's1', site: { id: 'p1', name: 'Depósito' } },
  round: { name: round },
  guardName: 'Juan Gómez',
  flags: { grave: 1, media: 0, leve: 0, types: ['simulated_location'] },
  resolution: null,
});
const queue = {
  timezone: 'UTC',
  count: 2,
  overdue: 2,
  resolvedLastDay: 0,
  total: 2,
  items: [item('w1', 'Perimetral'), item('w2', 'Interna')],
};

function renderPage(id?: string, window: object = detail, bandeja: object = queue) {
  routeId = id;
  // Pasa por el esquema real, como apiGet: valida los datos de prueba y convierte las fechas.
  jest.mocked(apiGet).mockImplementation((url, schema) => {
    const body = url.startsWith('/ventanas-ronda/en-revision')
      ? bandeja
      : url.startsWith('/predios')
        ? [{ id: 'p1', name: 'Depósito' }]
        : window;
    return Promise.resolve(schema.parse(body) as never);
  });
  return renderWithQueryClient(<ReviewPage />);
}

it('abre la primera ventana con el vigilador, la evidencia y los antecedentes', async () => {
  renderPage();
  expect(await screen.findByRole('heading', { name: 'Perimetral · ventana 1' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Pendientes (2)' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  // La lectura marcada trae su evidencia; la limpia va resumida aparte.
  const flagged = screen.getByRole('region', { name: 'Lecturas a decidir (1)' });
  expect(within(flagged).getByText('Ubicación simulada')).toBeVisible();
  expect(within(flagged).getByText('445 m del punto')).toBeVisible();
  expect(within(flagged).getByText('radio 30 m')).toBeVisible();
  expect(screen.getByRole('region', { name: 'Sin marcas (1)' })).toHaveTextContent('Galpón');
  expect(screen.getByText(/en 120 lecturas/)).toBeVisible();
  expect(screen.getAllByText('Juan Gómez').length).toBeGreaterThan(0);
});

it('distingue la falta de señal GPS de una posición imprecisa', async () => {
  const unverifiable = (reason: string) => ({
    type: 'location_unverifiable',
    severity: 'leve',
    reason,
    details: null,
  });
  renderPage('w1', {
    ...detail,
    records: [
      {
        ...record,
        accuracyMeters: null,
        distanceMeters: null,
        flags: [unverifiable('no_gps_fix')],
      },
      { ...record, id: 'r2', accuracyMeters: 150, flags: [unverifiable('low_accuracy')] },
    ],
  });
  expect(await screen.findByText('Sin señal GPS')).toBeVisible();
  expect(screen.getByText('Sin coordenadas en la lectura')).toBeVisible();
  expect(screen.getByText('GPS impreciso')).toBeVisible();
  expect(screen.getByText('precisión ± 150 m')).toBeVisible();
});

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

it('muestra cuánto se movió el reloj y las lecturas en el mismo instante', async () => {
  const clocks = {
    ...detail,
    records: [
      {
        ...record,
        flags: [
          {
            type: 'time_altered',
            severity: 'grave',
            reason: 'device_offset_changed',
            details: { deviceOffsetMs: 0, referenceOffsetMs: 3_600_000 },
          },
          {
            type: 'impossible_time',
            severity: 'grave',
            reason: 'speed_exceeded',
            details: { timeDeltaSeconds: 0, distanceMeters: 300 },
          },
        ],
      },
    ],
  };
  renderPage('w1', clocks);
  expect(await screen.findByText('reloj movido 1 h')).toBeVisible();
  expect(screen.getByText('en el mismo instante que el punto anterior')).toBeVisible();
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
const withFlags = (id: string, flags: object[], extra: object = {}) => ({
  ...record,
  id,
  checkpointName: `Punto ${id}`,
  flags,
  ...extra,
});
const cardOf = (number: number) => {
  const card = screen.getByLabelText(`Punto ${String(number)}`).closest('li');
  if (!card) throw new Error(`Falta la tarjeta del punto ${String(number)}`);
  return card;
};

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
  expect(grave).toHaveClass('border-l-danger');

  const media = screen.getByRole('button', { name: /Interna · Ventana 1/ });
  expect(media).toHaveClass('border-l-warning');
  // Un tipo que la API no conoce se muestra con su nombre técnico y sin "más de 24 h".
  expect(within(media).getByText('tipo_nuevo')).toBeVisible();
  expect(within(media).getByText('Sin vigilador')).toBeVisible();
  expect(within(media).queryByText(/más de 24 h/)).not.toBeInTheDocument();

  const none = screen.getByRole('button', { name: /Garita · Ventana 1/ });
  expect(none).toHaveClass('border-l-transparent');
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

it('una ventana sin lecturas marcadas se puede validar', async () => {
  renderPage('w1', {
    ...detail,
    records: [withFlags('r1', []), withFlags('r2', [])],
  });
  expect(
    await screen.findByText('No quedan lecturas con marcas: la ronda se puede validar.'),
  ).toBeVisible();
  expect(screen.getByRole('region', { name: 'Sin marcas (2)' })).toBeVisible();
});

it('una ventana resuelta sin marcas dice que ninguna lectura tiene marcas y muestra la última decisión', async () => {
  renderPage('w1', {
    ...detail,
    status: 'complete',
    records: [withFlags('r1', [])],
    decisions: [
      {
        id: 'd1',
        kind: 'validate',
        checkpointRecordId: null,
        comment: 'Recorrido verificado',
        decidedAt: '2026-01-02T10:00:00Z',
        decidedBy: 'Ana Paz',
      },
    ],
  });
  expect(await screen.findByText('Ninguna lectura de esta ventana tiene marcas.')).toBeVisible();
  expect(screen.getByText(/validada por Ana Paz/)).toBeVisible();
  expect(screen.getByText('Completa')).toBeVisible();
});

it('muestra el estado tal como lo manda la API si no tiene etiqueta', async () => {
  renderPage('w1', { ...detail, status: 'nuevo_estado' });
  expect(await screen.findByText('nuevo_estado')).toBeVisible();
});

it('sin vigilador, sin antecedentes ni hora de revisión lo dice con rayas y textos neutros', async () => {
  renderPage('w1', { ...detail, guardName: null, inReviewSince: null, guardHistory: null });
  expect(await screen.findByText('Sin vigilador', { selector: 'span' })).toBeVisible();
  expect(screen.getByText('Sin vigilador asignado')).toBeVisible();
  expect(screen.getByText('Antecedentes del vigilador (30 días)')).toBeVisible();
  expect(screen.getByText('En revisión hace').parentElement).toHaveTextContent('—');
});

it('explica cada marca con sus datos: distancia, intervalo, velocidad, reloj y NFC', async () => {
  renderPage('w1', {
    ...detail,
    records: [
      withFlags('a', [
        {
          type: 'impossible_time',
          severity: 'grave',
          reason: 'speed_exceeded',
          details: { timeDeltaSeconds: 45, distanceMeters: 1500, maxSpeedKmh: 120 },
        },
      ]),
      withFlags('b', [
        {
          type: 'impossible_time',
          severity: 'grave',
          reason: 'speed_exceeded',
          details: { timeDeltaSeconds: 260 },
        },
      ]),
      withFlags('c', [
        {
          type: 'impossible_time',
          severity: 'grave',
          reason: 'speed_exceeded',
          details: { timeDeltaSeconds: 90_000 },
        },
      ]),
      withFlags('d', [{ type: 'impossible_time', severity: 'grave', reason: null, details: {} }]),
      withFlags('e', [
        {
          type: 'time_altered',
          severity: 'grave',
          reason: 'trusted_time_in_future',
          details: null,
        },
      ]),
      withFlags('f', [
        {
          type: 'time_altered',
          severity: 'grave',
          reason: 'device_offset_changed',
          details: { deviceOffsetMs: 3_600_000 },
        },
      ]),
      withFlags('g', [
        { type: 'time_altered', severity: 'grave', reason: 'device_offset_changed', details: null },
      ]),
      withFlags('h', [
        {
          type: 'time_altered',
          severity: 'grave',
          reason: 'device_offset_changed',
          details: { deviceOffsetMs: 0, referenceOffsetMs: 0 },
        },
      ]),
      withFlags('i', [
        {
          type: 'qr_on_tagged_point',
          severity: 'media',
          reason: null,
          details: { phoneNfc: 'on' },
        },
      ]),
      withFlags('j', [
        { type: 'qr_on_tagged_point', severity: 'media', reason: null, details: {} },
      ]),
      withFlags(
        'k',
        [
          {
            type: 'out_of_range',
            severity: 'media',
            reason: null,
            details: { distanceMeters: 1500, toleranceRadiusMeters: 50 },
          },
        ],
        { accuracyMeters: null },
      ),
      withFlags('l', [{ type: 'tipo_nuevo', severity: 'media', reason: null, details: null }]),
    ],
  });
  expect(await screen.findByText('45 s desde el punto anterior')).toBeVisible();
  expect(cardOf(1)).toHaveTextContent('a 1,5 km');
  expect(cardOf(1)).toHaveTextContent('máximo 120 km/h');
  expect(cardOf(2)).toHaveTextContent('4 min 20 s desde el punto anterior');
  expect(cardOf(3)).toHaveTextContent('1 d 1 h desde el punto anterior');
  // Sin intervalo ni distancia no hay datos que mostrar: solo el nombre de la marca.
  expect(cardOf(4)).toHaveTextContent('Tiempo imposible');
  expect(cardOf(4)).not.toHaveTextContent('desde el punto anterior');
  expect(cardOf(5)).toHaveTextContent('Hora adelantada respecto del servidor');
  expect(cardOf(6)).toHaveTextContent('reloj movido 1 h');
  expect(cardOf(7)).not.toHaveTextContent('reloj movido');
  expect(cardOf(8)).not.toHaveTextContent('reloj movido');
  expect(cardOf(9)).toHaveTextContent('Leído por QR con el NFC encendido');
  expect(cardOf(10)).toHaveTextContent('Leído por QR');
  expect(cardOf(10)).not.toHaveTextContent('NFC encendido');
  // Sin precisión del GPS en la lectura no se inventa un margen.
  expect(cardOf(11)).toHaveTextContent('1,5 km del punto');
  expect(cardOf(11)).toHaveTextContent('radio 50 m');
  expect(cardOf(11)).not.toHaveTextContent('precisión');
  // Un tipo nuevo de la API se muestra tal cual, sin datos inventados.
  expect(within(cardOf(12)).getByText('tipo_nuevo')).toBeVisible();
});

it('si la ventana no carga, avisa y reintenta', async () => {
  let fails = 1;
  jest.mocked(apiGet).mockImplementation((url, schema) => {
    if (url.startsWith('/ventanas-ronda/w1') && fails > 0) {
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
  routeId = 'w1';
  renderWithQueryClient(<ReviewPage />);
  expect(await screen.findByText(/No pudimos cargar la ventana/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Reintentar' }));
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
  const user = userEvent.setup();
  renderPage();
  await user.click(await screen.findByRole('button', { name: 'Resueltas' }));
  await waitFor(() => {
    expect(apiGet).toHaveBeenCalledWith(
      expect.stringContaining('estado=resueltas'),
      expect.anything(),
    );
  });
  await user.click(screen.getByRole('button', { name: /^Pendientes/ }));
  expect(window.location.search).toBe('');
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
  await user.click(within(nav).getByRole('button', { name: 'Página 1' }));
  expect(window.location.search).toBe('');
});

it('una página que ya no existe vuelve a la última que tiene ventanas', async () => {
  window.history.replaceState({}, '', '/revision?pagina=5');
  renderPage(undefined, detail, { ...queue, total: 25 });
  await waitFor(() => {
    expect(window.location.search).toBe('?pagina=3');
  });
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

it('cancelar después de un guardado parcial cierra el diálogo y refresca la ventana', async () => {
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
  await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
  await waitFor(() => {
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  expect(apiPost).toHaveBeenCalledTimes(2);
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
