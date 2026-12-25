import type { CheckoutSessionInput, CheckoutSessionResult } from '../../../shared/checkout';
import type { BillingId } from '../../types/firestore';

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
  void billing;
  void deps;
  throw new Error('not implemented');
}
