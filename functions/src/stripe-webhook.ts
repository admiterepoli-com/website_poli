import type { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { onRequest } from 'firebase-functions/v2/https';
import type Stripe from 'stripe';

import type { UserDoc } from '../../shared/firestore.js';

export interface FixedTermPlanWrite {
  status: 'paid';
  billing: 'preadmitere' | 'admitere';
  accessUntil: Timestamp;
  paidAt: Timestamp | FieldValue;
}

export interface StripeWebhookWrite {
  uid: string;
  data: FixedTermPlanWrite;
}

export interface StripeWebhookUserDocRef {
  get(): Promise<{ exists: boolean; data(): UserDoc<Timestamp> | undefined }>;
  set(data: FixedTermPlanWrite, options: { merge: true }): Promise<unknown>;
}

export interface StripeWebhookFirestore {
  collection(path: 'users'): {
    doc(uid: string): StripeWebhookUserDocRef;
  };
}

export interface StripeWebhookRequest {
  method: string;
  rawBody: Buffer;
  headers: Record<string, string | string[] | undefined>;
}

export interface StripeWebhookResponse {
  status(code: number): { send(body: string): unknown };
}

export interface StripeWebhookDeps {
  db: StripeWebhookFirestore;
  stripe: Pick<Stripe, 'webhooks'>;
  webhookSecret: string | undefined;
}

export function planStripeWebhookWrite(
  event: Stripe.Event,
  currentUser: UserDoc<Timestamp> | null,
): StripeWebhookWrite | null {
  void event;
  void currentUser;
  throw new Error('not implemented');
}

export async function handleStripeWebhook(
  req: StripeWebhookRequest,
  res: StripeWebhookResponse,
  deps: StripeWebhookDeps,
): Promise<void> {
  void req;
  void res;
  void deps;
  throw new Error('not implemented');
}

export const stripeWebhook = onRequest(async (_req, res) => {
  res.status(501).send('not implemented');
});
