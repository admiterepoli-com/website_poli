import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { Timestamp } from 'firebase-admin/firestore';
import type Stripe from 'stripe';

import type { UserDoc } from '../../shared/firestore.js';
import type { RefundedPurchase } from './stripe-refunds.js';
import {
  buildCheckoutEvent,
  buildRefundEvent,
  buildSubscription,
  buildUnknownEvent,
  countErrorLogs,
  FakeUsersFirestore,
  makeResponse,
  makeSignedRequest,
  stripeSdk,
  WEBHOOK_SECRET,
} from './stripe-test-helpers.js';
import {
  handleStripeWebhook,
  type StripeWebhookDeps,
  type StripeWebhookRequest,
  type StripeWebhookUserWrite,
} from './stripe-webhook.js';

const UID = 'uid-1';
const LUNAR = buildSubscription({ id: 'sub_1', uid: UID, status: 'active', periodEnd: 1_782_000_000 });
const PREADMITERE_PURCHASE = buildCheckoutEvent({ uid: UID, metadata: { billing: 'preadmitere' } });
const FULL_REFUND = buildRefundEvent({ refunded: true });

function makeWebhookDeps({
  user = { status: 'free' },
  subscription = LUNAR,
  refundedPurchase = null,
  cancelFails = false,
}: {
  user?: UserDoc<Timestamp>;
  subscription?: Stripe.Subscription;
  refundedPurchase?: RefundedPurchase | null;
  cancelFails?: boolean;
} = {}) {
  const db = new FakeUsersFirestore<Timestamp, StripeWebhookUserWrite>({ [UID]: user });
  const stripeCalls: string[] = [];
  const deps: StripeWebhookDeps = {
    db,
    stripe: {
      webhooks: stripeSdk.webhooks,
      subscriptions: {
        retrieve: async (id) => {
          stripeCalls.push(`retrieve ${id}`);
          return subscription;
        },
        cancel: async (id) => {
          stripeCalls.push(`cancel ${id}`);
          if (cancelFails) throw new Error('Stripe did not cancel');
        },
      },
    },
    webhookSecret: WEBHOOK_SECRET,
    lookupRefundedPurchase: async ({ id }) => {
      stripeCalls.push(`look up ${id}`);
      return refundedPurchase;
    },
  };
  return { deps, db, stripeCalls };
}

async function deliver(request: StripeWebhookRequest, deps: StripeWebhookDeps): Promise<number | undefined> {
  const { res, sent } = makeResponse();
  await handleStripeWebhook(request, res, deps);
  assert.equal(sent.length, 1);
  return sent[0]?.code;
}

describe('handleStripeWebhook', () => {
  it('applies a signed purchase once, even when Stripe delivers it twice', async () => {
    const { deps, db, stripeCalls } = makeWebhookDeps();

    assert.equal(await deliver(makeSignedRequest(PREADMITERE_PURCHASE), deps), 200);
    assert.equal(await deliver(makeSignedRequest(PREADMITERE_PURCHASE), deps), 200);

    assert.equal(db.writes.length, 1);
    assert.equal(db.users.get(UID)?.status, 'paid');
    assert.equal(db.users.get(UID)?.billing, 'preadmitere');
    assert.deepEqual(stripeCalls, []);
  });

  it('reads the subscription from Stripe for a Lunar purchase', async () => {
    const { deps, db, stripeCalls } = makeWebhookDeps();
    const event = buildCheckoutEvent({
      uid: UID,
      metadata: { billing: 'monthly' },
      subscriptionId: 'sub_1',
    });

    assert.equal(await deliver(makeSignedRequest(event), deps), 200);

    assert.deepEqual(stripeCalls, ['retrieve sub_1']);
    assert.equal(db.users.get(UID)?.stripeSubscriptionId, 'sub_1');
  });

  it('answers 200 and writes nothing for an event it does not handle', async () => {
    const { deps, db } = makeWebhookDeps();
    assert.equal(await deliver(makeSignedRequest(buildUnknownEvent()), deps), 200);
    assert.deepEqual(db.writes, []);
  });

  it('logs a paid Checkout Session that names no account', async () => {
    const { deps, db } = makeWebhookDeps();
    const event = buildCheckoutEvent({ uid: null, metadata: { billing: 'preadmitere' } });

    const errorLogs = await countErrorLogs(async () => {
      assert.equal(await deliver(makeSignedRequest(event), deps), 200);
    });
    assert.equal(errorLogs, 1);
    assert.deepEqual(db.writes, []);
  });

  const tamperedRequest = makeSignedRequest(PREADMITERE_PURCHASE);
  tamperedRequest.rawBody = Buffer.concat([tamperedRequest.rawBody, Buffer.from(' ')]);
  for (const { name, request, code, webhookSecret = WEBHOOK_SECRET } of [
    {
      name: 'a signature made with another secret',
      request: makeSignedRequest(PREADMITERE_PURCHASE, 'whsec_wrong_secret'),
      code: 400,
    },
    { name: 'a tampered body', request: tamperedRequest, code: 400 },
    { name: 'a missing signature', request: { ...tamperedRequest, headers: {} }, code: 400 },
    { name: 'a GET request', request: { ...tamperedRequest, method: 'GET' }, code: 405 },
    {
      name: 'a deployment without STRIPE_WEBHOOK_SECRET',
      request: makeSignedRequest(PREADMITERE_PURCHASE),
      code: 500,
      webhookSecret: '',
    },
  ]) {
    it(`answers ${code} and writes nothing for ${name}`, async () => {
      const { deps, db } = makeWebhookDeps();
      await countErrorLogs(async () => {
        assert.equal(await deliver(request, { ...deps, webhookSecret }), code);
      });
      assert.deepEqual(db.writes, []);
    });
  }

  it('answers 500 when Firestore fails, so Stripe retries', async () => {
    const { deps } = makeWebhookDeps();
    const failingDb: StripeWebhookDeps['db'] = {
      collection: () => ({
        doc: () => ({
          get: async () => ({ exists: false, data: () => undefined }),
          set: async () => {
            throw new Error('Firestore is unavailable');
          },
        }),
      }),
    };

    const errorLogs = await countErrorLogs(async () => {
      assert.equal(await deliver(makeSignedRequest(PREADMITERE_PURCHASE), { ...deps, db: failingDb }), 500);
    });
    assert.equal(errorLogs, 1);
  });
});

describe('handleStripeWebhook: refunds', () => {
  const lunarBuyer: UserDoc<Timestamp> = {
    status: 'paid',
    billing: 'monthly',
    stripeSubscriptionId: 'sub_1',
  };
  const lunarPurchase: RefundedPurchase = { kind: 'subscription', uid: UID, subscriptionId: 'sub_1' };

  it('looks up the refunded purchase, cancels its subscription and ends the access once', async () => {
    const { deps, db, stripeCalls } = makeWebhookDeps({ user: lunarBuyer, refundedPurchase: lunarPurchase });

    assert.equal(await deliver(makeSignedRequest(FULL_REFUND), deps), 200);
    assert.equal(await deliver(makeSignedRequest(FULL_REFUND), deps), 200);

    assert.deepEqual(stripeCalls, ['look up ch_test_1', 'cancel sub_1', 'look up ch_test_1']);
    assert.equal(db.writes.length, 1);
    assert.equal(db.users.get(UID)?.status, 'free');
  });

  it('saves a simulation purchase and a simulation refund without cancelling anything', async () => {
    const { deps, db, stripeCalls } = makeWebhookDeps({
      user: { status: 'free', purchasedSimulations: ['simulation_test'] },
      refundedPurchase: { kind: 'simulation', uid: UID, simulationId: 'simulation_test' },
    });
    const purchase = buildCheckoutEvent({ uid: 'uid-2', metadata: { simulationId: 'simulation_test' } });

    assert.equal(await deliver(makeSignedRequest(purchase), deps), 200);
    assert.equal(await deliver(makeSignedRequest(FULL_REFUND), deps), 200);

    assert.deepEqual(
      db.writes.map(({ uid, data }) => [uid, Object.keys(data)]),
      [
        ['uid-2', ['purchasedSimulations']],
        [UID, ['purchasedSimulations', 'refundedAt']],
      ],
    );
    assert.deepEqual(stripeCalls, ['look up ch_test_1']);
  });

  it('skips the lookup for a partial refund', async () => {
    const { deps, db, stripeCalls } = makeWebhookDeps({ user: lunarBuyer, refundedPurchase: lunarPurchase });

    assert.equal(await deliver(makeSignedRequest(buildRefundEvent({ refunded: false })), deps), 200);
    assert.deepEqual(stripeCalls, []);
    assert.deepEqual(db.writes, []);
  });

  it('answers 200 and writes nothing when the refund matches no purchase', async () => {
    const { deps, db } = makeWebhookDeps({ user: lunarBuyer, refundedPurchase: null });

    assert.equal(await deliver(makeSignedRequest(FULL_REFUND), deps), 200);
    assert.deepEqual(db.writes, []);
  });

  for (const { name, status, code, storedStatus } of [
    {
      name: 'ends the access when the subscription was already cancelled',
      status: 'canceled',
      code: 200,
      storedStatus: 'free',
    },
    {
      name: 'answers 500 and keeps the access when Stripe could not cancel',
      status: 'active',
      code: 500,
      storedStatus: 'paid',
    },
  ] as const) {
    it(name, async () => {
      const { deps, db } = makeWebhookDeps({
        user: lunarBuyer,
        refundedPurchase: lunarPurchase,
        subscription: { ...LUNAR, status },
        cancelFails: true,
      });

      await countErrorLogs(async () => {
        assert.equal(await deliver(makeSignedRequest(FULL_REFUND), deps), code);
      });
      assert.equal(db.users.get(UID)?.status, storedStatus);
    });
  }
});
