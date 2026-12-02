import { z } from 'zod';
import { signOut } from 'firebase/auth';
import { auth } from '@/lib/firebase';
import {
  ApiError,
  apiDelete,
  apiDownload,
  apiGet,
  apiPatch,
  apiPost,
  apiPut,
  apiRequest,
} from './api-client';

jest.mock('@/lib/firebase', () => ({
  auth: { currentUser: { getIdToken: jest.fn().mockResolvedValue('token-prueba') } },
}));
jest.mock('firebase/auth', () => ({ signOut: jest.fn() }));

const mockAuth = auth as unknown as { currentUser: { getIdToken: jest.Mock } | null };
const fetchMock = jest.mocked(globalThis.fetch);
const signOutMock = jest.mocked(signOut);
const okSchema = z.object({ ok: z.boolean() });

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  } as Response;
}

/** Init de la última llamada a fetch; el tipo de jest.mocked(fetch) no lo expone bien. */
function sentInit(index = 0): RequestInit | undefined {
  return fetchMock.mock.calls[index][1];
}

function brokenJsonResponse(status: number): Response {
  return {
    ok: false,
    status,
    json: () => Promise.reject(new SyntaxError('sin cuerpo')),
  } as unknown as Response;
}

const suspendedBody = { code: 'ACCOUNT_SUSPENDED', accountStatus: 'suspended', message: 'Pausada' };

function listen(type: string) {
  const events: Event[] = [];
  const listener = (event: Event) => {
    events.push(event);
  };
  window.addEventListener(type, listener);
  return {
    events,
    stop: () => {
      window.removeEventListener(type, listener);
    },
  };
}

function eventDetail(events: Event[]): unknown {
  return (events[0] as CustomEvent<unknown>).detail;
}

beforeEach(() => {
  fetchMock.mockReset();
  signOutMock.mockReset();
  mockAuth.currentUser = { getIdToken: jest.fn().mockResolvedValue('token-prueba') };
});

describe('apiRequest', () => {
  it('adjunta el ID token y envía JSON con POST', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { ok: true }));
    await apiRequest('POST', '/usuarios', okSchema, { name: 'Ana' });
    const url = fetchMock.mock.calls[0][0];
    const init = sentInit();
    const headers = new Headers(init?.headers);
    expect(url).toBe('http://api.test/api/v1/usuarios');
    expect(headers.get('Authorization')).toBe('Bearer token-prueba');
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe('{"name":"Ana"}');
  });

  it('envía sin token ni cuerpo cuando no hay sesión ni body', async () => {
    mockAuth.currentUser = null;
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { ok: true }));
    await apiGet('/salud', okSchema);
    const init = sentInit();
    const headers = new Headers(init?.headers);
    expect(headers.has('Authorization')).toBe(false);
    expect(headers.has('Content-Type')).toBe(false);
    expect(init).not.toHaveProperty('body');
  });

  it('conserva los headers de init junto con Accept', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { ok: true }));
    await apiGet('/salud', okSchema, { headers: { 'X-Extra': '1' } });
    const headers = new Headers(fetchMock.mock.calls[0][1]?.headers);
    expect(headers.get('X-Extra')).toBe('1');
    expect(headers.get('Accept')).toBe('application/json');
  });

  it('acepta respuestas 204 sin cuerpo sin intentar leer JSON', async () => {
    const json = jest.fn().mockRejectedValue(new SyntaxError('sin cuerpo'));
    fetchMock.mockResolvedValueOnce({ ok: true, status: 204, json } as unknown as Response);
    await expect(apiRequest('DELETE', '/recurso', z.undefined())).resolves.toBeUndefined();
    expect(json).not.toHaveBeenCalled();
  });

  it('rechaza respuestas que no cumplen el esquema', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { ok: 'si' }));
    const failure = await apiGet('/salud', okSchema).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure).toHaveProperty(
      'message',
      'La respuesta de la API no tiene el formato esperado',
    );
    expect(failure).toHaveProperty('status', undefined);
  });

  it('en un 401 avisa la sesión vencida, cierra sesión y lanza ApiError', async () => {
    const authError = listen('garita:auth-error');
    fetchMock.mockResolvedValueOnce(jsonResponse(401, {}));
    try {
      await expect(apiGet('/alertas', okSchema)).rejects.toMatchObject({ status: 401 });
      expect(eventDetail(authError.events)).toBe('Tu sesión venció. Ingresá nuevamente.');
      expect(signOutMock).toHaveBeenCalledTimes(1);
    } finally {
      authError.stop();
    }
  });

  it('en un 403 sobre /auth/me informa usuario no habilitado sin reintentar', async () => {
    const authError = listen('garita:auth-error');
    fetchMock.mockResolvedValueOnce(jsonResponse(403, {}));
    try {
      await expect(apiGet('/auth/me', okSchema)).rejects.toMatchObject({ status: 403 });
      expect(String(eventDetail(authError.events))).toContain('no está habilitado');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(signOutMock).toHaveBeenCalledTimes(1);
    } finally {
      authError.stop();
    }
  });

  it('en un 403 de permisos confirma con /auth/me y mantiene el error original si la sesión sigue viva', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(403, { message: 'Sin permiso' }))
      .mockResolvedValueOnce(jsonResponse(200, { ok: true }));
    await expect(apiGet('/sitios', okSchema)).rejects.toMatchObject({
      status: 403,
      body: { message: 'Sin permiso' },
    });
    expect(fetchMock.mock.calls[1][0]).toBe('http://api.test/api/v1/auth/me');
    expect(signOutMock).not.toHaveBeenCalled();
  });

  it('propaga el 401 de /auth/me al confirmar un 403 de permisos', async () => {
    const authError = listen('garita:auth-error');
    fetchMock
      .mockResolvedValueOnce(jsonResponse(403, {}))
      .mockResolvedValueOnce(jsonResponse(401, {}));
    try {
      await expect(apiGet('/sitios', okSchema)).rejects.toMatchObject({ status: 401 });
      expect(authError.events).toHaveLength(1);
    } finally {
      authError.stop();
    }
  });

  it('ignora fallas de red o de servidor al confirmar un 403 con /auth/me', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(403, {}))
      .mockRejectedValueOnce(new TypeError('red caída'));
    await expect(apiGet('/sitios', okSchema)).rejects.toMatchObject({ status: 403 });

    fetchMock
      .mockResolvedValueOnce(jsonResponse(403, {}))
      .mockResolvedValueOnce(jsonResponse(500, {}));
    await expect(apiGet('/sitios', okSchema)).rejects.toMatchObject({ status: 403 });
  });

  it('lanza ApiError sin cuerpo cuando la respuesta de error no es JSON', async () => {
    fetchMock.mockResolvedValueOnce(brokenJsonResponse(500));
    await expect(apiGet('/sitios', okSchema)).rejects.toMatchObject({
      status: 500,
      body: undefined,
    });
  });

  it('avisa la suspensión de cuenta con un 402 que trae el código de suspensión', async () => {
    const suspended = listen('garita:account-suspended');
    fetchMock.mockResolvedValueOnce(jsonResponse(402, suspendedBody));
    try {
      await expect(apiGet('/sitios', okSchema)).rejects.toMatchObject({ status: 402 });
      expect(eventDetail(suspended.events)).toBe('/sitios');
    } finally {
      suspended.stop();
    }
  });

  it('no avisa suspensión por un 402 que no trae el código de suspensión', async () => {
    const suspended = listen('garita:account-suspended');
    fetchMock.mockResolvedValueOnce(jsonResponse(402, { message: 'Pagar' }));
    try {
      await expect(apiGet('/sitios', okSchema)).rejects.toMatchObject({ status: 402 });
      expect(suspended.events).toHaveLength(0);
    } finally {
      suspended.stop();
    }
  });
});

describe('apiDownload', () => {
  it('devuelve el archivo con Accept de PDF y el token', async () => {
    const blob = new Blob(['%PDF'], { type: 'application/pdf' });
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, blob: () => blob } as Response);
    await expect(apiDownload('/reportes/1.pdf')).resolves.toBe(blob);
    const headers = new Headers(fetchMock.mock.calls[0][1]?.headers);
    expect(headers.get('Accept')).toBe('application/pdf');
    expect(headers.get('Authorization')).toBe('Bearer token-prueba');
  });

  it('descarga sin token cuando no hay sesión', async () => {
    mockAuth.currentUser = null;
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, blob: () => new Blob() } as Response);
    await apiDownload('/reportes/1.pdf');
    expect(new Headers(fetchMock.mock.calls[0][1]?.headers).has('Authorization')).toBe(false);
  });

  it('en un 401 vence la sesión y lanza ApiError', async () => {
    const authError = listen('garita:auth-error');
    fetchMock.mockResolvedValueOnce(jsonResponse(401, {}));
    try {
      await expect(apiDownload('/reportes/1.pdf')).rejects.toMatchObject({ status: 401 });
      expect(authError.events).toHaveLength(1);
      expect(signOutMock).toHaveBeenCalledTimes(1);
    } finally {
      authError.stop();
    }
  });

  it('avisa suspensión en un 402 y lanza ApiError aunque el cuerpo no sea JSON', async () => {
    const suspended = listen('garita:account-suspended');
    fetchMock.mockResolvedValueOnce(jsonResponse(402, suspendedBody));
    fetchMock.mockResolvedValueOnce(brokenJsonResponse(404));
    try {
      await expect(apiDownload('/reportes/1.pdf')).rejects.toMatchObject({ status: 402 });
      expect(eventDetail(suspended.events)).toBe('/reportes/1.pdf');
      await expect(apiDownload('/reportes/2.pdf')).rejects.toMatchObject({ status: 404 });
      expect(suspended.events).toHaveLength(1);
    } finally {
      suspended.stop();
    }
  });
});

describe('métodos de escritura', () => {
  it('no envía la solicitud si el cuerpo no cumple el esquema', async () => {
    const requestSchema = z.object({ name: z.string() });
    await expect(apiPost('/usuarios', { name: 3 }, requestSchema, okSchema)).rejects.toThrow(
      'La solicitud no tiene el formato esperado',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('envía cada verbo con su método y el cuerpo validado', async () => {
    const requestSchema = z.object({ name: z.string() });
    fetchMock.mockResolvedValue(jsonResponse(200, { ok: true }));

    await apiPost('/a', { name: 'x' }, requestSchema, okSchema);
    await apiPatch('/b', { name: 'y' }, requestSchema, okSchema);
    await apiPut('/c', { name: 'z' }, requestSchema, okSchema);
    await apiDelete('/d', okSchema);

    expect(fetchMock.mock.calls.map(([, init]) => init?.method)).toEqual([
      'POST',
      'PATCH',
      'PUT',
      'DELETE',
    ]);
    expect(fetchMock.mock.calls[1][1]?.body).toBe('{"name":"y"}');
    expect(fetchMock.mock.calls[3][1]).not.toHaveProperty('body');
  });
});
