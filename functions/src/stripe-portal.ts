import { HttpsError, onCall } from 'firebase-functions/v2/https';
import type Stripe from 'stripe';

import type { PortalSessionResult } from '../../shared/checkout.js';
import type { UserDoc } from '../../shared/firestore.js';
import { siteFirestore } from './firebase.js';
import { siteOrigin } from './site.js';
import { stripeClient, stripeSecretKey } from './stripe.js';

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
  { db, stripe, siteOrigin }: PortalDeps,
): Promise<PortalSessionResult> {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in to manage your payments.');

  const user = (await db.collection('users').doc(request.auth.uid).get()).data();
  if (!user?.stripeCustomerId) {
    throw new HttpsError('failed-precondition', 'This account has no Stripe payments.');
  }

  const { url } = await stripe.billingPortal.sessions.create({
    customer: user.stripeCustomerId,
    return_url: `${siteOrigin}/profil`,
    locale: 'ro',
  });
  return { url };
}

export const createPortalSession = onCall({ secrets: [stripeSecretKey] }, (request) =>
  handleCreatePortalSession(request, {
    db: siteFirestore(),
    stripe: stripeClient(),
    siteOrigin: siteOrigin.value(),
  }),
);
