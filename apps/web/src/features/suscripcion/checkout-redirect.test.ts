import { openCheckoutTab, sendToCheckout } from './checkout-redirect';

const CHECKOUT_URL = 'https://www.mercadopago.test/checkout/pay';

// window.location es inmutable en jsdom (no se puede espiar assign). jsdom no navega: reporta el
// intento con "Not implemented: navigation", y eso es lo que se verifica sin salir de la prueba.
let navigation: jest.SpyInstance;

beforeEach(() => {
  navigation = jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  navigation.mockRestore();
});

const navigationAttempts = () =>
  navigation.mock.calls.filter((args: unknown[]) =>
    String(args[0]).includes('Not implemented: navigation'),
  ).length;

describe('openCheckoutTab', () => {
  it('abre una pestaña en blanco para que el checkout se cargue después del clic', () => {
    const tab = { closed: false } as Window;
    const open = jest.spyOn(window, 'open').mockReturnValue(tab);

    expect(openCheckoutTab()).toBe(tab);
    expect(open).toHaveBeenCalledWith('about:blank', '_blank');
    open.mockRestore();
  });

  it('devuelve null si el navegador bloquea la pestaña', () => {
    const open = jest.spyOn(window, 'open').mockReturnValue(null);

    expect(openCheckoutTab()).toBeNull();
    open.mockRestore();
  });
});

describe('sendToCheckout', () => {
  it('manda el checkout a la pestaña abierta y corta el vínculo con Garita', () => {
    const tab = { closed: false, opener: window, location: { href: 'about:blank' } };

    expect(sendToCheckout(tab as unknown as Window, CHECKOUT_URL)).toBe(true);
    expect(tab.location.href).toBe(CHECKOUT_URL);
    expect(tab.opener).toBeNull();
    expect(navigationAttempts()).toBe(0);
  });

  it('sin pestaña, navega en esta misma ventana y lo informa', () => {
    expect(sendToCheckout(null, CHECKOUT_URL)).toBe(false);
    expect(navigationAttempts()).toBe(1);
  });

  it('si la pestaña ya fue cerrada, navega en esta misma ventana sin tocarla', () => {
    const tab = { closed: true, opener: window, location: { href: 'about:blank' } };

    expect(sendToCheckout(tab as unknown as Window, CHECKOUT_URL)).toBe(false);
    expect(navigationAttempts()).toBe(1);
    expect(tab.location.href).toBe('about:blank');
    expect(tab.opener).toBe(window);
  });
});
