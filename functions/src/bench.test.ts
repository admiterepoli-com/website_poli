import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type Stripe from 'stripe';

import type { BillingId } from '../../shared/firestore.js';
import { handleCreateCheckoutSession } from './stripe-checkout.js';
import { handleStripeWebhook, type StripeWebhookUserWrite } from './stripe-webhook.js';

const OWN_BENCH = 'bench-own';
const OTHER_BENCH = 'bench-other';
const UID = 'uid-1';

function buildCheckoutEvent(metadata: Stripe.Metadata): Stripe.Event {
  return {
    id: 'evt_checkout',
    type: 'checkout.session.completed',
    created: 1_780_000_000,
    data: {
      object: {
        client_reference_id: UID,
        payment_status: 'paid',
        metadata: { billing: 'admitere', ...metadata },
      },
    },
  } as unknown as Stripe.Event;
}

function buildSubscriptionEvent(
  type: 'customer.subscription.updated' | 'customer.subscription.deleted',
  metadata: Stripe.Metadata,
): Stripe.Event {
  return {
    id: 'evt_subscription',
    type,
    created: 1_780_000_000,
    data: { object: { id: 'sub_1', status: 'canceled', metadata: { uid: UID, ...metadata } } },
  } as unknown as Stripe.Event;
}

async function deliver(
  event: Stripe.Event,
  benchId?: string,
): Promise<{ status: number; writes: StripeWebhookUserWrite[] }> {
  const writes: StripeWebhookUserWrite[] = [];
  let status = 0;
  await handleStripeWebhook(
    { method: 'POST', rawBody: Buffer.from(''), headers: { 'stripe-signature': 'valid' } },
    {
      status(code) {
        status = code;
        return { send: () => undefined };
      },
    },
    {
      db: {
        collection: () => ({
          doc: () => ({
            get: async () => ({
              exists: true,
              data: () => ({ status: 'paid', billing: 'monthly', stripeSubscriptionId: 'sub_1' }),
            }),
            set: async (data) => writes.push(data),
          }),
        }),
      },
      stripe: {
        webhooks: { constructEvent: () => event },
        subscriptions: { retrieve: () => assert.fail('no subscription lookup expected') },
      },
      webhookSecret: 'whsec_test',
      benchId,
    },
  );
  return { status, writes };
}

const purchaseEvents: Array<[string, (metadata: Stripe.Metadata) => Stripe.Event]> = [
  ['checkout.session.completed', buildCheckoutEvent],
  [
    'customer.subscription.updated',
    (metadata) => buildSubscriptionEvent('customer.subscription.updated', metadata),
  ],
  [
    'customer.subscription.deleted',
    (metadata) => buildSubscriptionEvent('customer.subscription.deleted', metadata),
  ],
];

for (const [type, buildEvent] of purchaseEvents) {
  describe(`${type} on a bench`, () => {
    it('is applied when it carries the id of this bench', async () => {
      const { status, writes } = await deliver(buildEvent({ bench_id: OWN_BENCH }), OWN_BENCH);
      assert.equal(status, 200);
      assert.equal(writes.length, 1);
    });

    it('is acknowledged and ignored when another bench created it', async () => {
      assert.deepEqual(await deliver(buildEvent({ bench_id: OTHER_BENCH }), OWN_BENCH), {
        status: 200,
        writes: [],
      });
    });

    it('is acknowledged and ignored when it carries no bench id', async () => {
      assert.deepEqual(await deliver(buildEvent({}), OWN_BENCH), { status: 200, writes: [] });
    });

    it('is applied in production, where no bench id is configured', async () => {
      assert.equal((await deliver(buildEvent({}))).writes.length, 1);
    });
  });
}

async function createdSession(
  billing: BillingId,
  benchId?: string,
): Promise<Stripe.Checkout.SessionCreateParams> {
  const sessions: Stripe.Checkout.SessionCreateParams[] = [];
  await handleCreateCheckoutSession(
    { auth: { uid: UID }, data: { billing } },
    {
      db: {
        collection: () => ({
          doc: () => ({
            get: async () => ({ exists: true, data: () => ({ stripeCustomerId: 'cus_1' }) }),
            set: async () => undefined,
          }),
        }),
      },
      stripe: {
        customers: { create: () => assert.fail('the customer already exists') },
        prices: { list: async () => ({ data: [{ id: 'price_1' }] }) },
        checkout: {
          sessions: {
            create: async (params) => {
              sessions.push(params);
              return { url: 'https://checkout.stripe.com/c/pay/cs_1' };
            },
          },
        },
      },
      siteOrigin: 'http://127.0.0.1:4421',
      benchId,
    },
  );
  const [session] = sessions;
  assert.ok(session);
  return session;
}

describe('Checkout Session bench id', () => {
  it('is on the session and on the subscription it creates', async () => {
    const session = await createdSession('monthly', OWN_BENCH);
    assert.deepEqual(session.metadata, { billing: 'monthly', bench_id: OWN_BENCH });
    assert.deepEqual(session.subscription_data, { metadata: { uid: UID, bench_id: OWN_BENCH } });
  });

  it('adds no subscription data to a Fixed-term plan', async () => {
    const session = await createdSession('admitere', OWN_BENCH);
    assert.deepEqual(session.metadata, { billing: 'admitere', bench_id: OWN_BENCH });
    assert.equal('subscription_data' in session, false);
  });

  it('is absent in production', async () => {
    const session = await createdSession('monthly');
    assert.deepEqual(session.metadata, { billing: 'monthly' });
    assert.deepEqual(session.subscription_data, { metadata: { uid: UID } });
  });
});
