import { getFunctions, httpsCallable } from 'firebase/functions';

import type {
  CheckoutSessionInput,
  CheckoutSessionResult,
  PortalSessionResult,
} from '../../../shared/checkout';
import type { BillingId } from '../../types/firestore';
import { app } from './app';
import { connectFunctionsToEmulator } from './bench';

const functions = getFunctions(app);
if (import.meta.env.MODE === 'bench') connectFunctionsToEmulator(functions);

const createCheckoutSession = httpsCallable<CheckoutSessionInput, CheckoutSessionResult>(
  functions,
  'createCheckoutSession',
);

const createPortalSession = httpsCallable<undefined, PortalSessionResult>(functions, 'createPortalSession');

export async function startCheckout(billing: BillingId): Promise<void> {
  const cancelPath = window.location.pathname + window.location.search;
  const { data } = await createCheckoutSession({ billing, cancelPath });
  window.location.assign(data.url);
}

export async function openCustomerPortal(): Promise<void> {
  const { data } = await createPortalSession();
  window.location.assign(data.url);
}
