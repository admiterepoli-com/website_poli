import { defineString } from 'firebase-functions/params';
import { onCall } from 'firebase-functions/v2/https';
import type Stripe from 'stripe';

import type { PortalSessionResult } from '../../shared/checkout.js';
import type { UserDoc } from '../../shared/firestore.js';
import { siteFirestore } from './firebase.js';
import { stripeClient, stripeSecretKey } from './stripe.js';

const siteOrigin = defineString('SITE_ORIGIN', { default: 'https://admiterepoli.com' });

export interface PortalCallableRequest {
  auth?:
    | {
        uid: string;
      }
    | undefined;
}

export interface PortalUserDocRef {
  get(): Promise<{ exists: boolean; data(): UserDoc | undefined }>;
}

export interface PortalFirestore {
  collection(path: 'users'): {
    doc(uid: string): PortalUserDocRef;
  };
}

export interface PortalStripeClient {
  billingPortal: {
    sessions: {
      create(params: Stripe.BillingPortal.SessionCreateParams): Promise<{ url: string }>;
    };
  };
}

export interface PortalDeps {
  db: PortalFirestore;
  stripe: PortalStripeClient;
  siteOrigin: string;
}

export async function handleCreatePortalSession(
  request: PortalCallableRequest,
  deps: PortalDeps,
): Promise<PortalSessionResult> {
  void request;
  void deps;
  throw new Error('not implemented');
}

export const createPortalSession = onCall({ secrets: [stripeSecretKey] }, (request) =>
  handleCreatePortalSession(request, {
    db: siteFirestore(),
    stripe: stripeClient(),
    siteOrigin: siteOrigin.value(),
  }),
);
