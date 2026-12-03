import type { ReactNode } from 'react';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithQueryClient } from '@/test/render';
import { ApiError, apiDownload, apiGet, apiPatch, apiPost } from '@/lib/api-client';
import { useAuth } from '../auth/auth-context';
import { fetchStreetAddress } from '../mapa/photon';
import { CheckpointsPanel } from './checkpoints-panel';

jest.mock('../auth/auth-context', () => ({ useAuth: jest.fn() }));
// Sin red: la búsqueda de la dirección por coordenadas se simula.
jest.mock('../mapa/photon', () => ({
  ...jest.requireActual<object>('../mapa/photon'),
  fetchStreetAddress: jest.fn(() => Promise.resolve(null)),
}));
// Mapa caído: el formulario muestra la carga manual de coordenadas.
jest.mock('@/features/mapa/site-location-map', () => ({
  SiteMapLocation: ({ unavailable }: { unavailable: ReactNode }) => unavailable,
  // Muestra los N° del mapa: en el modo edición se pueden tocar igual que los de la tabla.
  ClientSitesMap: ({
    sites,
    onMove,
    onDrop,
    onHold,
  }: {
    sites: { id: string; label?: ReactNode }[];
    onMove: (id: string, latitude: number, longitude: number) => void;
    onDrop: (latitude: number, longitude: number) => void;
    onHold?: () => void;
  }) => (
    <>
      {sites.map((point) => (
        <span key={point.id}>
          {point.label}
          <button
            type="button"
            onClick={() => {
              onMove(point.id, -34.5, -58.5);
              onDrop(-34.5, -58.5);
            }}
          >
            Arrastrar {point.id}
          </button>
        </span>
      ))}
      <button type="button" onClick={() => onHold?.()}>
        Mantener el mapa
      </button>
    </>
  ),
}));
jest.mock('@/lib/api-client', () => ({
  apiGet: jest.fn(() => Promise.resolve([])),
  apiPost: jest.fn(() => Promise.resolve({ id: 'point-1' })),
  apiPatch: jest.fn(() => Promise.resolve({ id: 'point-1' })),
  apiDownload: jest.fn(() => Promise.resolve(new Blob())),
  ApiError: class ApiError extends Error {
    readonly status: number | undefined;
    readonly body: unknown;
    constructor(message: string, status?: number, body?: unknown) {
      super(message);
      this.status = status;
      this.body = body;
    }
  },
}));

const site = {
  id: 'site-1',
  name: 'Predio A',
  latitude: -34.6,
  longitude: -58.4,
  status: 'active' as const,
};

function setRole(role: 'admin' | 'supervisor') {
  jest.mocked(useAuth).mockReturnValue({
    user: { role },
    loading: false,
  } as ReturnType<typeof useAuth>);
}

/** Vuelve cada mock a su valor por defecto: sin colas `*Once` ni implementaciones del test anterior. */
function resetMocks() {
  jest.resetAllMocks();
  jest.mocked(apiGet).mockResolvedValue([]);
  jest.mocked(apiPost).mockResolvedValue({ id: 'point-1' });
  jest.mocked(apiPatch).mockResolvedValue({ id: 'point-1' });
  jest.mocked(apiDownload).mockResolvedValue(new Blob());
  jest.mocked(fetchStreetAddress).mockResolvedValue(null);
}

/** Reemplaza una propiedad global y devuelve la función que la deja como estaba (también si no existía). */
function replaceGlobal(target: object, key: string, value: unknown) {
  const previous = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, writable: true, value });
  return () => {
    if (previous) Object.defineProperty(target, key, previous);
    else Reflect.deleteProperty(target, key);
  };
}

let actions: HTMLDivElement | undefined;
/** Contenedor de acciones fuera del panel: se quita al terminar el test, aunque falle. */
function mountActions() {
  actions = document.createElement('div');
  document.body.append(actions);
  return actions;
}

beforeEach(() => {
  resetMocks();
  jest.spyOn(window, 'confirm').mockReturnValue(true);
});

afterEach(() => {
  actions?.remove();
  actions = undefined;
  jest.restoreAllMocks();
});

describe('CheckpointsPanel', () => {
  it.each(['light', 'dark'])(
    'conserva el alta colapsable y los tokens en tema %s',
    async (theme) => {
      setRole('admin');
      const user = userEvent.setup();
      const { container } = renderWithQueryClient(
        <div className={theme}>
          <CheckpointsPanel site={site} />
        </div>,
      );
      expect(screen.queryByLabelText('Nombre del punto')).not.toBeInTheDocument();
      await user.click(await screen.findByRole('button', { name: 'Agregar punto' }));
      expect(screen.getByLabelText('Nombre del punto')).toBeInTheDocument();
      // El panel va sobre la hoja de la pestaña: sin fondo propio, con el texto del token.
      expect(container.querySelector('[data-slot=card]')).toHaveClass(
        'bg-transparent',
        'text-card-foreground',
      );
      expect(container.innerHTML).not.toMatch(
        /(?:bg|text|border)-(?:white|black|red|amber|gray|slate|zinc|blue|green)(?:-|\b)|#[0-9a-f]{3,8}\b|rgb\(|oklch\(/i,
      );
    },
  );

  it('valida el radio de tolerancia fuera del rango permitido', async () => {
    setRole('admin');
    const user = userEvent.setup();
    renderWithQueryClient(<CheckpointsPanel site={site} />);
    await user.click(await screen.findByRole('button', { name: 'Agregar punto' }));
    await user.type(await screen.findByLabelText('Nombre del punto'), 'Portón');
    fireEvent.change(screen.getByLabelText('Radio de tolerancia (m)'), { target: { value: '5' } });
    const form = screen.getByRole('button', { name: 'Crear punto' }).closest('form');
    if (!form) throw new Error('No se encontró el formulario del punto');
    fireEvent.submit(form);
    expect(await screen.findByText(/entre 10 y 200 m/)).toBeInTheDocument();
    expect(apiPost).not.toHaveBeenCalled();
  });

  it('solicita confirmación accesible al recibir el código de ubicación lejana', async () => {
    setRole('admin');
    const post = jest.mocked(apiPost);
    post.mockRejectedValueOnce(
      new ApiError('conflicto', 409, { code: 'CHECKPOINT_LOCATION_REQUIRES_CONFIRMATION' }),
    );
    const user = userEvent.setup();
    renderWithQueryClient(<CheckpointsPanel site={site} />);
    await user.click(await screen.findByRole('button', { name: 'Agregar punto' }));
    await user.type(await screen.findByLabelText('Nombre del punto'), 'Torre');
    fireEvent.change(await screen.findByLabelText('Latitud'), { target: { value: '-34' } });
    fireEvent.change(screen.getByLabelText('Longitud'), { target: { value: '-58' } });
    await user.click(screen.getByRole('button', { name: 'Crear punto' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('más de 1 km del predio');
    await user.click(screen.getByRole('button', { name: 'Confirmar ubicación' }));
    await waitFor(() => {
      expect(post).toHaveBeenCalledTimes(2);
    });
    expect(post.mock.calls[1]?.[1]).toMatchObject({ confirmFarLocation: true });
  });

  it('muestra la ronda que bloquea la baja', async () => {
    setRole('admin');
    jest.mocked(apiGet).mockResolvedValueOnce([
      {
        id: 'point-1',
        siteId: site.id,
        name: 'Portón',
        latitude: -34.6,
        longitude: -58.4,
        toleranceRadiusMeters: 30,
        stickerLocation: null,
        isIndoor: false,
        qrVersion: 1,
        status: 'active',
      },
    ] as never);
    jest.mocked(apiPost).mockRejectedValueOnce(
      new ApiError('conflicto', 409, {
        code: 'CHECKPOINT_IN_ACTIVE_ROUNDS',
        rounds: [{ id: 'round-1', name: 'Perimetral' }],
      }),
    );
    const user = userEvent.setup();
    renderWithQueryClient(<CheckpointsPanel site={site} />);
    await user.click(await screen.findByRole('button', { name: 'Más acciones de Portón' }));
    await user.click(screen.getByRole('menuitem', { name: 'Dar de baja' }));
    await user.click(screen.getByRole('button', { name: 'Confirmar baja' }));
    expect(
      await screen.findByText('No se puede dar de baja: está incluida en Perimetral.'),
    ).toBeInTheDocument();
  });

  it('pide confirmación antes de regenerar un QR impreso', async () => {
    setRole('admin');
    jest.mocked(apiGet).mockResolvedValueOnce([
      {
        id: 'point-1',
        siteId: site.id,
        name: 'Portón',
        latitude: -34.6,
        longitude: -58.4,
        toleranceRadiusMeters: 30,
        stickerLocation: null,
        isIndoor: false,
        qrVersion: 1,
        status: 'active',
      },
    ] as never);
    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(false);
    const user = userEvent.setup();
    renderWithQueryClient(<CheckpointsPanel site={site} />);
    await user.click(await screen.findByRole('button', { name: 'Más acciones de Portón' }));
    await user.click(screen.getByRole('menuitem', { name: 'Regenerar QR' }));
    expect(confirmSpy).toHaveBeenCalledWith(expect.stringContaining('dejará de ser válido'));
    expect(apiPost).not.toHaveBeenCalled();
  });

  it('mantiene el supervisor en solo lectura', async () => {
    setRole('supervisor');
    renderWithQueryClient(<CheckpointsPanel site={site} />);
    expect(await screen.findByText('Puntos de control')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Crear punto' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Descargar stickers de todos' }),
    ).not.toBeInTheDocument();
  });
});

it('no ofrece imprimir una lista vacia y cierra el alta al guardar', async () => {
  setRole('admin');
  jest.mocked(apiGet).mockResolvedValue([] as never);
  const user = userEvent.setup();
  renderWithQueryClient(<CheckpointsPanel site={site} />);
  await waitFor(() => {
    expect(screen.queryByText('Cargando puntos…')).not.toBeInTheDocument();
  });
  expect(
    screen.queryByRole('button', { name: 'Descargar stickers de todos' }),
  ).not.toBeInTheDocument();
  await user.click(await screen.findByRole('button', { name: 'Agregar punto' }));
  await user.type(await screen.findByLabelText('Nombre del punto'), 'Nuevo punto');
  await user.click(screen.getByRole('button', { name: 'Crear punto' }));
  await screen.findByText('Punto guardado.');
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Agregar punto' }));
  expect(screen.getByLabelText('Nombre del punto')).toHaveValue('');
  expect(screen.getByLabelText('Radio de tolerancia (m)')).toHaveValue(30);
});
it('cancelar la edición cierra el modal y deja el alta vacía y regenerar QR refresca puntos', async () => {
  setRole('admin');
  jest.mocked(apiGet).mockResolvedValue([
    {
      id: 'p',
      siteId: site.id,
      name: 'Porton',
      latitude: -34.6,
      longitude: -58.4,
      toleranceRadiusMeters: 100,
      stickerLocation: 'Pared',
      isIndoor: true,
      qrVersion: 1,
      status: 'active',
    },
  ] as never);
  const user = userEvent.setup();
  renderWithQueryClient(<CheckpointsPanel site={site} />);
  await user.click(await screen.findByRole('button', { name: 'Más acciones de Porton' }));
  await user.click(screen.getByRole('menuitem', { name: 'Editar' }));
  expect(screen.getByRole('dialog', { name: 'Editar punto' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Cancelar' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Agregar punto' }));
  expect(screen.getByRole('dialog', { name: 'Nuevo punto' })).toBeInTheDocument();
  expect(screen.getByLabelText('Nombre del punto')).toHaveValue('');
  expect(screen.getByLabelText('Radio de tolerancia (m)')).toHaveValue(30);
  expect(screen.getByLabelText('Descripción de ubicación del sticker (opcional)')).toHaveValue('');
  expect(screen.getByLabelText('Punto interior')).not.toBeChecked();
  await user.click(screen.getByRole('button', { name: 'Cancelar' }));
  const reads = jest.mocked(apiGet).mock.calls.length;
  await user.click(screen.getByRole('button', { name: 'Más acciones de Porton' }));
  await user.click(screen.getByRole('menuitem', { name: 'Regenerar QR' }));
  await screen.findByText('QR regenerado. Imprimí un sticker nuevo.');
  expect(jest.mocked(apiGet).mock.calls.length).toBeGreaterThan(reads);
});

it('renumera en el modo edición y guarda todo junto recién con Guardar', async () => {
  setRole('admin');
  const point = (id: string, name: string) => ({
    id,
    siteId: site.id,
    name,
    latitude: -34.6,
    longitude: -58.4,
    toleranceRadiusMeters: 30,
    stickerLocation: null,
    isIndoor: false,
    qrVersion: 1,
    status: 'active',
  });
  jest
    .mocked(apiGet)
    .mockResolvedValue([point('a', 'Alfa'), point('b', 'Beta'), point('c', 'Gama')]);
  const user = userEvent.setup();
  renderWithQueryClient(<CheckpointsPanel site={site} actions={mountActions()} />);
  await user.click(await screen.findByRole('button', { name: 'Mantené un pin para editar' }));
  // El de la tabla (el otro es el del mapa): se abre un solo campo y no se cierra solo.
  const [inTable] = screen.getAllByRole('button', { name: 'Cambiar el número de Gama (ahora 3)' });
  if (!inTable) throw new Error('Falta el N° de Gama');
  await user.click(inTable);
  expect(screen.getAllByLabelText('Nuevo número de Gama')).toHaveLength(1);
  await user.clear(screen.getByLabelText('Nuevo número de Gama'));
  await user.type(screen.getByLabelText('Nuevo número de Gama'), '1{Enter}');
  expect(apiPatch).not.toHaveBeenCalled();
  expect(screen.getAllByRole('row').map((row) => row.textContent)).toEqual([
    expect.stringContaining('Punto') as unknown,
    expect.stringMatching(/^1Gama/) as unknown,
    expect.stringMatching(/^2Alfa/) as unknown,
    expect.stringMatching(/^3Beta/) as unknown,
  ]);
  await user.click(screen.getByRole('button', { name: 'Guardar' }));
  expect(apiPatch).toHaveBeenCalledWith(
    '/predios/site-1/puntos/orden',
    {
      puntos: ['c', 'a', 'b'].map((id) => ({ id, latitude: -34.6, longitude: -58.4 })),
      confirmFarLocation: false,
    },
    expect.anything(),
    expect.anything(),
  );
});

it('en un predio inactivo solo deja descargar el sticker', async () => {
  setRole('admin');
  jest.mocked(apiGet).mockResolvedValue([
    {
      id: 'a',
      siteId: site.id,
      name: 'Alfa',
      latitude: -34.6,
      longitude: -58.4,
      toleranceRadiusMeters: 30,
      stickerLocation: null,
      isIndoor: false,
      qrVersion: 1,
      status: 'active',
    },
  ]);
  const user = userEvent.setup();
  renderWithQueryClient(<CheckpointsPanel site={{ ...site, status: 'inactive' as const }} />);
  await user.click(await screen.findByRole('button', { name: 'Más acciones de Alfa' }));
  expect(await screen.findByRole('menuitem', { name: 'Descargar sticker' })).toBeInTheDocument();
  expect(screen.queryByRole('menuitem', { name: 'Editar' })).not.toBeInTheDocument();
  expect(screen.queryByRole('menuitem', { name: 'Dar de baja' })).not.toBeInTheDocument();
});

it('muestra la dirección o, sin calle, las coordenadas, con tipo y rondas de cada punto', async () => {
  setRole('admin');
  const point = {
    siteId: site.id,
    toleranceRadiusMeters: 30,
    stickerLocation: null,
    isIndoor: false,
    qrVersion: 1,
    status: 'active',
  };
  jest.mocked(apiGet).mockResolvedValue([
    {
      ...point,
      id: 'a',
      name: 'Portón',
      latitude: -34.6,
      longitude: -58.4,
      address: 'Av. Colón 1200',
      tagType: 'nfc_secure',
      roundsCount: 3,
    },
    {
      ...point,
      id: 'b',
      name: 'Cerco',
      latitude: -34.61234,
      longitude: -58.4,
      address: null,
      tagType: 'qr',
      roundsCount: 0,
    },
  ] as never);
  renderWithQueryClient(<CheckpointsPanel site={site} />);
  const table = await screen.findByRole('table', { name: 'Puntos de control de Predio A' });
  const [, first, second] = within(table).getAllByRole('row');
  expect(first).toHaveTextContent(/Portón.*Av\. Colón 1200.*NFC seguro.*3.*30 m/);
  expect(second).toHaveTextContent(/Cerco.*-34\.61234, -58\.40000.*QR.*0.*30 m/);
});

it('al crear un punto guarda la dirección encontrada para su ubicación', async () => {
  setRole('admin');
  jest.mocked(apiGet).mockResolvedValue([] as never);
  jest.mocked(fetchStreetAddress).mockResolvedValueOnce('Av. Colón 1200');
  const user = userEvent.setup();
  renderWithQueryClient(<CheckpointsPanel site={site} />);
  await user.click(await screen.findByRole('button', { name: 'Agregar punto' }));
  await user.type(await screen.findByLabelText('Nombre del punto'), 'Portón');
  await user.click(screen.getByRole('button', { name: 'Crear punto' }));
  await screen.findByText('Punto guardado.');
  expect(fetchStreetAddress).toHaveBeenCalledWith(site.latitude, site.longitude, undefined);
  expect(apiPost).toHaveBeenCalledWith(
    '/predios/site-1/puntos',
    expect.objectContaining({ name: 'Portón', address: 'Av. Colón 1200' }),
    expect.anything(),
    expect.anything(),
  );
});

it('si no encontró dirección, la vuelve a buscar en el próximo guardado', async () => {
  setRole('admin');
  jest.mocked(apiGet).mockResolvedValue([] as never);
  jest.mocked(fetchStreetAddress).mockClear();
  jest
    .mocked(fetchStreetAddress)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce('Av. Colón 1200');
  const user = userEvent.setup();
  renderWithQueryClient(<CheckpointsPanel site={site} />);
  for (const name of ['Portón', 'Cerco']) {
    await user.click(await screen.findByRole('button', { name: 'Agregar punto' }));
    await user.type(await screen.findByLabelText('Nombre del punto'), name);
    await user.click(screen.getByRole('button', { name: 'Crear punto' }));
    await screen.findByText('Punto guardado.');
  }
  expect(fetchStreetAddress).toHaveBeenCalledTimes(2);
  expect(apiPost).toHaveBeenLastCalledWith(
    '/predios/site-1/puntos',
    expect.objectContaining({ name: 'Cerco', address: 'Av. Colón 1200' }),
    expect.anything(),
    expect.anything(),
  );
});

it('al mover el marcador muestra la dirección, y lo escrito a mano gana', async () => {
  setRole('admin');
  jest.mocked(apiGet).mockResolvedValue([] as never);
  jest.mocked(fetchStreetAddress).mockReset().mockResolvedValue(null);
  const user = userEvent.setup();
  renderWithQueryClient(<CheckpointsPanel site={site} />);
  await user.click(await screen.findByRole('button', { name: 'Agregar punto' }));
  await user.type(screen.getByLabelText('Nombre del punto'), 'Portón');
  const address = screen.getByLabelText('Dirección (opcional)');
  const latitude = await screen.findByLabelText('Latitud');
  jest.mocked(fetchStreetAddress).mockResolvedValueOnce('Av. Colón 1200');
  fireEvent.change(latitude, { target: { value: '-34.7' } });
  await waitFor(() => {
    expect(address).toHaveValue('Av. Colón 1200');
  });
  // Sin domicilio cerca, la anterior ya no corresponde.
  fireEvent.change(latitude, { target: { value: '-34.8' } });
  expect(address).toHaveValue('');
  let resolve: (value: string) => void = () => undefined;
  jest.mocked(fetchStreetAddress).mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  fireEvent.change(latitude, { target: { value: '-34.9' } });
  fireEvent.change(address, { target: { value: 'Acceso norte' } });
  await act(async () => {
    resolve('Otra 1');
    await Promise.resolve();
  });
  expect(address).toHaveValue('Acceso norte');
  await user.click(screen.getByRole('button', { name: 'Crear punto' }));
  await screen.findByText('Punto guardado.');
  expect(apiPost).toHaveBeenLastCalledWith(
    '/predios/site-1/puntos',
    expect.objectContaining({ latitude: -34.9, address: 'Acceso norte' }),
    expect.anything(),
    expect.anything(),
  );
});

it('al soltar un pin en el modo edición muestra su dirección antes de guardar', async () => {
  setRole('admin');
  jest.mocked(apiGet).mockResolvedValue([
    {
      id: 'a',
      siteId: site.id,
      name: 'Alfa',
      latitude: -34.6,
      longitude: -58.4,
      address: 'Vieja 1',
      toleranceRadiusMeters: 30,
      stickerLocation: null,
      isIndoor: false,
      qrVersion: 1,
      status: 'active',
    },
  ]);
  jest.mocked(fetchStreetAddress).mockReset().mockResolvedValue('Nueva 25');
  const user = userEvent.setup();
  renderWithQueryClient(<CheckpointsPanel site={site} />);
  await user.click(await screen.findByRole('button', { name: 'Mantené un pin para editar' }));
  await user.click(screen.getByRole('button', { name: 'Arrastrar a' }));
  expect(await screen.findByText('Nueva 25')).toBeInTheDocument();
  expect(fetchStreetAddress).toHaveBeenCalledWith(-34.5, -58.5, undefined);
  expect(apiPatch).not.toHaveBeenCalledWith('/predios/site-1/puntos/orden', expect.anything());
});

describe('CheckpointsPanel: acciones, orden y errores', () => {
  const alfa = {
    id: 'a',
    siteId: site.id,
    name: 'Alfa',
    latitude: -34.6,
    longitude: -58.4,
    toleranceRadiusMeters: 30,
    stickerLocation: null,
    isIndoor: false,
    qrVersion: 1,
    status: 'active',
  };
  const beta = { ...alfa, id: 'b', name: 'Beta', latitude: -34.61, longitude: -58.41 };

  beforeEach(() => {
    setRole('admin');
    jest.mocked(apiGet).mockResolvedValue([alfa, beta]);
  });

  /** Abre el alta de un punto nuevo con su nombre escrito, sin guardar. */
  async function openForm(name: string) {
    const user = userEvent.setup();
    renderWithQueryClient(<CheckpointsPanel site={site} />);
    await user.click(await screen.findByRole('button', { name: 'Agregar punto' }));
    await user.type(await screen.findByLabelText('Nombre del punto'), name);
    return user;
  }

  /** Abre el alta, completa el nombre y pulsa Crear. */
  async function createPoint(name: string) {
    const user = await openForm(name);
    await user.click(screen.getByRole('button', { name: 'Crear punto' }));
    return user;
  }

  it('si el alta falla sin un código conocido, avisa que no se guardó', async () => {
    jest.mocked(apiPost).mockRejectedValueOnce(new Error('red'));
    await createPoint('Nuevo');
    expect(
      await screen.findByText(
        'No se pudo guardar el punto. Verificá si ya existe otro con ese nombre.',
      ),
    ).toBeInTheDocument();
  });

  it('un error de alta con un código sin rondas avisa el conflicto genérico', async () => {
    jest.mocked(apiPost).mockRejectedValueOnce(new ApiError('x', 409, { code: 'OTRO' }));
    await createPoint('Nuevo');
    expect(
      await screen.findByText(
        'No se pudo guardar el punto. Verificá si ya existe otro con ese nombre.',
      ),
    ).toBeInTheDocument();
  });

  it('una baja bloqueada por rondas con datos sueltos igual lista las que sirven', async () => {
    jest.mocked(apiPost).mockRejectedValueOnce(
      new ApiError('conflicto', 409, {
        code: 'CHECKPOINT_IN_ACTIVE_ROUNDS',
        rounds: [{ name: 'Ronda 1' }, 'basura', { id: 'sin-nombre' }],
      }),
    );
    const user = userEvent.setup();
    renderWithQueryClient(<CheckpointsPanel site={site} />);
    await user.click(await screen.findByRole('button', { name: 'Más acciones de Alfa' }));
    await user.click(screen.getByRole('menuitem', { name: 'Dar de baja' }));
    await user.click(screen.getByRole('button', { name: 'Confirmar baja' }));
    expect(
      await screen.findByText('No se puede dar de baja: está incluida en Ronda 1.'),
    ).toBeInTheDocument();
  });

  it('una baja bloqueada sin la lista de rondas lo dice en general', async () => {
    jest
      .mocked(apiPost)
      .mockRejectedValueOnce(
        new ApiError('conflicto', 409, { code: 'CHECKPOINT_IN_ACTIVE_ROUNDS' }),
      );
    const user = userEvent.setup();
    renderWithQueryClient(<CheckpointsPanel site={site} />);
    await user.click(await screen.findByRole('button', { name: 'Más acciones de Alfa' }));
    await user.click(screen.getByRole('menuitem', { name: 'Dar de baja' }));
    await user.click(screen.getByRole('button', { name: 'Confirmar baja' }));
    expect(
      await screen.findByText('No se puede dar de baja: está incluida en rondas activas.'),
    ).toBeInTheDocument();
  });

  it('un error al dar de baja que no es de conflicto avisa que hay que reintentar', async () => {
    jest.mocked(apiPost).mockRejectedValueOnce(new Error('red'));
    const user = userEvent.setup();
    renderWithQueryClient(<CheckpointsPanel site={site} />);
    await user.click(await screen.findByRole('button', { name: 'Más acciones de Alfa' }));
    await user.click(screen.getByRole('menuitem', { name: 'Dar de baja' }));
    await user.click(screen.getByRole('button', { name: 'Confirmar baja' }));
    expect(
      await screen.findByText('No se pudo dar de baja el punto. Intentá de nuevo.'),
    ).toBeInTheDocument();
  });

  it('cancelar la confirmación de baja no da de baja nada', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<CheckpointsPanel site={site} />);
    await user.click(await screen.findByRole('button', { name: 'Más acciones de Alfa' }));
    await user.click(screen.getByRole('menuitem', { name: 'Dar de baja' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Confirmar baja' });
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    expect(apiPost).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('si no se puede regenerar el QR, lo avisa', async () => {
    jest.mocked(apiPost).mockRejectedValueOnce(new Error('red'));
    const user = userEvent.setup();
    renderWithQueryClient(<CheckpointsPanel site={site} />);
    await user.click(await screen.findByRole('button', { name: 'Más acciones de Alfa' }));
    await user.click(screen.getByRole('menuitem', { name: 'Regenerar QR' }));
    expect(
      await screen.findByText('No se pudo regenerar el QR. Intentá de nuevo.'),
    ).toBeInTheDocument();
  });

  it('descarga el sticker de un punto o de todos, y avisa si falla', async () => {
    const click = jest
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    const revoke = jest.fn();
    // jsdom no implementa object URLs: se simulan y se restauran al final.
    const restoreCreate = replaceGlobal(
      URL,
      'createObjectURL',
      jest.fn(() => 'blob:stickers'),
    );
    const restoreRevoke = replaceGlobal(URL, 'revokeObjectURL', revoke);
    try {
      const user = userEvent.setup();
      renderWithQueryClient(<CheckpointsPanel site={site} />);
      await user.click(await screen.findByRole('button', { name: 'Más acciones de Alfa' }));
      await user.click(screen.getByRole('menuitem', { name: 'Descargar sticker' }));
      await waitFor(() => {
        expect(apiDownload).toHaveBeenCalledWith('/predios/site-1/stickers?puntos=a');
      });
      await user.click(screen.getByRole('button', { name: 'Descargar stickers de todos' }));
      await waitFor(() => {
        expect(apiDownload).toHaveBeenCalledWith('/predios/site-1/stickers');
      });
      // Una descarga por cada pedido, y cada blob se libera.
      expect(click).toHaveBeenCalledTimes(2);
      expect(revoke).toHaveBeenCalledWith('blob:stickers');
      expect(revoke).toHaveBeenCalledTimes(2);

      jest.mocked(apiDownload).mockRejectedValueOnce(new Error('caído'));
      await user.click(screen.getByRole('button', { name: 'Descargar stickers de todos' }));
      expect(
        await screen.findByText('No se pudo descargar el sticker. Intentá de nuevo.'),
      ).toBeInTheDocument();
      expect(click).toHaveBeenCalledTimes(2);
    } finally {
      restoreCreate();
      restoreRevoke();
      click.mockRestore();
    }
  });

  it('editar un punto sin sticker ni dirección lo guarda con PATCH', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<CheckpointsPanel site={site} />);
    await user.click(await screen.findByRole('button', { name: 'Más acciones de Alfa' }));
    await user.click(screen.getByRole('menuitem', { name: 'Editar' }));
    const name = screen.getByLabelText('Nombre del punto');
    await user.clear(name);
    await user.type(name, 'Alfa 2');
    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => {
      expect(apiPatch).toHaveBeenCalledWith(
        '/puntos/a',
        expect.objectContaining({ name: 'Alfa 2', latitude: -34.6, longitude: -58.4 }),
        expect.anything(),
        expect.anything(),
      );
    });
    expect(await screen.findByText('Punto guardado.')).toBeInTheDocument();
  });

  it('el sticker y el punto interior se guardan al crear el punto', async () => {
    const user = await openForm('Portón');
    await user.type(
      screen.getByLabelText('Descripción de ubicación del sticker (opcional)'),
      'Pared norte',
    );
    await user.click(screen.getByLabelText('Punto interior'));
    await user.click(screen.getByRole('button', { name: 'Crear punto' }));
    await waitFor(() => {
      expect(apiPost).toHaveBeenCalledWith(
        '/predios/site-1/puntos',
        expect.objectContaining({ stickerLocation: 'Pared norte', isIndoor: true }),
        expect.anything(),
        expect.anything(),
      );
    });
  });

  it('una dirección elegida de las sugerencias ubica el punto', async () => {
    jest.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve({
          features: [
            {
              geometry: { type: 'Point', coordinates: [-58.42, -34.62] },
              properties: { name: 'Calle Falsa', city: 'CABA' },
            },
          ],
        }),
    } as Response);
    const user = await openForm('Portón');
    await user.type(screen.getByLabelText('Dirección (opcional)'), 'Calle');
    // La búsqueda espera 250 ms de debounce: se da margen para un CI cargado.
    await user.click(
      await screen.findByRole('option', { name: /Calle Falsa, CABA/ }, { timeout: 3000 }),
    );
    await user.click(screen.getByRole('button', { name: 'Crear punto' }));
    await waitFor(() => {
      expect(apiPost).toHaveBeenCalledWith(
        '/predios/site-1/puntos',
        expect.objectContaining({
          latitude: -34.62,
          longitude: -58.42,
          address: 'Calle Falsa, CABA',
        }),
        expect.anything(),
        expect.anything(),
      );
    });
  });

  it('cancelar el aviso de ubicación lejana vuelve al formulario sin guardar', async () => {
    jest
      .mocked(apiPost)
      .mockRejectedValueOnce(
        new ApiError('conflicto', 409, { code: 'CHECKPOINT_LOCATION_REQUIRES_CONFIRMATION' }),
      );
    const user = await createPoint('Torre');
    const alert = await screen.findByRole('alertdialog');
    await user.click(within(alert).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(apiPost).toHaveBeenCalledTimes(1);
  });

  it('el aviso de un punto se cierra con su X', async () => {
    jest
      .mocked(apiPost)
      .mockRejectedValueOnce(new ApiError('x', 409, { code: 'CHECKPOINT_IN_ACTIVE_ROUNDS' }));
    const user = userEvent.setup();
    renderWithQueryClient(<CheckpointsPanel site={site} />);
    await user.click(await screen.findByRole('button', { name: 'Más acciones de Alfa' }));
    await user.click(screen.getByRole('menuitem', { name: 'Dar de baja' }));
    await user.click(screen.getByRole('button', { name: 'Confirmar baja' }));
    await screen.findByText(/No se puede dar de baja/);
    await user.click(screen.getByRole('button', { name: 'Cerrar aviso' }));
    expect(screen.queryByText(/No se puede dar de baja/)).not.toBeInTheDocument();
  });

  it('si no se pueden leer los puntos, lo avisa', async () => {
    jest.mocked(apiGet).mockRejectedValueOnce(new ApiError('falla', 500));
    renderWithQueryClient(<CheckpointsPanel site={site} />);
    expect(await screen.findByText('No se pudieron cargar los puntos.')).toBeInTheDocument();
  });

  it('el número de un punto se cambia con Enter, con Escape o al salir del campo', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<CheckpointsPanel site={site} actions={mountActions()} />);
    await user.click(await screen.findByRole('button', { name: 'Mantené un pin para editar' }));
    // Nombre de cada fila, en orden. Cada N° se edita tocando su botón.
    const rowOrder = () =>
      screen
        .getAllByRole('row')
        .slice(1)
        .map((row) => within(row).getByText(/^(Alfa|Beta)$/).textContent);
    const editNumberOf = (name: string, position: number) => {
      const [button] = screen.getAllByRole('button', {
        name: `Cambiar el número de ${name} (ahora ${String(position)})`,
      });
      if (!button) throw new Error(`Sin botón para cambiar el número de ${name}`);
      return button;
    };

    // Escape cancela: el orden no cambia.
    await user.click(editNumberOf('Beta', 2));
    await user.type(screen.getByLabelText('Nuevo número de Beta'), '1{Escape}');
    expect(rowOrder()).toEqual(['Alfa', 'Beta']);

    // Un número que no es entero se descarta.
    await user.click(editNumberOf('Beta', 2));
    await user.clear(screen.getByLabelText('Nuevo número de Beta'));
    await user.type(screen.getByLabelText('Nuevo número de Beta'), '1.5{Enter}');
    expect(rowOrder()).toEqual(['Alfa', 'Beta']);

    // Enter con un número entero mueve el punto.
    await user.click(editNumberOf('Beta', 2));
    await user.clear(screen.getByLabelText('Nuevo número de Beta'));
    await user.type(screen.getByLabelText('Nuevo número de Beta'), '1{Enter}');
    expect(rowOrder()).toEqual(['Beta', 'Alfa']);

    // Al salir del campo con un número entero, el punto se mueve.
    await user.click(editNumberOf('Alfa', 2));
    await user.clear(screen.getByLabelText('Nuevo número de Alfa'));
    await user.type(screen.getByLabelText('Nuevo número de Alfa'), '1');
    await user.click(document.body);
    expect(rowOrder()).toEqual(['Alfa', 'Beta']);
  });

  it('el mapa mantenido arranca el modo edición una sola vez', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<CheckpointsPanel site={site} actions={mountActions()} />);
    await user.click(await screen.findByRole('button', { name: 'Mantener el mapa' }));
    expect(screen.getByRole('button', { name: 'Guardar' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Mantener el mapa' }));
    expect(screen.getAllByRole('button', { name: 'Guardar' })).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('button', { name: 'Guardar' })).not.toBeInTheDocument();
  });

  it('arrastrar un pin y guardar el orden manda la dirección del punto movido', async () => {
    // Sin dirección para el punto movido: se manda null; el que no se movió va sin dirección.
    jest.mocked(fetchStreetAddress).mockResolvedValue(null);
    const user = userEvent.setup();
    renderWithQueryClient(<CheckpointsPanel site={site} actions={mountActions()} />);
    await user.click(await screen.findByRole('button', { name: 'Mantené un pin para editar' }));
    await user.click(screen.getByRole('button', { name: 'Arrastrar a' }));
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => {
      expect(apiPatch).toHaveBeenCalledWith(
        '/predios/site-1/puntos/orden',
        {
          puntos: [
            expect.objectContaining({ id: 'a', latitude: -34.5, longitude: -58.5, address: null }),
            { id: 'b', latitude: -34.61, longitude: -58.41 },
          ],
          confirmFarLocation: false,
        },
        expect.anything(),
        expect.anything(),
      );
    });
  });

  it('un orden con un punto lejano pide confirmar y lo guarda si se acepta', async () => {
    jest
      .mocked(apiPatch)
      .mockRejectedValueOnce(
        new ApiError('lejos', 409, { code: 'CHECKPOINT_LOCATION_REQUIRES_CONFIRMATION' }),
      );
    const user = userEvent.setup();
    renderWithQueryClient(<CheckpointsPanel site={site} actions={mountActions()} />);
    await user.click(await screen.findByRole('button', { name: 'Mantené un pin para editar' }));
    await user.click(screen.getByRole('button', { name: 'Arrastrar b' }));
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Algún punto quedó a más de 1 km del predio',
    });
    await user.click(within(dialog).getByRole('button', { name: 'Guardar igual' }));
    await waitFor(() => {
      expect(apiPatch).toHaveBeenLastCalledWith(
        '/predios/site-1/puntos/orden',
        expect.objectContaining({ confirmFarLocation: true }),
        expect.anything(),
        expect.anything(),
      );
    });
  });

  it('si la lista cambió mientras se editaba, sale del modo edición con aviso; otro error solo avisa', async () => {
    jest
      .mocked(apiPatch)
      .mockRejectedValueOnce(new ApiError('x', 409, { code: 'CHECKPOINT_LIST_OUTDATED' }))
      .mockRejectedValueOnce(new Error('red'));
    const user = userEvent.setup();
    renderWithQueryClient(<CheckpointsPanel site={site} actions={mountActions()} />);
    await user.click(await screen.findByRole('button', { name: 'Mantené un pin para editar' }));
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(
      await screen.findByText(
        'Los puntos del predio cambiaron mientras editabas. Volvé a intentarlo.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Guardar' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Mantené un pin para editar' }));
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(
      await screen.findByText('No se pudieron guardar los puntos. Intentá de nuevo.'),
    ).toBeInTheDocument();
  });

  it('ordenar la tabla por Radio cambia el orden de las filas', async () => {
    jest.mocked(apiGet).mockResolvedValue([
      { ...alfa, toleranceRadiusMeters: 90 },
      { ...beta, toleranceRadiusMeters: 10 },
    ]);
    const user = userEvent.setup();
    renderWithQueryClient(<CheckpointsPanel site={site} />);
    const header = await screen.findByRole('columnheader', { name: /Radio/ });
    await user.click(within(header).getByRole('button'));
    expect(header).toHaveAttribute('aria-sort', 'ascending');
    expect(screen.getAllByRole('row')[1]).toHaveTextContent('Beta');
    await user.click(within(header).getByRole('button'));
    expect(header).toHaveAttribute('aria-sort', 'descending');
    expect(screen.getAllByRole('row')[1]).toHaveTextContent('Alfa');
  });

  it('el alta nueva arranca con el sticker y el interior vacíos', async () => {
    jest.mocked(apiGet).mockResolvedValue([alfa]);
    const user = userEvent.setup();
    renderWithQueryClient(<CheckpointsPanel site={site} />);
    await user.click(await screen.findByRole('button', { name: 'Agregar punto' }));
    expect(screen.getByLabelText('Descripción de ubicación del sticker (opcional)')).toHaveValue(
      '',
    );
    expect(screen.getByLabelText('Punto interior')).not.toBeChecked();
  });
});
