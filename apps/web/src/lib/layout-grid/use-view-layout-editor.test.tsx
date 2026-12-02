import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import {
  adminSummaryCatalog,
  VIEW_PREFERENCE_CONFLICT_CODE,
  VIEW_PREFERENCE_NO_BASE,
} from '@garita/shared';
import { ApiError, apiDelete, apiGet, apiPut } from '@/lib/api-client';
import { useViewLayoutEditor } from './use-view-layout-editor';

jest.mock('@/lib/api-client', () => ({
  ...jest.requireActual<object>('@/lib/api-client'),
  apiGet: jest.fn(),
  apiPut: jest.fn(),
  apiDelete: jest.fn(),
}));

const apiGetMock = jest.mocked(apiGet);
const apiPutMock = jest.mocked(apiPut);
const apiDeleteMock = jest.mocked(apiDelete);
const catalog = adminSummaryCatalog;
const defaults = catalog.defaultLayout.items;
const UPDATED = '2026-11-23T10:00:00.000Z';

/** Lo que responde la API al leer o guardar el diseño de la pantalla. */
const saved = (updatedAt: string | null, layout: unknown = null) => ({ layout, updatedAt });

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(() => useViewLayoutEditor(catalog), { wrapper });
  return { client, ...hook };
}

async function ready(result: ReturnType<typeof setup>['result']) {
  await waitFor(() => {
    expect(result.current.items).toBeDefined();
  });
}

const hideAccount = (dispatch: ReturnType<typeof setup>['result']['current']['dispatch']) => {
  act(() => {
    dispatch({ type: 'hidden', id: 'account', hidden: true });
  });
};

beforeEach(() => {
  jest.clearAllMocks();
  apiGetMock.mockResolvedValue(saved(null));
  apiPutMock.mockResolvedValue(saved(UPDATED));
  apiDeleteMock.mockResolvedValue(undefined);
});

describe('useViewLayoutEditor, edición', () => {
  it('arranca con el diseño por defecto y, al editar, cuenta los cambios y permite deshacerlos', async () => {
    const { result } = setup();
    await ready(result);
    expect(result.current.editing).toBe(false);
    expect(result.current.items).toEqual(defaults);

    act(() => {
      result.current.start();
    });
    expect(result.current.editing).toBe(true);
    expect(result.current.dirty).toBe(false);

    hideAccount(result.current.dispatch);
    expect(result.current.dirty).toBe(true);
    expect(result.current.canUndo).toBe(true);
    expect(result.current.items?.find((item) => item.id === 'account')?.hidden).toBe(true);

    act(() => {
      result.current.dispatch({ type: 'undo' });
    });
    expect(result.current.dirty).toBe(false);
  });

  it('cancelar descarta el borrador y vuelve a ver lo guardado', async () => {
    const { result } = setup();
    await ready(result);
    act(() => {
      result.current.start();
    });
    hideAccount(result.current.dispatch);
    act(() => {
      result.current.cancel();
    });
    expect(result.current.editing).toBe(false);
    expect(result.current.items).toEqual(defaults);
  });

  it('no empieza a editar si el diseño guardado no se pudo leer', async () => {
    apiGetMock.mockRejectedValue(new ApiError('caído', 500));
    const { result } = setup();
    await waitFor(() => {
      expect(result.current.loadFailed).toBe(true);
    });
    act(() => {
      result.current.start();
    });
    expect(result.current.editing).toBe(false);
  });

  it('guardar sin estar editando no hace nada', async () => {
    const { result } = setup();
    await ready(result);
    act(() => {
      result.current.save();
    });
    expect(apiPutMock).not.toHaveBeenCalled();
    expect(apiDeleteMock).not.toHaveBeenCalled();
  });
});

describe('useViewLayoutEditor, guardado', () => {
  it('guarda un diseño distinto del de defecto con su fecha base y vuelve a ver el guardado', async () => {
    apiGetMock.mockResolvedValue(saved('2026-11-01T00:00:00.000Z'));
    const { result } = setup();
    await ready(result);
    act(() => {
      result.current.start();
    });
    hideAccount(result.current.dispatch);
    act(() => {
      result.current.save();
    });
    expect(result.current.saving).toBe(true);
    await waitFor(() => {
      expect(result.current.editing).toBe(false);
    });
    const [path, body] = apiPutMock.mock.calls[0];
    expect(path).toBe('/mis-preferencias/vistas/admin-summary');
    expect(body).toMatchObject({
      baseUpdatedAt: '2026-11-01T00:00:00.000Z',
      layout: { version: catalog.version },
    });
    expect(apiDeleteMock).not.toHaveBeenCalled();
  });

  it('guardar el diseño por defecto borra la preferencia, con la fecha base o con "null" sin una', async () => {
    apiGetMock.mockResolvedValue(saved('2026-11-01T00:00:00.000Z'));
    const { result } = setup();
    await ready(result);
    act(() => {
      result.current.start();
    });
    act(() => {
      result.current.save();
    });
    await waitFor(() => {
      expect(apiDeleteMock).toHaveBeenCalledWith(
        '/mis-preferencias/vistas/admin-summary?baseUpdatedAt=2026-11-01T00%3A00%3A00.000Z',
        expect.anything(),
      );
    });

    apiGetMock.mockResolvedValue(saved(null));
    const second = setup();
    await ready(second.result);
    act(() => {
      second.result.current.start();
    });
    act(() => {
      second.result.current.save();
    });
    await waitFor(() => {
      expect(apiDeleteMock).toHaveBeenLastCalledWith(
        `/mis-preferencias/vistas/admin-summary?baseUpdatedAt=${VIEW_PREFERENCE_NO_BASE}`,
        expect.anything(),
      );
    });
  });

  it('si el guardado falla por otra razón, lo informa sin tomarlo por conflicto', async () => {
    apiPutMock.mockRejectedValueOnce(new ApiError('caído', 500));
    const { result } = setup();
    await ready(result);
    act(() => {
      result.current.start();
    });
    hideAccount(result.current.dispatch);
    act(() => {
      result.current.save();
    });
    await waitFor(() => {
      expect(result.current.saveFailed).toBe(true);
    });
    expect(result.current.conflict).toBe(false);
    expect(result.current.editing).toBe(true);
  });
});

describe('useViewLayoutEditor, conflicto con otra pestaña', () => {
  async function conflicted() {
    const hook = setup();
    await ready(hook.result);
    act(() => {
      hook.result.current.start();
    });
    hideAccount(hook.result.current.dispatch);
    apiPutMock.mockRejectedValueOnce(
      new ApiError('conflicto', 409, { code: VIEW_PREFERENCE_CONFLICT_CODE }),
    );
    act(() => {
      hook.result.current.save();
    });
    await waitFor(() => {
      expect(hook.result.current.conflict).toBe(true);
    });
    return hook;
  }

  it('conservar lo propio trae lo guardado y lo reconcilia con el borrador', async () => {
    const { result } = await conflicted();
    apiGetMock.mockResolvedValueOnce(saved(UPDATED, { version: catalog.version, items: defaults }));
    await act(async () => {
      await result.current.keepMine();
    });
    expect(result.current.conflict).toBe(false);
    expect(result.current.resolving).toBe(false);
    expect(result.current.dirty).toBe(true);
  });

  it('quedarse con lo del otro descarta el borrador', async () => {
    const { result } = await conflicted();
    await act(async () => {
      await result.current.takeTheirs();
    });
    expect(result.current.editing).toBe(false);
    expect(result.current.conflict).toBe(false);
  });

  it('si no se puede traer lo guardado, el conflicto sigue a la vista con su aviso', async () => {
    const { result } = await conflicted();
    apiGetMock.mockRejectedValueOnce(new ApiError('caído', 500));
    await act(async () => {
      await result.current.keepMine();
    });
    expect(result.current.resolveFailed).toBe(true);
    expect(result.current.resolving).toBe(false);
    expect(result.current.conflict).toBe(true);
  });
});
