import type { LayoutItem } from '@garita/shared';
import { apiGet } from '@/lib/api-client';
import { createSummaryApi } from './summary-api';

/**
 * Hace que cada test de un widget reciba la API del resumen. Cada archivo mockea `@/lib/api-client`
 * (jest.mock se iza por archivo); aquí solo se deja respondiendo como el resumen.
 */
export function setupWidgetApi() {
  const api = createSummaryApi();
  beforeEach(() => {
    api.reset();
    jest.mocked(apiGet).mockReset();
    jest.mocked(apiGet).mockImplementation((path: string) => api.respond(path));
  });
  return api;
}

/** Bloque del resumen con el tamaño por defecto; lo que cambie el test va en `overrides`. */
export function widgetItem(overrides: Partial<LayoutItem> = {}): LayoutItem {
  return {
    id: 'widget',
    x: 0,
    y: 0,
    w: 32,
    h: 40,
    hidden: false,
    presentation: 'table',
    settings: {},
    ...overrides,
  };
}
