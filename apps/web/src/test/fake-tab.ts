/**
 * Pestaña falsa para los flujos de checkout: solo tiene lo que el código lee o escribe.
 * El único cast del repo para pestañas vive acá.
 */
export function fakeTab(
  stub: Partial<Pick<Window, 'close' | 'closed' | 'opener'>> & { location?: { href: string } } = {},
): Window {
  return {
    close: jest.fn(),
    closed: false,
    opener: null,
    location: { href: 'about:blank' },
    ...stub,
  } as unknown as Window;
}
