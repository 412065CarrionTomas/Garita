import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import type { smsInboundListSchema } from '@garita/shared';
import type { z } from 'zod';
import { apiGet } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import { SmsInboundPage } from './sms-inbound-page';

jest.mock('@/lib/api-client', () => ({ apiGet: jest.fn() }));

type SmsInboundItem = z.infer<typeof smsInboundListSchema>['items'][number];

const resumen = { valid: 3, unverified: 1, unknown: 2 };
const sms: SmsInboundItem = {
  id: 'sms-1',
  provider: 'http',
  messageId: 'msg-1',
  result: 'valid',
  fromOriginal: '+5493511234567',
  fromNormalized: '+5493511234567',
  text: 'Todo bien',
  gatewayReceivedAt: '2035-01-01T12:00:00Z',
  receivedAt: '2035-01-01T12:00:01Z',
  alertId: null,
  shiftId: null,
  sender: null,
};

function page(items: SmsInboundItem[], total = items.length, pagina = 1) {
  return { items, total, page: pagina, pageSize: 10, resumen };
}

/** Celda de la columna `header` en la fila cuyo texto incluye `text`: no depende del orden de las columnas. */
function cellOf(text: string, header: string) {
  const headers = screen.getAllByRole('columnheader').map((cell) => cell.textContent);
  const row = screen.getByRole('row', { name: new RegExp(text) });
  return within(row).getAllByRole('cell')[headers.indexOf(header)];
}

function renderSms() {
  return renderWithQueryClient(
    <MemoryRouter>
      <SmsInboundPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  jest.resetAllMocks();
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
          sender: { guardName: 'Bruno Paz', siteName: 'Predio Sur' },
        },
      ]),
    );
    renderSms();
    expect(await screen.findByText('Con demora')).toBeInTheDocument();
    expect(cellOf('Sin remitente', 'Vigilador')).toHaveTextContent('—');
    expect(cellOf('Sin remitente', 'Predio')).toHaveTextContent('—');
    expect(cellOf('Sin nombre', 'Vigilador')).toHaveTextContent('Sin vigilador');
    expect(cellOf('Sin nombre', 'Predio')).toHaveTextContent('Predio Norte');
    expect(cellOf('Con demora', 'Vigilador')).toHaveTextContent('Bruno Paz');
    expect(cellOf('Con demora', 'Predio')).toHaveTextContent('Predio Sur');
    expect(screen.getByText('Válido')).toBeInTheDocument();
    expect(screen.getByText('No verificado')).toBeInTheDocument();
    expect(screen.getByText('Desconocido')).toBeInTheDocument();
    expect(screen.getAllByText(/Pasarela:/)).toHaveLength(1);
  });

  it('ordenar por una columna pide la lista con ese orden, y el tercer clic vuelve a lo más nuevo', async () => {
    jest.mocked(apiGet).mockResolvedValue(page([sms]));
    renderSms();
    await screen.findByText('Todo bien');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Origen/ }));
    await waitFor(() => {
      expect(apiGet).toHaveBeenLastCalledWith(
        expect.stringContaining('orden=origen&sentido=asc'),
        expect.anything(),
      );
    });
    await user.click(await screen.findByRole('button', { name: /Origen/ }));
    await waitFor(() => {
      expect(apiGet).toHaveBeenLastCalledWith(
        expect.stringContaining('orden=origen&sentido=desc'),
        expect.anything(),
      );
    });
    // Quitar el orden de la columna vuelve a lo más nuevo primero.
    await user.click(await screen.findByRole('button', { name: /Origen/ }));
    await waitFor(() => {
      expect(apiGet).toHaveBeenLastCalledWith(
        expect.stringContaining('orden=recibido&sentido=desc'),
        expect.anything(),
      );
    });
  });

  it('cambiar el tamaño de página vuelve a la primera', async () => {
    jest.mocked(apiGet).mockResolvedValue(page([sms], 30));
    renderSms();
    await screen.findByText('Todo bien');
    // Hay que estar en otra página para que el reset a la primera se note.
    fireEvent.click(screen.getByRole('button', { name: 'Página 2' }));
    await waitFor(() => {
      expect(apiGet).toHaveBeenLastCalledWith(
        expect.stringContaining('pagina=2&porPagina=10'),
        expect.anything(),
      );
    });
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
      expect(apiGet).toHaveBeenCalledWith(expect.stringContaining('pagina=3&'), expect.anything());
    });
    await waitFor(() => {
      expect(apiGet).toHaveBeenLastCalledWith(
        expect.stringContaining('pagina=1&'),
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
    // La búsqueda se aplica 300 ms después de tipear: hay que esperarla antes de limpiar.
    await waitFor(() => {
      expect(apiGet).toHaveBeenLastCalledWith(
        expect.stringContaining('pagina=1&porPagina=10&estado=unknown&buscar=ayuda'),
        expect.anything(),
      );
    });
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
