import type { BillingId } from '../../types/firestore';
import { auth } from './app';
import { runCheckoutFlow, type CheckoutFlowDeps, type CheckoutFlowOutcome } from './checkout-flow';
import { openModal } from './modal';

type StudentPlusCheckoutOptions = Pick<CheckoutFlowDeps, 'onError'> &
  Partial<Pick<CheckoutFlowDeps, 'openSignIn'>>;

export async function startStudentPlusCheckout(
  billing: BillingId,
  { onError, openSignIn = openModal }: StudentPlusCheckoutOptions,
): Promise<CheckoutFlowOutcome> {
  await auth.authStateReady();
  return runCheckoutFlow(billing, {
    isSignedIn: () => auth.currentUser !== null,
    openSignIn,
    getCancelPath: () => window.location.pathname + window.location.search,
    createSession: async (input) => {
      const { createCheckoutSession } = await import('./checkout');
      return createCheckoutSession(input);
    },
    redirect: (url) => window.location.assign(url),
    onError,
  });
}

function showCheckoutError(button: HTMLButtonElement, message: string): void {
  const box = document.createElement('div');
  box.className = 'auth-error checkout-error visible';
  box.setAttribute('role', 'alert');
  box.textContent = message;
  button.parentElement?.append(box);
}

/** Starts Checkout from a buy button outside the plan picker; a failure shows next to the button. */
export async function buyStudentPlus(
  button: HTMLButtonElement,
  billing: BillingId,
  openSignIn?: () => void,
): Promise<void> {
  button.disabled = true;
  button.parentElement?.querySelector('.checkout-error')?.remove();
  try {
    await startStudentPlusCheckout(billing, {
      onError: (message) => showCheckoutError(button, message),
      ...(openSignIn && { openSignIn }),
    });
  } finally {
    button.disabled = false;
  }
}
