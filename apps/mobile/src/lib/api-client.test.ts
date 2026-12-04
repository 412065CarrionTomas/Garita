import { z } from 'zod';
import { ApiError, apiDelete, apiGet, apiRequest } from './api-client';
import { auth } from '@/lib/firebase';

jest.mock('@/lib/firebase', () => ({
  auth: { currentUser: { getIdToken: jest.fn().mockResolvedValue('token-movil') } },
}));

const okSchema = z.object({ ok: z.boolean() });

let fetchSpy: jest.SpyInstance | null = null;
function fetchMock(response: Response) {
  fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(response);
  return fetchSpy;
}

describe('apiRequest móvil', () => {
  afterEach(() => {
    fetchSpy?.mockRestore();
    fetchSpy = null;
  });

  it('adjunta el ID token de Firebase', async () => {
    const spy = fetchMock(new Response('{"ok":true}', { status: 200 }));
    await apiRequest('GET', '/auth/me', okSchema);
    const [, init] = spy.mock.calls[0] ?? [];
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer token-movil');
  });

  it('respeta un Authorization explícito sin pedir otro token', async () => {
    const getIdToken = jest.mocked(auth.currentUser!.getIdToken);
    getIdToken.mockClear();
    const spy = fetchMock(new Response('{"ok":true}', { status: 200 }));
    await apiRequest(
      'POST',
      '/alertas-panico',
      okSchema,
      { a: 1 },
      {
        headers: { Authorization: 'Bearer credencial-turno' },
      },
    );
    const [, init] = spy.mock.calls[0] ?? [];
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer credencial-turno');
    expect(getIdToken).not.toHaveBeenCalled();
  });

  it('envía el cuerpo como JSON y declara el tipo de contenido', async () => {
    const spy = fetchMock(new Response('{"ok":true}', { status: 200 }));
    await apiRequest('PATCH', '/recorrido', okSchema, { orden: [1, 2] });
    const [url, init] = spy.mock.calls[0] ?? [];
    expect(String(url)).toMatch(/\/recorrido$/);
    expect(init?.method).toBe('PATCH');
    expect(init?.body).toBe('{"orden":[1,2]}');
    expect(new Headers(init?.headers).get('Content-Type')).toBe('application/json');
  });

  it('no manda cuerpo ni tipo de contenido si la petición no lleva datos', async () => {
    const spy = fetchMock(new Response('{"ok":true}', { status: 200 }));
    await apiGet('/turnos', okSchema, { cache: 'no-store' });
    const [, init] = spy.mock.calls[0] ?? [];
    expect(init?.body).toBeUndefined();
    expect(new Headers(init?.headers).get('Content-Type')).toBeNull();
    expect(init?.cache).toBe('no-store');
  });

  it('usa el mensaje de la API cuando un error trae uno', async () => {
    fetchMock(new Response(JSON.stringify({ message: 'Turno cerrado' }), { status: 409 }));
    const error = await apiRequest('GET', '/turnos/1', okSchema).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ message: 'Turno cerrado', status: 409 });
  });

  it('informa el estado HTTP cuando el error no trae un cuerpo legible', async () => {
    fetchMock(new Response('<html>portal</html>', { status: 502 }));
    const error = await apiRequest('GET', '/turnos/1', okSchema).catch((e: unknown) => e);
    expect(error).toMatchObject({
      message: 'La API respondió con el estado 502',
      status: 502,
      payload: undefined,
    });
  });

  it('rechaza una respuesta exitosa que no tiene el formato esperado', async () => {
    fetchMock(new Response('{"otro":1}', { status: 200 }));
    await expect(apiRequest('GET', '/auth/me', okSchema)).rejects.toThrow(
      'La respuesta de la API no tiene el formato esperado',
    );
  });

  it('borra un recurso con DELETE y devuelve lo que valida el esquema', async () => {
    const spy = fetchMock(new Response('{"ok":true}', { status: 200 }));
    await expect(apiDelete('/puntos/1/etiqueta-nfc', okSchema)).resolves.toEqual({ ok: true });
    expect(spy.mock.calls[0]?.[1]?.method).toBe('DELETE');
  });
});
