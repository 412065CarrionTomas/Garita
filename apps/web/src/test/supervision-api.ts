import { apiGet } from '@/lib/api-client';
import { defaultSupervisionApi, shiftRow } from './supervision-fixtures';

interface SupervisionOverrides {
  shifts?: unknown[];
  predios?: unknown[];
  detail?: unknown;
  shiftRounds?: unknown[];
  avisos?: unknown;
}

/**
 * Responde las consultas de supervisión. Lo que no se pasa usa la respuesta por defecto.
 * Cada respuesta pasa por el esquema que pide el componente (como en la app real), así que un
 * fixture con forma inválida falla en el test en lugar de verse como un estado vacío.
 * Requiere que el test haya hecho jest.mock('@/lib/api-client').
 */
export function mockSupervisionApi(overrides: SupervisionOverrides = {}) {
  jest.mocked(apiGet).mockImplementation((path, schema) => {
    const body = overriddenBody(path, overrides) ?? defaultSupervisionApi(path);
    return Promise.resolve(schema.parse(body));
  });
}

function overriddenBody(path: string, overrides: SupervisionOverrides): unknown {
  if (overrides.shifts && path === '/supervision/turnos') return overrides.shifts;
  if (overrides.predios && path === '/predios') return overrides.predios;
  if (overrides.detail !== undefined && path.endsWith('/detalle')) return overrides.detail;
  if (overrides.shiftRounds && path === '/turnos/s1') return shiftRow(overrides.shiftRounds);
  if (overrides.avisos && path.startsWith('/avisos')) return overrides.avisos;
  return undefined;
}
