import { fakeTab } from '@/test/fake-tab';
import { openCheckoutTab, sendToCheckout } from './checkout-redirect';

const CHECKOUT_URL = 'https://www.mercadopago.test/checkout/pay';

afterEach(() => {
  jest.restoreAllMocks();
});

describe('openCheckoutTab', () => {
  it('abre una pestaña en blanco para que el checkout se cargue después del clic', () => {
    const tab = fakeTab();
    const open = jest.spyOn(window, 'open').mockReturnValue(tab);

    expect(openCheckoutTab()).toBe(tab);
    expect(open).toHaveBeenCalledWith('about:blank', '_blank');
  });

  it('devuelve null si el navegador bloquea la pestaña', () => {
    jest.spyOn(window, 'open').mockReturnValue(null);

    expect(openCheckoutTab()).toBeNull();
  });
});

describe('sendToCheckout', () => {
  it('manda el checkout a la pestaña abierta y corta el vínculo con Garita', () => {
    const tab = fakeTab({ closed: false, opener: window });
    const navigate = jest.fn();

    expect(sendToCheckout(tab, CHECKOUT_URL, navigate)).toBe(true);
    expect(tab.location.href).toBe(CHECKOUT_URL);
    expect(tab.opener).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('sin pestaña, navega en esta misma ventana con la URL exacta y lo informa', () => {
    const navigate = jest.fn();

    expect(sendToCheckout(null, CHECKOUT_URL, navigate)).toBe(false);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith(CHECKOUT_URL);
  });

  it('si la pestaña ya fue cerrada, navega en esta misma ventana sin tocarla', () => {
    const tab = fakeTab({ closed: true, opener: window });
    const navigate = jest.fn();

    expect(sendToCheckout(tab, CHECKOUT_URL, navigate)).toBe(false);
    expect(navigate).toHaveBeenCalledWith(CHECKOUT_URL);
    expect(tab.location.href).toBe('about:blank');
    expect(tab.opener).toBe(window);
  });

  it('sin navigate usa window.location.assign, que jsdom no ejecuta y reporta en consola', () => {
    // window.location no se puede espiar en jsdom: solo se cubre el camino por defecto.
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    expect(sendToCheckout(null, CHECKOUT_URL)).toBe(false);
    const messages = consoleError.mock.calls.map((args: unknown[]) => String(args[0]));
    expect(messages.join('\n')).toContain('Not implemented: navigation');
  });
});
