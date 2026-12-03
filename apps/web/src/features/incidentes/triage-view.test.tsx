import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { IncidentDetail, IncidentListItem } from '@garita/shared';
import type * as ApiClient from '@/lib/api-client';
import { MemoryRouter } from 'react-router';
import { ApiError, apiGet, apiPost } from '@/lib/api-client';
import { renderWithQueryClient } from '@/test/render';
import { TriageView } from './triage-view';

jest.mock('@/lib/api-client', () => ({
  ...jest.requireActual<typeof ApiClient>('@/lib/api-client'),
  apiGet: jest.fn(),
  apiPost: jest.fn(),
}));

const TZ = 'America/Argentina/Buenos_Aires';
const initialUrl = window.location.href;
// jsdom no trae scrollIntoView: se guarda el descriptor (ausente) para dejar el prototipo como estaba.
const scrollIntoViewDescriptor = Object.getOwnPropertyDescriptor(
  Element.prototype,
  'scrollIntoView',
);
const originalResizeObserver = globalThis.ResizeObserver;
const base: IncidentListItem = {
  id: 'base',
  type: 'intrusion',
  description: 'Portón forzado',
  occurredAt: new Date('2026-10-21T02:00:00.000Z'),
  createdAt: new Date('2026-10-21T02:00:00.000Z'),
  classificationStatus: 'pending',
  severity: null,
  followUpStatus: 'none',
  photoCount: 0,
  site: { id: 'site-1', name: 'Predio A' },
  guardName: 'Pedro Díaz',
  overdue: false,
  ageMs: 600_000,
};
const first: IncidentListItem = {
  ...base,
  id: 'inc-1',
  type: 'intrusion',
  overdue: true,
  ageMs: 27 * 3_600_000,
  photoCount: 2,
};
const second: IncidentListItem = { ...base, id: 'inc-2', type: 'accident' };
const detailOf = (id: string, type: IncidentListItem['type']): IncidentDetail => ({
  ...base,
  id,
  type,
  receivedAt: new Date('2026-10-21T02:01:00.000Z'),
  timezone: TZ,
  location: null,
  photos: [],
  timeline: [],
  shiftContext: {
    shiftId: 'shift-1',
    startsAt: new Date('2026-10-21T00:00:00.000Z'),
    endsAt: new Date('2026-10-21T08:00:00.000Z'),
    roundName: 'Perímetro',
    lastCheckpoint: { name: 'Portón norte', at: new Date('2026-10-21T01:40:00.000Z') },
  },
  relatedIncidents: [],
});

function mockApi(queue: IncidentListItem[] = [first, second]) {
  jest.mocked(apiGet).mockImplementation((path, schema) => {
    if (path === '/incidentes/cola')
      return Promise.resolve(schema.parse({ items: queue, timezone: TZ }));
    const id = path.split('/').at(-1) ?? '';
    const type = queue.find((item) => item.id === id)?.type ?? 'intrusion';
    return Promise.resolve(schema.parse(detailOf(id, type)));
  });
}

function renderQueue() {
  window.history.pushState({}, '', '/incidentes?vista=por-clasificar');
  return renderWithQueryClient(
    <MemoryRouter>
      <TriageView />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  // Reset (no solo clear): las colas *Once de un test no llegan al siguiente.
  jest.resetAllMocks();
  // jsdom no implementa el desplazamiento al elegir con las flechas.
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true,
    writable: true,
    value: jest.fn(),
  });
  // La casilla de Radix mide su tamaño; jsdom no trae ResizeObserver.
  globalThis.ResizeObserver = jest.fn().mockImplementation(() => ({
    observe: jest.fn(),
    unobserve: jest.fn(),
    disconnect: jest.fn(),
  }));
});

afterEach(() => {
  if (scrollIntoViewDescriptor) {
    Object.defineProperty(Element.prototype, 'scrollIntoView', scrollIntoViewDescriptor);
  } else {
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  }
  globalThis.ResizeObserver = originalResizeObserver;
  window.history.replaceState({}, '', initialUrl);
});

describe('TriageView', () => {
  it('sin incidentes pendientes muestra el estado vacío con su acceso', async () => {
    mockApi([]);
    renderQueue();
    expect(await screen.findByText('No hay incidentes por clasificar')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ver todos los incidentes' })).toHaveAttribute(
      'href',
      '/incidentes?vista=todos',
    );
  });

  it('si no carga la bandeja ofrece reintentar', async () => {
    jest.mocked(apiGet).mockRejectedValueOnce(new ApiError('caído', 500));
    renderQueue();
    expect(await screen.findByText('No se pudo cargar la bandeja.')).toBeInTheDocument();
    mockApi();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(
      await screen.findByRole('list', { name: 'Incidentes por clasificar' }),
    ).toBeInTheDocument();
  });

  it('si no carga la ficha ofrece reintentar y al reintentar la muestra', async () => {
    jest.mocked(apiGet).mockImplementation((path, schema) => {
      if (path === '/incidentes/cola')
        return Promise.resolve(schema.parse({ items: [first], timezone: TZ }));
      return Promise.reject(new ApiError('caído', 500));
    });
    renderQueue();
    expect(await screen.findByText('No se pudo cargar el incidente.')).toBeInTheDocument();
    // El servidor se recupera: el reintento trae la ficha.
    mockApi([first]);
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByRole('heading', { name: 'Intrusión', level: 2 })).toBeInTheDocument();
  });

  it('las flechas del teclado cambian de incidente y no actúan dentro de un campo', async () => {
    mockApi();
    renderQueue();
    await screen.findByRole('heading', { name: 'Intrusión', level: 2 });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    expect(await screen.findByRole('heading', { name: 'Accidente', level: 2 })).toBeInTheDocument();
    // En el último no hay más abajo: se queda ahí.
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    expect(screen.getByRole('heading', { name: 'Accidente', level: 2 })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'ArrowUp' });
    expect(screen.getByRole('heading', { name: 'Intrusión', level: 2 })).toBeInTheDocument();
    // Otras teclas no mueven la selección.
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(screen.getByRole('heading', { name: 'Intrusión', level: 2 })).toBeInTheDocument();
    // Con el formulario abierto, las flechas dentro de su campo no cambian el incidente.
    fireEvent.click(screen.getByRole('button', { name: 'Clasificar' }));
    fireEvent.keyDown(
      within(screen.getByRole('form', { name: 'Clasificar incidente' })).getByLabelText(
        'Comentario interno',
      ),
      { key: 'ArrowDown' },
    );
    expect(screen.getByRole('heading', { name: 'Intrusión', level: 2 })).toBeInTheDocument();
  });

  it('elegir otro de la lista muestra su ficha y el aviso de la lista sigue el orden', async () => {
    mockApi();
    renderQueue();
    await screen.findByRole('heading', { name: 'Intrusión', level: 2 });
    const list = screen.getByRole('list', { name: 'Incidentes por clasificar' });
    fireEvent.click(within(list).getByRole('button', { name: /Accidente/ }));
    expect(await screen.findByRole('heading', { name: 'Accidente', level: 2 })).toBeInTheDocument();
    expect(within(list).getByRole('button', { name: /Accidente/ })).toHaveAttribute(
      'aria-current',
      'true',
    );
  });

  it('Clasificar abre el formulario y Ocultar lo cierra', async () => {
    mockApi();
    renderQueue();
    fireEvent.click(await screen.findByRole('button', { name: 'Clasificar' }));
    expect(screen.getByRole('heading', { name: 'Clasificar' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Ocultar' }));
    expect(screen.queryByRole('heading', { name: 'Clasificar' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clasificar' })).toHaveFocus();
  });

  it('confirmar una clasificación avisa cómo quedó y el aviso se cierra', async () => {
    mockApi();
    jest.mocked(apiPost).mockResolvedValue({
      classificationStatus: 'client_visible',
      decidedAt: '2026-10-21T03:00:00Z',
    });
    renderQueue();
    fireEvent.click(await screen.findByRole('button', { name: 'Clasificar' }));
    const form = screen.getByRole('form', { name: 'Clasificar incidente' });
    fireEvent.click(within(form).getByRole('radio', { name: /Visible al cliente/ }));
    fireEvent.click(within(form).getByLabelText('Alta'));
    fireEvent.change(within(form).getByLabelText('Comentario interno'), {
      target: { value: 'Comentario válido' },
    });
    fireEvent.submit(form);
    expect(await screen.findByText(/Listo: Intrusión/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar aviso' }));
    expect(screen.queryByText(/Listo: Intrusión/)).not.toBeInTheDocument();
  });

  it('si otro ya lo clasificó, pasa al siguiente con aviso', async () => {
    mockApi();
    jest.mocked(apiPost).mockRejectedValue(new ApiError('Conflicto', 409));
    renderQueue();
    fireEvent.click(await screen.findByRole('button', { name: 'Clasificar' }));
    // Mientras tanto el otro lo sacó de la cola: al releerla solo queda el siguiente.
    mockApi([second]);
    const form = screen.getByRole('form', { name: 'Clasificar incidente' });
    fireEvent.change(within(form).getByLabelText('Comentario interno'), {
      target: { value: 'Comentario válido' },
    });
    fireEvent.submit(form);
    expect(
      await screen.findByText('Otra persona ya lo había clasificado; pasamos al siguiente.'),
    ).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Accidente', level: 2 })).toBeInTheDocument();
  });

  it('la paginación pasa de página y el primer incidente de la página nueva queda elegido', async () => {
    const many = Array.from({ length: 12 }, (_, i): IncidentListItem => ({
      ...base,
      id: `n-${String(i)}`,
      type: 'intrusion',
      ageMs: i * 60_000,
    }));
    mockApi(many);
    renderQueue();
    await screen.findByRole('list', { name: 'Incidentes por clasificar' });
    const pager = screen.getByRole('navigation');
    fireEvent.click(within(pager).getByRole('button', { name: 'Página 2' }));
    const list = screen.getByRole('list', { name: 'Incidentes por clasificar' });
    await waitFor(() => {
      expect(within(list).getAllByRole('button')).toHaveLength(2);
    });
    const buttons = within(list).getAllByRole('button');
    expect(buttons[0]).toHaveAttribute('aria-current', 'true');
    expect(buttons[1]).not.toHaveAttribute('aria-current');
  });

  it('con las flechas se pasa de página para mostrar el incidente elegido', async () => {
    const many = Array.from({ length: 12 }, (_, i): IncidentListItem => ({
      ...base,
      id: `n-${String(i)}`,
      type: 'intrusion',
      ageMs: i * 60_000,
    }));
    mockApi(many);
    renderQueue();
    await screen.findByRole('list', { name: 'Incidentes por clasificar' });
    for (let i = 0; i < 10; i += 1) fireEvent.keyDown(window, { key: 'ArrowDown' });
    await waitFor(() => {
      expect(
        within(screen.getByRole('list', { name: 'Incidentes por clasificar' })).getAllByRole(
          'button',
        ),
      ).toHaveLength(2);
    });
  });

  it('si el incidente elegido desaparece de la cola, pasa al que ocupaba su lugar', async () => {
    mockApi([first, second]);
    jest.mocked(apiPost).mockImplementation(() => {
      // Otro lo sacó de la cola mientras se clasificaba: la bandeja se vuelve a leer sin él.
      mockApi([second]);
      return Promise.resolve({
        classificationStatus: 'internal',
        decidedAt: '2026-10-21T03:00:00Z',
      });
    });
    renderQueue();
    fireEvent.click(await screen.findByRole('button', { name: 'Clasificar' }));
    const form = screen.getByRole('form', { name: 'Clasificar incidente' });
    fireEvent.change(within(form).getByLabelText('Comentario interno'), {
      target: { value: 'Comentario válido' },
    });
    fireEvent.submit(form);
    expect(await screen.findByRole('heading', { name: 'Accidente', level: 2 })).toBeInTheDocument();
  });
});
