import { fireEvent, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import type * as RouterModule from 'react-router';
import type { panicAlertDetailSchema } from '@garita/shared';
import type { z } from 'zod';
import { apiGet } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import { PanicDetailPage } from './panic-detail-page';

jest.mock('@/lib/api-client', () => ({ apiGet: jest.fn(), apiPost: jest.fn() }));
jest.mock('@/features/mapa/site-location-map', () => ({
  ClientSitesMap: () => <p>Mapa de la alerta</p>,
}));
jest.mock('react-router', () => ({
  ...jest.requireActual<typeof RouterModule>('react-router'),
  useParams: () => ({ id: '019cbfe6-bdb0-7000-8000-123456789012' }),
}));

type PanicDetail = z.infer<typeof panicAlertDetailSchema>;

const base: PanicDetail = {
  id: '019cbfe6-bdb0-7000-8000-123456789012',
  status: 'active',
  channel: 'sms',
  triggeredAt: '2026-10-13T06:10:00.000Z',
  receivedAt: '2026-10-13T06:10:05.000Z',
  confirmedAt: null,
  confirmedBy: null,
  escalatedAt: null,
  resolvedAt: null,
  resolvedBy: null,
  outcome: null,
  resolutionComment: null,
  site: { id: 'site', name: 'Depósito Ruta 9' },
  guard: { name: 'Pedro Díaz', phone: '+5493511234567' },
  timezone: 'America/Argentina/Buenos_Aires',
  authenticated: true,
  phoneMismatch: false,
  latitude: -31.4,
  longitude: -64.2,
  accuracyMeters: 20,
  smsDeliveries: [],
};

function showAlert(overrides: Partial<PanicDetail>) {
  jest.mocked(apiGet).mockResolvedValue({ ...base, ...overrides });
  return renderWithQueryClient(
    <MemoryRouter>
      <PanicDetailPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  jest.resetAllMocks();
});

describe('PanicDetailPage, datos según el estado', () => {
  it('si la alerta no se puede leer, avisa y reintenta', async () => {
    jest.mocked(apiGet).mockRejectedValueOnce(new Error('sin permiso'));
    renderWithQueryClient(
      <MemoryRouter>
        <PanicDetailPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/No se pudo cargar la alerta/)).toBeInTheDocument();
    jest.mocked(apiGet).mockResolvedValueOnce({ ...base, status: 'resolved' });
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => {
      expect(screen.getByText('La alerta ya fue resuelta.')).toBeInTheDocument();
    });
  });

  it('una alerta por internet sin teléfono, sin escalar ni ubicación, lo dice tal cual', async () => {
    showAlert({
      channel: 'internet',
      guard: { name: 'Pedro Díaz', phone: null },
      latitude: null,
      longitude: null,
      accuracyMeters: null,
    });
    expect(await screen.findByText('Internet')).toBeInTheDocument();
    expect(screen.getByText('Sin teléfono registrado')).toBeInTheDocument();
    expect(screen.getByText('No')).toBeInTheDocument();
    expect(screen.getByText('No se registró ubicación.')).toBeInTheDocument();
    expect(
      screen.getByText('Primero confirmá la alerta para poder resolverla.'),
    ).toBeInTheDocument();
  });

  it('una alerta confirmada, escalada y resuelta muestra quién hizo cada paso', async () => {
    showAlert({
      status: 'resolved',
      escalatedAt: '2026-10-13T06:15:00.000Z',
      confirmedAt: '2026-10-13T06:12:00.000Z',
      confirmedBy: null,
      resolvedAt: '2026-10-13T06:40:00.000Z',
      resolvedBy: { id: 'u2', name: 'Lucía Paz' },
      outcome: 'false_alarm',
      resolutionComment: 'Era el portón',
      smsDeliveries: [
        {
          id: 'd1',
          userId: 'u1',
          reason: 'initial',
          status: 'accepted',
          createdAt: '2026-10-13T06:10:10.000Z',
        },
        {
          id: 'd2',
          userId: 'u2',
          reason: 'escalation',
          status: 'failed',
          createdAt: '2026-10-13T06:15:10.000Z',
        },
      ],
    });
    expect(await screen.findByText(/^Sí · /)).toBeInTheDocument();
    expect(screen.getByText(/^Usuario · /)).toBeInTheDocument();
    expect(screen.getByText(/^Lucía Paz · /)).toBeInTheDocument();
    expect(screen.getByText('Falsa alarma')).toBeInTheDocument();
    expect(screen.getByText('Era el portón')).toBeInTheDocument();
    expect(screen.getByText('La alerta ya fue resuelta.')).toBeInTheDocument();
    expect(screen.getByText(/^Inicial · /)).toBeInTheDocument();
    expect(screen.getByText(/^Escalamiento · /)).toBeInTheDocument();
  });

  it('una alerta confirmada se puede resolver aunque la haya confirmado otra persona', async () => {
    showAlert({
      status: 'confirmed',
      confirmedAt: '2026-10-13T06:12:00.000Z',
      confirmedBy: { id: 'u3', name: 'Ana' },
    });
    expect(await screen.findByText(/^Ana · /)).toBeInTheDocument();
    expect(
      screen.getByText('Podés resolverla aunque la haya confirmado otra persona.'),
    ).toBeInTheDocument();
  });

  it('sin envíos de SMS lo dice y sin precisión no la muestra', async () => {
    showAlert({ accuracyMeters: null });
    expect(await screen.findByText('Sin envíos registrados todavía.')).toBeInTheDocument();
    expect(screen.getByText(/Coordenadas: -31\.4, -64\.2/)).not.toHaveTextContent('Precisión');
  });
});
