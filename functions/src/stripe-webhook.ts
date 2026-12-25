import { Timestamp } from 'firebase-admin/firestore';
import { onRequest } from 'firebase-functions/v2/https';
import type Stripe from 'stripe';

import type { FixedTermBillingId, UserDoc } from '../../shared/firestore.js';
import { siteFirestore } from './firebase.js';
import { FIXED_TERM_ACCESS_ENDS, isFixedTermBilling } from './fixed-term-plans.js';
import { stripeClient, stripeSecretKey, stripeWebhookSecret } from './stripe.js';

export interface FixedTermPlanWrite {
  status: 'paid';
  billing: FixedTermBillingId;
  accessUntil: Timestamp;
  paidAt: Timestamp;
}

export interface SubscriptionPlanWrite {
  status: 'paid' | 'pending_cancellation';
  billing: 'monthly';
  stripeSubscriptionId: string;
  accessUntil: Timestamp;
  paidAt?: Timestamp;
}

export interface SubscriptionEndedWrite {
  status: 'free';
}

export type StripeWebhookUserWrite = FixedTermPlanWrite | SubscriptionPlanWrite | SubscriptionEndedWrite;

export interface StripeWebhookWrite {
  uid: string;
  data: StripeWebhookUserWrite;
}

export interface StripeWebhookUserDocRef {
  get(): Promise<{ exists: boolean; data(): UserDoc<Timestamp> | undefined }>;
  set(data: StripeWebhookUserWrite, options: { merge: true }): Promise<unknown>;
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

export interface StripeWebhookStripeClient {
  webhooks: Pick<Stripe['webhooks'], 'constructEvent'>;
  subscriptions: {
    retrieve(id: string): Promise<Stripe.Subscription>;
  };
}

export interface StripeWebhookDeps {
  db: StripeWebhookFirestore;
  stripe: StripeWebhookStripeClient;
  webhookSecret: string | undefined;
}

interface FixedTermPurchase {
  uid: string | null;
  billing: FixedTermBillingId;
  paidAt: Timestamp;
}

function readFixedTermPurchase(event: Stripe.Event): FixedTermPurchase | null {
  if (event.type !== 'checkout.session.completed') return null;
  const session = event.data.object;
  const billing = session.metadata?.['billing'];
  if (session.payment_status !== 'paid' || !isFixedTermBilling(billing)) return null;
  return {
    uid: session.client_reference_id || null,
    billing,
    paidAt: Timestamp.fromMillis(event.created * 1000),
  };
}

export function planStripeWebhookWrite(
  event: Stripe.Event,
  currentUser: UserDoc<Timestamp> | null,
  subscription?: Stripe.Subscription,
): StripeWebhookWrite | null {
  void subscription;
  const purchase = readFixedTermPurchase(event);
  if (!purchase?.uid) return null;
  const { uid, billing, paidAt } = purchase;
  const accessUntil = Timestamp.fromDate(FIXED_TERM_ACCESS_ENDS[billing]);

  const isAlreadyApplied = currentUser?.billing === billing && currentUser.paidAt?.isEqual(paidAt);
  const hasLongerAccess =
    currentUser?.status === 'paid' &&
    currentUser.accessUntil !== undefined &&
    currentUser.accessUntil.toMillis() > accessUntil.toMillis();
  if (isAlreadyApplied || hasLongerAccess) return null;

  return { uid, data: { status: 'paid', billing, accessUntil, paidAt } };
}

function verifyEvent(
  req: StripeWebhookRequest,
  stripe: StripeWebhookDeps['stripe'],
  webhookSecret: string,
): Stripe.Event | null {
  const signature = req.headers['stripe-signature'];
  if (!signature) return null;
  try {
    return stripe.webhooks.constructEvent(req.rawBody, signature, webhookSecret);
  } catch (error) {
    console.warn('[Stripe] Signature check failed:', error instanceof Error ? error.message : error);
    return null;
  }
}

async function applyEvent(event: Stripe.Event, db: StripeWebhookFirestore): Promise<void> {
  const purchase = readFixedTermPurchase(event);
  if (!purchase) return;
  if (!purchase.uid) {
    console.error(`[Stripe] ${event.id}: paid Checkout Session without client_reference_id`);
    return;
  }

  const userRef = db.collection('users').doc(purchase.uid);
  const write = planStripeWebhookWrite(event, (await userRef.get()).data() ?? null);
  if (!write) {
    console.log(`[Stripe] ${event.id}: uid ${purchase.uid} already has this access`);
    return;
  }
  await userRef.set(write.data, { merge: true });
  console.log(`[Stripe] ${event.id}: status ${write.data.status} applied for uid ${write.uid}`);
}

export async function handleStripeWebhook(
  req: StripeWebhookRequest,
  res: StripeWebhookResponse,
  { db, stripe, webhookSecret }: StripeWebhookDeps,
): Promise<void> {
  if (req.method !== 'POST') {
    res.status(405).send('Method Not Allowed');
    return;
  }
  if (!webhookSecret) {
    console.error('[Stripe] STRIPE_WEBHOOK_SECRET is not set');
    res.status(500).send('Internal error');
    return;
  }

  const event = verifyEvent(req, stripe, webhookSecret);
  if (!event) {
    res.status(400).send('Invalid signature');
    return;
  }

  try {
    await applyEvent(event, db);
    res.status(200).send('OK');
  } catch (error) {
    console.error(`[Stripe] ${event.id} failed:`, error);
    res.status(500).send('Internal error');
  }
}

export const stripeWebhook = onRequest({ secrets: [stripeSecretKey, stripeWebhookSecret] }, (req, res) =>
  handleStripeWebhook(req, res, {
    db: siteFirestore(),
    stripe: stripeClient(),
    webhookSecret: stripeWebhookSecret.value(),
  }),
);
