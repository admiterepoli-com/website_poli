import { onCall } from 'firebase-functions/v2/https';
import type Stripe from 'stripe';

import type { BillingId, UserDoc } from '../../shared/firestore.js';

export type CheckoutSessionInput =
  { billing: BillingId; cancelPath?: string } | { simulationId: string; cancelPath?: string };

export interface CheckoutSessionResult {
  url: string;
}

export interface CheckoutCallableRequest {
  auth?:
    | {
        uid: string;
        token?: { email?: string | undefined };
      }
    | undefined;
  data: unknown;
}

export interface CheckoutUserDocRef {
  get(): Promise<{ exists: boolean; data(): UserDoc | undefined }>;
  set(data: Partial<UserDoc>, options: { merge: true }): Promise<unknown>;
}

export interface CheckoutFirestore {
  collection(path: 'users'): {
    doc(uid: string): CheckoutUserDocRef;
  };
}

export interface CheckoutStripeClient {
  customers: {
    create(params: Stripe.CustomerCreateParams): Promise<{ id: string }>;
  };
  prices: {
    list(params: Stripe.PriceListParams): Promise<{ data: readonly { id: string }[] }>;
  };
  checkout: {
    sessions: {
      create(params: Stripe.Checkout.SessionCreateParams): Promise<{ url: string | null }>;
    };
  };
}

export interface CheckoutDeps {
  db: CheckoutFirestore;
  stripe: CheckoutStripeClient;
  siteOrigin: string;
}

export async function handleCreateCheckoutSession(
  request: CheckoutCallableRequest,
  deps: CheckoutDeps,
): Promise<CheckoutSessionResult> {
  void request;
  void deps;
  throw new Error('not implemented');
}

export const createCheckoutSession = onCall(async () => {
  throw new Error('not implemented');
});
