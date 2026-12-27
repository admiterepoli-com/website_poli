import type { SimulationId } from '../../../shared/checkout';
import { clearCheckoutError, showCheckoutError } from './checkout-error';
import { errorInfo, simulationCheckoutErrorMessage } from './errors';

export const BUY_SIMULATION_ATTR = 'data-buy-simulation';

export function isSoldSeparately(price: number | null): boolean {
  return price !== null && price > 0;
}

export function bindSimulationBuyButton(
  container: HTMLElement,
  simulationId: SimulationId,
  isSignedIn: boolean,
): void {
  const button = container.querySelector<HTMLButtonElement>(`button[${BUY_SIMULATION_ATTR}]`);
  button?.addEventListener('click', async () => {
    if (!isSignedIn) {
      window.openModal?.();
      return;
    }
    button.disabled = true;
    clearCheckoutError(button);
    try {
      const { startSimulationCheckout } = await import('./checkout');
      await startSimulationCheckout(simulationId);
    } catch (e) {
      console.error('[Checkout] Pagina de plată nu s-a deschis:', errorInfo(e).message);
      showCheckoutError(button, simulationCheckoutErrorMessage(e));
    } finally {
      button.disabled = false;
    }
  });
}

export function takeCheckoutReturn(): boolean {
  const url = new URL(window.location.href);
  if (url.searchParams.get('checkout') !== 'success') return false;
  url.searchParams.delete('checkout');
  history.replaceState(null, '', url);
  return true;
}
