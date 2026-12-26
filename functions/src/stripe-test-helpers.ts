import assert from 'node:assert/strict';
import { mock } from 'node:test';

import { HttpsError } from 'firebase-functions/v2/https';
import Stripe from 'stripe';

import type { UserDoc } from '../../shared/firestore.js';
import type { CheckoutDeps, CheckoutStripeClient } from './stripe-checkout.js';
import type { StripeWebhookRequest, StripeWebhookResponse } from './stripe-webhook.js';

export const SITE_ORIGIN = 'https://admiterepoli.com';
export const WEBHOOK_SECRET = 'whsec_test_webhook_unit';

export const stripeSdk = new Stripe('sk_test_webhook_unit');

export class FakeUsersFirestore<Time, Write extends object> {
  readonly writes: Array<{ uid: string; data: Write }> = [];
  readonly users: Map<string, UserDoc<Time>>;

  constructor(users: Record<string, UserDoc<Time>> = {}) {
    this.users = new Map(Object.entries(users));
  }

  collection(path: 'users') {
    assert.equal(path, 'users');
    return {
      doc: (uid: string) => ({
        get: async () => {
          const doc = this.users.get(uid);
          return { exists: doc !== undefined, data: () => doc };
        },
        set: async (data: Write, options: { merge: true }) => {
          assert.deepEqual(options, { merge: true });
          this.writes.push({ uid, data });
          this.users.set(uid, { ...this.users.get(uid), ...data });
        },
      }),
    };
  }
}

export class FakeCheckoutStripe implements CheckoutStripeClient {
  readonly createdCustomers: Array<{
    params: Stripe.CustomerCreateParams;
    options: Stripe.RequestOptions | undefined;
  }> = [];
  readonly createdSessions: Stripe.Checkout.SessionCreateParams[] = [];
  readonly priceLookups: Stripe.PriceListParams[] = [];
  sessionUrl: string | null = 'https://checkout.stripe.com/c/pay/cs_test_123';

  constructor(private readonly hasPrices: boolean) {}

  readonly customers = {
    create: async (params: Stripe.CustomerCreateParams, options?: Stripe.RequestOptions) => {
      this.createdCustomers.push({ params, options });
      return { id: 'cus_new' };
    },
  };

  readonly prices = {
    list: async (params: Stripe.PriceListParams) => {
      this.priceLookups.push(params);
      const lookupKeys = this.hasPrices ? (params.lookup_keys ?? []) : [];
      return { data: lookupKeys.map((lookupKey) => ({ id: `price_of_${lookupKey}` })) };
    },
  };

  readonly checkout = {
    sessions: {
      create: async (params: Stripe.Checkout.SessionCreateParams) => {
        this.createdSessions.push(params);
        return { url: this.sessionUrl };
      },
    },
  };
}

export function makeCheckoutDeps(
  users: Record<string, UserDoc> = {},
  { hasPrices = true, ...options }: { hasPrices?: boolean; allowTestSimulation?: boolean } = {},
) {
  const db = new FakeUsersFirestore<unknown, Partial<UserDoc>>(users);
  const stripe = new FakeCheckoutStripe(hasPrices);
  const deps: CheckoutDeps = { db, stripe, siteOrigin: SITE_ORIGIN, ...options };
  return { deps, db, stripe };
}

export function assertHttpsErrorCode(error: unknown, expectedCode: string): true {
  assert.ok(error instanceof HttpsError, `expected HttpsError, got ${String(error)}`);
  assert.equal(error.code, expectedCode);
  return true;
}

function buildEvent(type: Stripe.Event.Type, object: unknown, created = 1_780_000_000): Stripe.Event {
  return { id: 'evt_test_1', object: 'event', type, created, data: { object } } as unknown as Stripe.Event;
}

export function buildUnknownEvent(): Stripe.Event {
  return buildEvent('payment_intent.created', { id: 'pi_test_1', object: 'payment_intent' });
}

export function buildCheckoutEvent(session: {
  uid: string | null;
  metadata: Stripe.Metadata;
  paymentStatus?: Stripe.Checkout.Session.PaymentStatus;
  subscriptionId?: string;
  created?: number;
}): Stripe.Event {
  return buildEvent(
    'checkout.session.completed',
    {
      id: 'cs_test_1',
      object: 'checkout.session',
      client_reference_id: session.uid,
      payment_status: session.paymentStatus ?? 'paid',
      subscription: session.subscriptionId ?? null,
      metadata: session.metadata,
    },
    session.created,
  );
}

export function buildSubscription(subscription: {
  id: string;
  uid: string | null;
  status: Stripe.Subscription.Status;
  periodEnd: number;
  cancelAtPeriodEnd?: boolean;
  cancelAt?: number;
}): Stripe.Subscription {
  return {
    id: subscription.id,
    object: 'subscription',
    status: subscription.status,
    cancel_at_period_end: subscription.cancelAtPeriodEnd ?? false,
    cancel_at: subscription.cancelAt ?? null,
    metadata: subscription.uid ? { uid: subscription.uid } : {},
    items: { data: [{ current_period_end: subscription.periodEnd }] },
  } as unknown as Stripe.Subscription;
}

export function buildSubscriptionEvent(
  type: 'customer.subscription.updated' | 'customer.subscription.deleted',
  subscription: Stripe.Subscription,
): Stripe.Event {
  return buildEvent(type, subscription);
}

export function buildRefundEvent({ refunded }: { refunded: boolean }): Stripe.Event {
  return buildEvent('charge.refunded', { id: 'ch_test_1', object: 'charge', refunded });
}

export function makeSignedRequest(event: Stripe.Event, secret = WEBHOOK_SECRET): StripeWebhookRequest {
  const payload = JSON.stringify(event);
  const signature = stripeSdk.webhooks.generateTestHeaderString({ payload, secret });
  return {
    method: 'POST',
    rawBody: Buffer.from(payload, 'utf8'),
    headers: { 'stripe-signature': signature },
  };
}

export function makeResponse(): { res: StripeWebhookResponse; sent: Array<{ code: number; body: string }> } {
  const sent: Array<{ code: number; body: string }> = [];
  return { sent, res: { status: (code) => ({ send: (body) => sent.push({ code, body }) }) } };
}

export async function countErrorLogs(run: () => Promise<unknown>): Promise<number> {
  const errorLog = mock.method(console, 'error', () => {});
  try {
    await run();
    return errorLog.mock.callCount();
  } finally {
    errorLog.mock.restore();
  }
}
