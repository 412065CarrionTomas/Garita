import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { apiGet } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import { SmsInboundPage } from './sms-inbound-page';

jest.mock('@/lib/api-client', () => ({ apiGet: jest.fn() }));

const resumen = { valid: 3, unverified: 1, unknown: 2 };
const sms = {
  id: 'sms-1',
  result: 'valid' as const,
  fromOriginal: '+5493511234567',
  fromNormalized: '+5493511234567',
  text: 'Todo bien',
  gatewayReceivedAt: '2035-01-01T12:00:00Z',
  receivedAt: '2035-01-01T12:00:01Z',
  alertId: null,
  sender: null,
};

function page(items: unknown[], total = items.length, pagina = 1) {
  return { items, total, page: pagina, pageSize: 10, resumen };
}

function renderSms() {
  return renderWithQueryClient(
    <MemoryRouter>
      <SmsInboundPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('SmsInboundPage, mensajes y paginado', () => {
  it('si no se pueden cargar los SMS, avisa y reintenta', async () => {
    jest.mocked(apiGet).mockRejectedValueOnce(new Error('caído'));
    renderSms();
    expect(await screen.findByText('No se pudieron cargar los SMS.')).toBeInTheDocument();
    jest.mocked(apiGet).mockResolvedValue(page([sms]));
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Todo bien')).toBeInTheDocument();
  });

  it('muestra los vigiladores, predios y la pasarela solo cuando tardó más de un minuto', async () => {
    jest.mocked(apiGet).mockResolvedValue(
      page([
        { ...sms, id: 'a', text: 'Sin remitente', sender: null },
        {
          ...sms,
          id: 'b',
          text: 'Sin nombre',
          result: 'unknown',
          sender: { guardName: null, siteName: 'Predio Norte' },
        },
        {
          ...sms,
          id: 'c',
          text: 'Con demora',
          result: 'unverified',
          receivedAt: '2035-01-01T12:05:00Z',
          sender: { guardName: 'Bruno Paz', siteName: null },
        },
      ]),
    );
    renderSms();
    expect(await screen.findByText('Con demora')).toBeInTheDocument();
    // Columnas: recibido, origen, vigilador, predio, mensaje, estado.
    const rows = screen.getAllByRole('row').map((row) => within(row).queryAllByRole('cell'));
    expect(rows[1]?.[2]).toHaveTextContent('—');
    expect(rows[1]?.[3]).toHaveTextContent('—');
    expect(rows[2]?.[2]).toHaveTextContent('Sin vigilador');
    expect(rows[2]?.[3]).toHaveTextContent('Predio Norte');
    expect(rows[3]?.[2]).toHaveTextContent('Bruno Paz');
    expect(rows[3]?.[3]).toHaveTextContent('—');
    expect(screen.getByText('Válido')).toBeInTheDocument();
    expect(screen.getByText('No verificado')).toBeInTheDocument();
    expect(screen.getByText('Desconocido')).toBeInTheDocument();
    expect(screen.getAllByText(/Pasarela:/)).toHaveLength(1);
  });

  it('ordenar por una columna pide la lista con ese orden', async () => {
    jest.mocked(apiGet).mockResolvedValue(page([sms]));
    renderSms();
    await screen.findByText('Todo bien');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Origen/ }));
    await waitFor(() => {
      expect(apiGet).toHaveBeenLastCalledWith(
        expect.stringContaining('orden=origen'),
        expect.anything(),
      );
    });
  });

  it('cambiar el tamaño de página vuelve a la primera', async () => {
    jest.mocked(apiGet).mockResolvedValue(page([sms], 30));
    renderSms();
    await screen.findByText('Todo bien');
    fireEvent.change(screen.getByRole('combobox', { name: 'Por página' }), {
      target: { value: '50' },
    });
    await waitFor(() => {
      expect(apiGet).toHaveBeenLastCalledWith(
        expect.stringContaining('pagina=1&porPagina=50'),
        expect.anything(),
      );
    });
  });

  it('si la última página queda sin resultados, vuelve a la última que tiene alguno', async () => {
    jest
      .mocked(apiGet)
      .mockImplementation((path) =>
        Promise.resolve(path.includes('pagina=3') ? page([], 5, 3) : page([sms], 30)),
      );
    renderSms();
    await screen.findByText('Todo bien');
    fireEvent.click(screen.getByRole('button', { name: 'Página 3' }));
    await waitFor(() => {
      expect(apiGet).toHaveBeenLastCalledWith(
        expect.stringContaining('pagina=1'),
        expect.anything(),
      );
    });
  });

  it('limpiar los filtros quita el estado y la búsqueda', async () => {
    jest.mocked(apiGet).mockResolvedValue(page([sms]));
    renderSms();
    await screen.findByText('Todo bien');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Desconocidos/ }));
    await user.type(screen.getByRole('searchbox', { name: 'Buscar SMS' }), 'ayuda');
    await user.click(screen.getByRole('button', { name: 'Limpiar filtros' }));
    await waitFor(() => {
      expect(apiGet).toHaveBeenLastCalledWith(
        '/sms-recibidos?pagina=1&porPagina=10&orden=recibido&sentido=desc',
        expect.anything(),
      );
    });
    expect(screen.getByRole('searchbox', { name: 'Buscar SMS' })).toHaveValue('');
  });
});
