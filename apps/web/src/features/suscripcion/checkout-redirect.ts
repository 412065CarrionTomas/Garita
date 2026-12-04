/**
 * Opens Mercado Pago's checkout in a new tab. The tab must be opened synchronously inside the
 * click (before awaiting the API), or popup blockers stop it.
 */
export function openCheckoutTab(): Window | null {
  return window.open('about:blank', '_blank');
}

/** Returns true when the checkout opened in the new tab, false when it fell back to this tab. */
export function sendToCheckout(
  tab: Window | null,
  url: string,
  navigate: (url: string) => void = (target) => {
    window.location.assign(target);
  },
): boolean {
  if (tab && !tab.closed) {
    // Cut the link back to Garita so the opened page can't navigate this tab (reverse tabnabbing).
    tab.opener = null;
    tab.location.href = url;
    return true;
  }
  navigate(url);
  return false;
}
