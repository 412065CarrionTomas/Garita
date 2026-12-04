import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { apiGet, apiPost } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import {
  cardOf,
  detail,
  installRevisionApi,
  queue,
  record,
  withFlags,
} from '@/test/revision-fixtures';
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
  expect(await screen.findByText('Sin vigilador')).toBeVisible();
  expect(screen.getByText('Sin vigilador asignado')).toBeVisible();
  expect(screen.getByText('Antecedentes del vigilador (30 días)')).toBeVisible();
  expect(screen.getByText('En revisión hace').nextElementSibling).toHaveTextContent('—');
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

it('el intervalo entre marcas de tiempo se muestra en segundos, minutos o días', async () => {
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
    ],
  });
  expect(await screen.findByText('45 s desde el punto anterior')).toBeVisible();
  expect(cardOf('Punto a')).toHaveTextContent('a 1,5 km');
  expect(cardOf('Punto a')).toHaveTextContent('máximo 120 km/h');
  expect(cardOf('Punto b')).toHaveTextContent('4 min 20 s desde el punto anterior');
  expect(cardOf('Punto c')).toHaveTextContent('1 d 1 h desde el punto anterior');
});

it('una marca de tiempo sin intervalo ni distancia solo muestra su nombre', async () => {
  renderPage('w1', {
    ...detail,
    records: [
      withFlags('d', [{ type: 'impossible_time', severity: 'grave', reason: null, details: {} }]),
    ],
  });
  expect(await screen.findByText('Punto d')).toBeVisible();
  expect(cardOf('Punto d')).toHaveTextContent('Tiempo imposible');
  expect(cardOf('Punto d')).not.toHaveTextContent('desde el punto anterior');
});

it('un reloj adelantado o movido se explica con su diferencia', async () => {
  renderPage('w1', {
    ...detail,
    records: [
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
    ],
  });
  expect(await screen.findByText('Punto e')).toBeVisible();
  expect(cardOf('Punto e')).toHaveTextContent('Hora adelantada respecto del servidor');
  expect(cardOf('Punto f')).toHaveTextContent('reloj movido 1 h');
  // Sin diferencia medida no se inventa cuánto se movió el reloj.
  expect(cardOf('Punto g')).not.toHaveTextContent('reloj movido');
  expect(cardOf('Punto h')).not.toHaveTextContent('reloj movido');
});

it('una lectura por QR dice si el NFC del celular estaba encendido', async () => {
  renderPage('w1', {
    ...detail,
    records: [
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
    ],
  });
  expect(await screen.findByText('Punto i')).toBeVisible();
  expect(cardOf('Punto i')).toHaveTextContent('Leído por QR con el NFC encendido');
  expect(cardOf('Punto j')).toHaveTextContent('Leído por QR');
  expect(cardOf('Punto j')).not.toHaveTextContent('NFC encendido');
});

it('la distancia al punto y el radio se muestran sin inventar la precisión del GPS', async () => {
  renderPage('w1', {
    ...detail,
    records: [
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
    ],
  });
  expect(await screen.findByText('Punto k')).toBeVisible();
  expect(cardOf('Punto k')).toHaveTextContent('1,5 km del punto');
  expect(cardOf('Punto k')).toHaveTextContent('radio 50 m');
  expect(cardOf('Punto k')).not.toHaveTextContent('precisión');
});

it('un tipo de marca que la API no conoce se muestra tal cual, sin datos inventados', async () => {
  renderPage('w1', {
    ...detail,
    records: [
      withFlags('l', [{ type: 'tipo_nuevo', severity: 'media', reason: null, details: null }]),
    ],
  });
  expect(await screen.findByText('Punto l')).toBeVisible();
  expect(within(cardOf('Punto l')).getByText('tipo_nuevo')).toBeVisible();
});
