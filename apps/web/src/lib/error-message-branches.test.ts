import { ApiError } from './api-client';
import { errorMessage } from './error-message';

describe('errorMessage, casos de la API', () => {
  it('un conflicto 409 usa el texto propio de la pantalla si lo tiene', () => {
    expect(errorMessage(new ApiError('conflicto', 409), 'Alguien cambió el diseño')).toBe(
      'Alguien cambió el diseño',
    );
    expect(errorMessage(new ApiError('conflicto', 409))).toBe('conflicto');
  });

  it('una falla de conexión (TypeError de fetch) dice que revise la conexión', () => {
    expect(errorMessage(new TypeError('Failed to fetch'))).toBe(
      'No pudimos conectar con el servidor. Revisá tu conexión e intentá de nuevo.',
    );
  });

  it('un 4xx con mensaje en español del backend muestra ese mensaje', () => {
    expect(errorMessage(new ApiError('x', 422, { message: 'El predio ya existe' }))).toBe(
      'El predio ya existe',
    );
  });

  it('si el mensaje del backend es una lista o está vacío, usa el texto del error', () => {
    expect(errorMessage(new ApiError('Solicitud inválida', 400, { message: ['a', 'b'] }))).toBe(
      'Solicitud inválida',
    );
    expect(errorMessage(new ApiError('Vacío', 400, { message: '' }))).toBe('Vacío');
  });

  it('los 401, 403 y 5xx no se muestran con el texto en inglés del backend', () => {
    expect(errorMessage(new ApiError('sin permiso', 403, { message: 'Forbidden' }))).toBe(
      'sin permiso',
    );
    expect(errorMessage(new ApiError('caído', 500, { message: 'Internal' }))).toBe('caído');
    expect(errorMessage(new ApiError('sin sesión', 401, { message: 'Unauthorized' }))).toBe(
      'sin sesión',
    );
  });

  it('un error sin estado o sin cuerpo usa su propio texto, y lo desconocido tiene un texto genérico', () => {
    expect(errorMessage(new ApiError('sin estado'))).toBe('sin estado');
    expect(errorMessage(new ApiError('sin cuerpo', 404))).toBe('sin cuerpo');
    expect(errorMessage(new Error('algo falló'))).toBe('algo falló');
    expect(errorMessage('texto suelto')).toBe('No se pudo completar la operación');
  });
});
