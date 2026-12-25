import type { CheckoutSessionInput, CheckoutSessionResult } from '../../../shared/checkout';
import type { BillingId } from '../../types/firestore';
import { checkoutErrorMessage } from './errors';

export interface CheckoutFlowDeps {
  isSignedIn: () => boolean;
  openSignIn: () => void;
  getCancelPath: () => string;
  createSession: (input: CheckoutSessionInput) => Promise<CheckoutSessionResult>;
  redirect: (url: string) => void;
  onError: (message: string) => void;
}

export type CheckoutFlowOutcome = 'signed-out' | 'redirected' | 'error';

export async function runCheckoutFlow(
  billing: BillingId,
  deps: CheckoutFlowDeps,
): Promise<CheckoutFlowOutcome> {
  if (!deps.isSignedIn()) {
    deps.openSignIn();
    return 'signed-out';
  }
  try {
    const { url } = await deps.createSession({ billing, cancelPath: deps.getCancelPath() });
    deps.redirect(url);
    return 'redirected';
  } catch (e) {
    console.error('[Checkout] Pagina de plată nu s-a deschis:', e);
    deps.onError(checkoutErrorMessage(e));
    return 'error';
  }
}
