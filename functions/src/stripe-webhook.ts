import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { onRequest } from 'firebase-functions/v2/https';
import type Stripe from 'stripe';

import type { SimulationId } from '../../shared/checkout.js';
import type { FixedTermBillingId, UserDoc } from '../../shared/firestore.js';
import { siteFirestore } from './firebase.js';
import { FIXED_TERM_ACCESS_ENDS, isFixedTermBilling } from './fixed-term-plans.js';
import { isSimulationId } from './paid-simulations.js';
import { findRefundedPurchase, type RefundedPurchase } from './stripe-refunds.js';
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

export interface SimulationPurchaseWrite {
  purchasedSimulations: string[] | FieldValue;
  status?: never;
}

export interface RefundPlanWrite {
  status: 'free';
  refundedAt: Timestamp;
}

export interface SimulationRefundWrite {
  purchasedSimulations: string[] | FieldValue;
  refundedAt: Timestamp;
  status?: never;
}

export type StripeWebhookUserWrite =
  | FixedTermPlanWrite
  | SubscriptionPlanWrite
  | SubscriptionEndedWrite
  | SimulationPurchaseWrite
  | RefundPlanWrite
  | SimulationRefundWrite;

export type { RefundedPurchase };

export interface StripeWebhookWrite {
  uid: string;
  data: StripeWebhookUserWrite;
  cancelSubscriptionId?: string;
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
    cancel?(id: string): Promise<unknown>;
  };
}

export interface StripeWebhookDeps {
  db: StripeWebhookFirestore;
  stripe: StripeWebhookStripeClient;
  webhookSecret: string | undefined;
  lookupRefundedPurchase?: (charge: Stripe.Charge) => Promise<RefundedPurchase | null>;
}

type UserLookup = UserDoc<Timestamp> | null;

function paidCheckoutSession(event: Stripe.Event): Stripe.Checkout.Session | null {
  if (event.type !== 'checkout.session.completed') return null;
  const session = event.data.object;
  return session.payment_status === 'paid' ? session : null;
}

function purchasedSubscriptionId(event: Stripe.Event): string | null {
  const session = paidCheckoutSession(event);
  if (session?.metadata?.['billing'] !== 'monthly' || !session.subscription) return null;
  return typeof session.subscription === 'string' ? session.subscription : session.subscription.id;
}

function eventUid(event: Stripe.Event): string | null {
  switch (event.type) {
    case 'checkout.session.completed':
      return event.data.object.client_reference_id || null;
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
      return event.data.object.metadata['uid'] || null;
    default:
      return null;
  }
}

function hasLongerAccess(user: UserLookup, accessUntil: Timestamp): boolean {
  return (
    user?.status === 'paid' &&
    user.accessUntil !== undefined &&
    user.accessUntil.toMillis() > accessUntil.toMillis()
  );
}

function planFixedTermPurchase(
  billing: FixedTermBillingId,
  paidAt: Timestamp,
  currentUser: UserLookup,
): FixedTermPlanWrite | null {
  const accessUntil = Timestamp.fromDate(FIXED_TERM_ACCESS_ENDS[billing]);
  const isAlreadyApplied = currentUser?.billing === billing && currentUser.paidAt?.isEqual(paidAt);
  if (isAlreadyApplied || hasLongerAccess(currentUser, accessUntil)) return null;
  return { status: 'paid', billing, accessUntil, paidAt };
}

function planSimulationPurchase(
  simulationId: SimulationId,
  currentUser: UserLookup,
): SimulationPurchaseWrite | null {
  if (currentUser?.purchasedSimulations?.includes(simulationId)) return null;
  return { purchasedSimulations: FieldValue.arrayUnion(simulationId) };
}

function subscriptionPlanWrite(
  subscription: Stripe.Subscription,
): SubscriptionPlanWrite | SubscriptionEndedWrite | null {
  switch (subscription.status) {
    case 'canceled':
    case 'unpaid':
      return { status: 'free' };
    case 'active':
    case 'past_due': {
      const periodEnd = subscription.items.data[0]?.current_period_end;
      if (periodEnd === undefined) throw new Error(`${subscription.id} has no billing period`);
      const willCancel = subscription.cancel_at_period_end || Boolean(subscription.cancel_at);
      return {
        status: willCancel ? 'pending_cancellation' : 'paid',
        billing: 'monthly',
        stripeSubscriptionId: subscription.id,
        accessUntil: Timestamp.fromMillis(periodEnd * 1000),
      };
    }
    default:
      return null;
  }
}

function planSubscriptionPurchase(
  subscription: Stripe.Subscription,
  paidAt: Timestamp,
  currentUser: UserLookup,
): SubscriptionPlanWrite | null {
  const write = subscriptionPlanWrite(subscription);
  if (!write || write.status === 'free' || hasLongerAccess(currentUser, write.accessUntil)) return null;
  return { ...write, paidAt };
}

function isOnSubscription(user: UserLookup, subscriptionId: string): user is UserDoc<Timestamp> {
  return (
    user?.billing === 'monthly' && user.stripeSubscriptionId === subscriptionId && user.status !== 'free'
  );
}

function planSubscriptionChange(
  subscription: Stripe.Subscription,
  currentUser: UserLookup,
): SubscriptionPlanWrite | SubscriptionEndedWrite | null {
  if (!isOnSubscription(currentUser, subscription.id)) return null;

  const write = subscriptionPlanWrite(subscription);
  const isFromEarlierPeriod =
    write !== null &&
    write.status !== 'free' &&
    currentUser.accessUntil !== undefined &&
    write.accessUntil.toMillis() < currentUser.accessUntil.toMillis();
  return isFromEarlierPeriod ? null : write;
}

function planUserWrite(
  event: Stripe.Event,
  currentUser: UserLookup,
  subscription: Stripe.Subscription | undefined,
): StripeWebhookUserWrite | null {
  if (event.type === 'customer.subscription.updated' || event.type === 'customer.subscription.deleted') {
    return planSubscriptionChange(event.data.object, currentUser);
  }
  const session = paidCheckoutSession(event);
  if (!session) return null;
  const simulationId = session.metadata?.['simulationId'];
  if (isSimulationId(simulationId)) return planSimulationPurchase(simulationId, currentUser);
  const paidAt = Timestamp.fromMillis(event.created * 1000);
  if (subscription) return planSubscriptionPurchase(subscription, paidAt, currentUser);
  const billing = session.metadata?.['billing'];
  return isFixedTermBilling(billing) ? planFixedTermPurchase(billing, paidAt, currentUser) : null;
}

function planRefund(
  purchase: RefundedPurchase,
  refundedAt: Timestamp,
  currentUser: UserLookup,
): StripeWebhookWrite | null {
  const { uid } = purchase;
  switch (purchase.kind) {
    case 'fixed_term': {
      const isCurrentPlan = currentUser?.status === 'paid' && currentUser.billing === purchase.billing;
      return isCurrentPlan ? { uid, data: { status: 'free', refundedAt } } : null;
    }
    case 'subscription': {
      const { subscriptionId } = purchase;
      return isOnSubscription(currentUser, subscriptionId)
        ? { uid, data: { status: 'free', refundedAt }, cancelSubscriptionId: subscriptionId }
        : null;
    }
    case 'simulation': {
      const { simulationId } = purchase;
      return currentUser?.purchasedSimulations?.includes(simulationId)
        ? { uid, data: { purchasedSimulations: FieldValue.arrayRemove(simulationId), refundedAt } }
        : null;
    }
  }
}

export function planStripeWebhookWrite(
  event: Stripe.Event,
  currentUser: UserDoc<Timestamp> | null,
  subscription?: Stripe.Subscription,
  refundedPurchase?: RefundedPurchase | null,
): StripeWebhookWrite | null {
  if (event.type === 'charge.refunded') {
    const isFullRefund = event.data.object.refunded;
    if (!isFullRefund || !refundedPurchase) return null;
    return planRefund(refundedPurchase, Timestamp.fromMillis(event.created * 1000), currentUser);
  }
  const uid = eventUid(event);
  const data = uid ? planUserWrite(event, currentUser, subscription) : null;
  return uid && data ? { uid, data } : null;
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

async function lookUpRefund(
  charge: Stripe.Charge,
  lookupRefundedPurchase: StripeWebhookDeps['lookupRefundedPurchase'],
): Promise<RefundedPurchase | null> {
  if (!lookupRefundedPurchase) throw new Error('lookupRefundedPurchase is not configured');
  return lookupRefundedPurchase(charge);
}

async function cancelSubscriptionNow(
  { subscriptions }: StripeWebhookStripeClient,
  subscriptionId: string,
): Promise<void> {
  if (!subscriptions.cancel) throw new Error('subscriptions.cancel is not configured');
  try {
    await subscriptions.cancel(subscriptionId);
  } catch (error) {
    const { status } = await subscriptions.retrieve(subscriptionId);
    if (status !== 'canceled') throw error;
  }
}

function describeChange(data: StripeWebhookUserWrite): string {
  if (data.status) return `status ${data.status}`;
  return 'refundedAt' in data ? 'simulation refund' : 'simulation purchase';
}

async function applyEvent(
  event: Stripe.Event,
  { db, stripe, lookupRefundedPurchase }: Pick<StripeWebhookDeps, 'db' | 'stripe' | 'lookupRefundedPurchase'>,
): Promise<void> {
  if (event.type === 'charge.refunded' && !event.data.object.refunded) {
    console.log(`[Stripe] ${event.id}: a partial refund changes nothing`);
    return;
  }
  const refundedPurchase =
    event.type === 'charge.refunded' ? await lookUpRefund(event.data.object, lookupRefundedPurchase) : null;
  const uid = refundedPurchase?.uid ?? eventUid(event);
  if (!uid) {
    if (event.type === 'charge.refunded') {
      console.log(`[Stripe] ${event.id}: charge.refunded matches no purchase to take back`);
    }
    if (paidCheckoutSession(event)) {
      console.error(`[Stripe] ${event.id}: paid Checkout Session without client_reference_id`);
    }
    return;
  }

  const subscriptionId = purchasedSubscriptionId(event);
  const subscription = subscriptionId ? await stripe.subscriptions.retrieve(subscriptionId) : undefined;

  const userRef = db.collection('users').doc(uid);
  const currentUser = (await userRef.get()).data() ?? null;
  const write = planStripeWebhookWrite(event, currentUser, subscription, refundedPurchase);
  if (!write) {
    console.log(`[Stripe] ${event.id}: ${event.type} changes nothing for uid ${uid}`);
    return;
  }
  if (write.cancelSubscriptionId) await cancelSubscriptionNow(stripe, write.cancelSubscriptionId);
  await userRef.set(write.data, { merge: true });
  console.log(`[Stripe] ${event.id}: ${describeChange(write.data)} applied for uid ${uid}`);
}

export async function handleStripeWebhook(
  req: StripeWebhookRequest,
  res: StripeWebhookResponse,
  { db, stripe, webhookSecret, lookupRefundedPurchase }: StripeWebhookDeps,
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
    await applyEvent(event, {
      db,
      stripe,
      ...(lookupRefundedPurchase && { lookupRefundedPurchase }),
    });
    res.status(200).send('OK');
  } catch (error) {
    console.error(`[Stripe] ${event.id} failed:`, error);
    res.status(500).send('Internal error');
  }
}

export const stripeWebhook = onRequest({ secrets: [stripeSecretKey, stripeWebhookSecret] }, (req, res) => {
  const stripe = stripeClient();
  return handleStripeWebhook(req, res, {
    db: siteFirestore(),
    stripe,
    webhookSecret: stripeWebhookSecret.value(),
    lookupRefundedPurchase: (charge) => findRefundedPurchase(stripe, charge),
  });
});
