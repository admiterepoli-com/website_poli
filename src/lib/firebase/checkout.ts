import { getFunctions, httpsCallable } from 'firebase/functions';

import type {
  CheckoutSessionInput,
  CheckoutSessionResult,
  PortalSessionResult,
  SimulationId,
} from '../../../shared/checkout';
import { app } from './app';
import { connectFunctionsToEmulator } from './bench';

const functions = getFunctions(app);
if (import.meta.env.MODE === 'bench') connectFunctionsToEmulator(functions);

const callCreateCheckoutSession = httpsCallable<CheckoutSessionInput, CheckoutSessionResult>(
  functions,
  'createCheckoutSession',
);

const createPortalSession = httpsCallable<undefined, PortalSessionResult>(functions, 'createPortalSession');

export async function createCheckoutSession(input: CheckoutSessionInput): Promise<CheckoutSessionResult> {
  const { data } = await callCreateCheckoutSession(input);
  return data;
}

export async function startSimulationCheckout(simulationId: SimulationId): Promise<void> {
  const cancelPath = window.location.pathname + window.location.search;
  const { url } = await createCheckoutSession({ simulationId, cancelPath });
  window.location.assign(url);
}

export async function openCustomerPortal(): Promise<void> {
  const { data } = await createPortalSession();
  window.location.assign(data.url);
}
