import { apiGet } from '@/lib/api-client';
import { defaultSupervisionApi, shiftRow } from './supervision-fixtures';

/**
 * Responde las consultas de supervisión. Lo que no se pasa usa la respuesta por defecto.
 * Requiere que el test haya hecho jest.mock('@/lib/api-client').
 */
export function mockSupervisionApi(
  overrides: {
    shifts?: unknown[];
    predios?: unknown[];
    detail?: unknown;
    shiftRounds?: unknown[];
  } = {},
) {
  jest.mocked(apiGet).mockImplementation((path) => {
    if (overrides.shifts && path === '/supervision/turnos')
      return Promise.resolve(overrides.shifts as never);
    if (overrides.predios && path === '/predios')
      return Promise.resolve(overrides.predios as never);
    if (overrides.detail !== undefined && path.endsWith('/detalle'))
      return Promise.resolve(overrides.detail as never);
    if (overrides.shiftRounds && path === '/turnos/s1')
      return Promise.resolve(shiftRow(overrides.shiftRounds) as never);
    return Promise.resolve(defaultSupervisionApi(path) as never);
  });
}
