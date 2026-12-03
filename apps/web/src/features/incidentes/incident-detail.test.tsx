import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { IncidentDetail } from '@garita/shared';
import type * as ReactRouter from 'react-router';
import type * as ApiClient from '@/lib/api-client';
import { MemoryRouter } from 'react-router';
import { ApiError, apiGet, apiPost } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import { IncidentDetailPage } from './incident-detail';

jest.mock('@/lib/api-client', () => ({
  ...jest.requireActual<typeof ApiClient>('@/lib/api-client'),
  apiGet: jest.fn(),
  apiPost: jest.fn(),
}));
jest.mock('react-router', () => {
  const actual = jest.requireActual<typeof ReactRouter>('react-router');
  return { ...actual, useParams: () => ({ id: 'incident-1' }) };
});
// El mapa real necesita WebGL: el de la ficha solo importa que reciba la ubicación.
jest.mock('@/features/mapa/sites-map', () => ({
  SitesMap: ({ sites }: { sites: { name: string }[] }) => (
    <div data-testid="mapa">{sites[0]?.name}</div>
  ),
}));

const TZ = 'America/Argentina/Buenos_Aires';
const initialUrl = window.location.href;
const detail: IncidentDetail = {
  id: 'incident-1',
  type: 'intrusion',
  description: 'Portón forzado en lateral este',
  occurredAt: new Date('2026-10-21T02:00:00.000Z'),
  receivedAt: new Date('2026-10-21T02:01:00.000Z'),
  classificationStatus: 'internal',
  severity: 'high',
  followUpStatus: 'open',
  timezone: TZ,
  site: { id: 'site-1', name: 'Predio A' },
  guardName: 'Pedro Díaz',
  location: { latitude: -34.6, longitude: -58.4, accuracyMeters: 12.4 },
  photos: [],
  timeline: [],
  shiftContext: {
    shiftId: 'shift-1',
    startsAt: new Date('2026-10-21T00:00:00.000Z'),
    endsAt: new Date('2026-10-21T08:00:00.000Z'),
    roundName: null,
    lastCheckpoint: null,
  },
  relatedIncidents: [],
};

function mockDetail(overrides: Partial<IncidentDetail> = {}) {
  jest
    .mocked(apiGet)
    .mockImplementation((_path, schema) =>
      Promise.resolve(schema.parse({ ...detail, ...overrides })),
    );
}

function renderDetail() {
  window.history.pushState({}, '', '/incidentes/incident-1');
  return renderWithQueryClient(
    <MemoryRouter>
      <IncidentDetailPage />
    </MemoryRouter>,
  );
}

const originalResizeObserver = globalThis.ResizeObserver;

beforeEach(() => {
  // Reset (no solo clear): las colas *Once de un test no llegan al siguiente.
  jest.resetAllMocks();
  // La casilla de Radix mide su tamaño; jsdom no trae ResizeObserver.
  globalThis.ResizeObserver = jest.fn().mockImplementation(() => ({
    observe: jest.fn(),
    unobserve: jest.fn(),
    disconnect: jest.fn(),
  }));
});

afterEach(() => {
  globalThis.ResizeObserver = originalResizeObserver;
  window.history.replaceState({}, '', initialUrl);
});

describe('IncidentDetailPage', () => {
  it('si no carga, ofrece reintentar', async () => {
    jest.mocked(apiGet).mockRejectedValueOnce(new ApiError('caído', 500));
    renderDetail();
    expect(await screen.findByText('No se pudo cargar el incidente.')).toBeInTheDocument();
    mockDetail();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByRole('heading', { name: 'Intrusión', level: 1 })).toBeInTheDocument();
  });

  it('sin descripción, sin ubicación, sin ronda ni punto y sin otros incidentes lo dice', async () => {
    mockDetail({ description: null, location: null, followUpStatus: 'none' });
    renderDetail();
    expect(await screen.findByText('Sin descripción.')).toBeInTheDocument();
    expect(screen.getByText('El celular no registró la ubicación.')).toBeInTheDocument();
    expect(screen.getByText('Sin ronda asignada')).toBeInTheDocument();
    expect(screen.getByText('Ninguno antes del incidente')).toBeInTheDocument();
    expect(screen.getByText('Es el único del último mes.')).toBeInTheDocument();
    expect(screen.getByText('Todavía no hay decisiones ni acciones.')).toBeInTheDocument();
    // Sin seguimiento no hay sección de seguimiento ni su insignia.
    expect(screen.queryByText('Seguimiento')).not.toBeInTheDocument();
  });

  it('con ubicación muestra el mapa, las coordenadas con su precisión y los incidentes del predio', async () => {
    mockDetail({
      severity: null,
      relatedIncidents: [
        { id: 'incident-9', type: 'accident', occurredAt: new Date('2026-10-10T12:00:00.000Z') },
      ],
      shiftContext: {
        shiftId: 'shift-1',
        startsAt: new Date('2026-10-21T00:00:00.000Z'),
        endsAt: new Date('2026-10-21T08:00:00.000Z'),
        roundName: 'Perímetro',
        lastCheckpoint: { name: 'Portón norte', at: new Date('2026-10-21T01:40:00.000Z') },
      },
    });
    renderDetail();
    expect(await screen.findByTestId('mapa')).toHaveTextContent('Ubicación del incidente');
    expect(screen.getByText(/-34\.600000, -58\.400000 · precisión ±12 m/)).toBeInTheDocument();
    expect(screen.getByText('Perímetro')).toBeInTheDocument();
    expect(screen.getByText(/Portón norte/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Accidente/ })).toHaveAttribute(
      'href',
      '/incidentes/incident-9',
    );
    expect(screen.getByText('—', { selector: 'span' })).toBeInTheDocument();
  });

  it('una ubicación sin precisión solo muestra las coordenadas', async () => {
    mockDetail({ location: { latitude: -34.6, longitude: -58.4, accuracyMeters: null } });
    renderDetail();
    expect(await screen.findByText('-34.600000, -58.400000')).toBeInTheDocument();
  });

  it('la bitácora muestra clasificaciones, reclasificaciones y acciones con su texto', async () => {
    mockDetail({
      timeline: [
        {
          kind: 'classification',
          id: 'c1',
          at: new Date('2026-10-21T03:00:00.000Z'),
          author: 'Ana Gómez',
          classification: 'client_visible',
          severity: 'medium',
          requiresFollowUp: false,
          internalComment: 'Primera revisión',
          clientNote: 'Se avisó al cliente',
          reason: null,
        },
        {
          kind: 'classification',
          id: 'c2',
          at: new Date('2026-10-21T04:00:00.000Z'),
          author: 'Luis Pérez',
          classification: 'internal',
          severity: null,
          requiresFollowUp: false,
          internalComment: 'Falsa alarma',
          clientNote: null,
          reason: 'Error de carga',
        },
        {
          kind: 'note',
          id: 'n1',
          at: new Date('2026-10-21T05:00:00.000Z'),
          author: 'Ana Gómez',
          text: 'Cerco reparado',
        },
        {
          kind: 'close',
          id: 'x1',
          at: new Date('2026-10-21T06:00:00.000Z'),
          author: 'Ana Gómez',
          text: 'Listo',
        },
        {
          kind: 'reopen',
          id: 'r1',
          at: new Date('2026-10-21T07:00:00.000Z'),
          author: 'Ana Gómez',
          text: 'Volvió',
        },
      ],
    });
    renderDetail();
    expect(await screen.findByText('Clasificado')).toBeInTheDocument();
    expect(screen.getByText('Gravedad media')).toBeInTheDocument();
    expect(screen.getByText('Se avisó al cliente', { exact: false })).toBeInTheDocument();
    expect(screen.getByText('Reclasificado')).toBeInTheDocument();
    expect(screen.getByText('Error de carga', { exact: false })).toBeInTheDocument();
    expect(screen.getByText('Cerco reparado')).toBeInTheDocument();
    expect(screen.getByText('Seguimiento cerrado')).toBeInTheDocument();
    expect(screen.getByText('Seguimiento reabierto')).toBeInTheDocument();
  });

  it('con seguimiento abierto, un texto corto o largo se rechaza sin enviar', async () => {
    mockDetail();
    renderDetail();
    const field = await screen.findByLabelText('Registrar acción o cierre');
    fireEvent.change(field, { target: { value: 'ok' } });
    fireEvent.click(screen.getByRole('button', { name: 'Agregar acción' }));
    expect(screen.getByText('Escribí al menos 3 caracteres.')).toBeInTheDocument();
    expect(field).toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(field, { target: { value: 'x'.repeat(1001) } });
    fireEvent.click(screen.getByRole('button', { name: 'Agregar acción' }));
    expect(screen.getByText('El texto puede tener hasta 1000 caracteres.')).toBeInTheDocument();
    expect(apiPost).not.toHaveBeenCalled();
  });

  it('agregar una acción la envía y, si falla, avisa que no se guardó', async () => {
    mockDetail();
    jest.mocked(apiPost).mockRejectedValueOnce(new Error('red'));
    renderDetail();
    fireEvent.change(await screen.findByLabelText('Registrar acción o cierre'), {
      target: { value: 'Se revisó el cerco' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Agregar acción' }));
    await waitFor(() => {
      expect(apiPost).toHaveBeenCalledWith(
        '/incidentes/incident-1/seguimiento/acciones',
        { text: 'Se revisó el cerco' },
        expect.anything(),
        expect.anything(),
      );
    });
    expect(await screen.findByText('No se pudo guardar el seguimiento.')).toBeInTheDocument();
  });

  it('con seguimiento cerrado se reabre con un motivo', async () => {
    mockDetail({ followUpStatus: 'closed' });
    jest.mocked(apiPost).mockResolvedValue({ followUpStatus: 'open' });
    renderDetail();
    expect(await screen.findByText('Cerrado')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Motivo para reabrir'), {
      target: { value: 'Volvió a pasar' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Reabrir seguimiento' }));
    await waitFor(() => {
      expect(apiPost).toHaveBeenCalledWith(
        '/incidentes/incident-1/seguimiento/reabrir',
        { text: 'Volvió a pasar' },
        expect.anything(),
        expect.anything(),
      );
    });
  });

  it('Reclasificar abre el formulario con la decisión vigente y Escape lo cierra', async () => {
    mockDetail({
      classificationStatus: 'client_visible',
      timeline: [
        {
          kind: 'classification',
          id: 'c1',
          at: new Date('2026-10-21T03:00:00.000Z'),
          author: 'Ana Gómez',
          classification: 'client_visible',
          severity: 'high',
          requiresFollowUp: false,
          internalComment: 'Aviso',
          clientNote: 'Reforzamos la ronda',
          reason: null,
        },
      ],
    });
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Reclasificar' }));
    const dialog = await screen.findByRole('dialog', { name: 'Reclasificar incidente' });
    expect(within(dialog).getByRole('radio', { name: /Visible al cliente/ })).toBeChecked();
    expect(within(dialog).getByLabelText('Nota para el cliente (opcional)')).toHaveValue(
      'Reforzamos la ronda',
    );
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('un incidente pendiente se clasifica desde la ficha y al confirmar el diálogo se cierra', async () => {
    mockDetail({ classificationStatus: 'pending', severity: null, followUpStatus: 'none' });
    jest
      .mocked(apiPost)
      .mockResolvedValue({ classificationStatus: 'internal', decidedAt: '2026-10-21T03:00:00Z' });
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Clasificar' }));
    const dialog = await screen.findByRole('dialog', { name: 'Clasificar incidente' });
    expect(within(dialog).getByRole('radio', { name: /^Interno/ })).toBeChecked();
    // La gravedad por defecto es media: se elige otra para que el envío la muestre.
    fireEvent.click(within(dialog).getByLabelText('Alta'));
    fireEvent.change(within(dialog).getByLabelText('Comentario interno'), {
      target: { value: 'Revisado' },
    });
    fireEvent.submit(within(dialog).getByRole('form', { name: 'Clasificar incidente' }));
    await waitFor(() => {
      expect(apiPost).toHaveBeenCalledWith(
        '/incidentes/incident-1/clasificar',
        {
          classification: 'internal',
          severity: 'high',
          requiresFollowUp: false,
          internalComment: 'Revisado',
        },
        expect.anything(),
        expect.anything(),
      );
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });
});
