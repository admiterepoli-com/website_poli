import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

import { Timestamp } from 'firebase-admin/firestore';
import Stripe from 'stripe';

import type { UserDoc } from '../../shared/firestore.js';
import {
  handleStripeWebhook,
  planStripeWebhookWrite,
  type RefundedPurchase,
  type StripeWebhookDeps,
  type StripeWebhookFirestore,
  type StripeWebhookRequest,
  type StripeWebhookResponse,
  type StripeWebhookUserWrite,
} from './stripe-webhook.js';
import { applyWebhookWrite, DEFAULT_KNOWN_SIMULATION_IDS } from './stripe-webhook-test-helpers.js';

const WEBHOOK_SECRET = 'whsec_test_refund_secret';
const stripeClient = new Stripe('sk_test_webhook_refund_unit');

const PREADMITERE_END = Timestamp.fromDate(new Date('2027-04-05T23:59:59+03:00'));
const ADMITERE_END = Timestamp.fromDate(new Date('2027-07-31T23:59:59+03:00'));
const PERIOD_END = Timestamp.fromMillis(1_782_000_000 * 1000);
const PAID_AT = Timestamp.fromMillis(1_780_000_000 * 1000);

function buildChargeRefundedEvent(options: {
  chargeId?: string;
  paymentIntentId?: string;
  customerId?: string;
  amount?: number;
  amountRefunded?: number;
  refunded?: boolean;
  chargeCreated?: number;
  eventCreated?: number;
  eventId?: string;
}): Stripe.Event {
  const amount = options.amount ?? 48_000;
  const refunded = options.refunded ?? true;
  const amountRefunded = options.amountRefunded ?? (refunded ? amount : Math.floor(amount / 2));
  return {
    id: options.eventId ?? 'evt_refund_1',
    object: 'event',
    api_version: '2026-03-25.dahlia',
    created: options.eventCreated ?? 1_780_003_600,
    livemode: false,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    type: 'charge.refunded',
    data: {
      object: {
        id: options.chargeId ?? 'ch_test_1',
        object: 'charge',
        amount,
        amount_refunded: amountRefunded,
        refunded,
        created: options.chargeCreated ?? 1_780_000_000,
        customer: options.customerId ?? 'cus_test_1',
        payment_intent: options.paymentIntentId ?? 'pi_test_1',
        metadata: {},
      } as unknown as Stripe.Charge,
    },
  } as Stripe.Event;
}

class FakeWebhookFirestore implements StripeWebhookFirestore {
  readonly writes: Array<{ uid: string; data: StripeWebhookUserWrite }> = [];
  readonly users: Map<string, UserDoc<Timestamp>>;

  constructor(initial: Record<string, UserDoc<Timestamp>> = {}) {
    this.users = new Map(Object.entries(initial));
  }

  collection(path: 'users') {
    assert.equal(path, 'users');
    return {
      doc: (uid: string) => ({
        get: async () => {
          const doc = this.users.get(uid);
          return { exists: doc !== undefined, data: () => doc };
        },
        set: async (data: StripeWebhookUserWrite, options: { merge: true }) => {
          assert.deepEqual(options, { merge: true });
          this.writes.push({ uid, data });
          const next = applyWebhookWrite(this.users.get(uid) ?? null, data, DEFAULT_KNOWN_SIMULATION_IDS);
          this.users.set(uid, next);
        },
      }),
    };
  }
}

function makeSignedRequest(event: Stripe.Event, secret = WEBHOOK_SECRET): StripeWebhookRequest {
  const payload = JSON.stringify(event);
  const signature = stripeClient.webhooks.generateTestHeaderString({ payload, secret });
  return {
    method: 'POST',
    rawBody: Buffer.from(payload, 'utf8'),
    headers: { 'stripe-signature': signature },
  };
}

function makeResponse(): { res: StripeWebhookResponse; status: number; body: string } {
  const state = { status: 0, body: '' };
  const res: StripeWebhookResponse = {
    status(code: number) {
      state.status = code;
      return {
        send(body: string) {
          state.body = body;
          return res;
        },
      };
    },
  };
  return {
    res,
    get status() {
      return state.status;
    },
    get body() {
      return state.body;
    },
  };
}

describe('planStripeWebhookWrite (refunds)', () => {
  it('sets a Fixed-term Admitere account to Free and records refundedAt on full refund', () => {
    const event = buildChargeRefundedEvent({ amount: 48_000, amountRefunded: 48_000, refunded: true });
    const currentUser: UserDoc<Timestamp> = {
      status: 'paid',
      billing: 'admitere',
      accessUntil: ADMITERE_END,
      paidAt: PAID_AT,
    };
    const purchase: RefundedPurchase = { kind: 'fixed_term', uid: 'uid-adm', billing: 'admitere' };

    const write = planStripeWebhookWrite(event, currentUser, undefined, purchase);
    assert.ok(write);
    assert.equal(write.uid, 'uid-adm');
    assert.equal(write.cancelSubscriptionId, undefined);
    assert.equal(write.data.status, 'free');
    assert.ok('refundedAt' in write.data && write.data.refundedAt instanceof Timestamp);

    const after = applyWebhookWrite(currentUser, write.data);
    assert.equal(after.status, 'free');
    assert.ok(after.refundedAt instanceof Timestamp);
  });

  it('sets a Fixed-term Preadmitere account to Free and leaves purchasedSimulations alone', () => {
    const event = buildChargeRefundedEvent({ amount: 34_500, amountRefunded: 34_500, refunded: true });
    const currentUser: UserDoc<Timestamp> = {
      status: 'paid',
      billing: 'preadmitere',
      accessUntil: PREADMITERE_END,
      paidAt: PAID_AT,
      purchasedSimulations: ['simulation_test'],
    };
    const purchase: RefundedPurchase = { kind: 'fixed_term', uid: 'uid-pre', billing: 'preadmitere' };

    const write = planStripeWebhookWrite(event, currentUser, undefined, purchase);
    assert.ok(write);
    assert.equal(write.uid, 'uid-pre');
    assert.equal(write.cancelSubscriptionId, undefined);
    assert.equal(write.data.status, 'free');
    assert.ok('refundedAt' in write.data && write.data.refundedAt instanceof Timestamp);

    const after = applyWebhookWrite(currentUser, write.data);
    assert.equal(after.status, 'free');
    assert.deepEqual(after.purchasedSimulations, ['simulation_test']);
  });

  it('sets a Lunar account to Free, records refundedAt, and requests immediate subscription cancellation', () => {
    const event = buildChargeRefundedEvent({ amount: 9_200, amountRefunded: 9_200, refunded: true });
    const currentUser: UserDoc<Timestamp> = {
      status: 'paid',
      billing: 'monthly',
      stripeSubscriptionId: 'sub_lunar_1',
      accessUntil: PERIOD_END,
      paidAt: PAID_AT,
    };
    const purchase: RefundedPurchase = {
      kind: 'subscription',
      uid: 'uid-sub',
      subscriptionId: 'sub_lunar_1',
    };

    const write = planStripeWebhookWrite(event, currentUser, undefined, purchase);
    assert.ok(write);
    assert.equal(write.uid, 'uid-sub');
    assert.equal(write.cancelSubscriptionId, 'sub_lunar_1');
    assert.equal(write.data.status, 'free');
    assert.ok('refundedAt' in write.data && write.data.refundedAt instanceof Timestamp);
  });

  it('sets a Pending-cancellation Lunar account to Free and cancels the subscription immediately', () => {
    const event = buildChargeRefundedEvent({ amount: 9_200, amountRefunded: 9_200, refunded: true });
    const currentUser: UserDoc<Timestamp> = {
      status: 'pending_cancellation',
      billing: 'monthly',
      stripeSubscriptionId: 'sub_lunar_2',
      accessUntil: PERIOD_END,
      paidAt: PAID_AT,
    };
    const purchase: RefundedPurchase = {
      kind: 'subscription',
      uid: 'uid-pending',
      subscriptionId: 'sub_lunar_2',
    };

    const write = planStripeWebhookWrite(event, currentUser, undefined, purchase);
    assert.ok(write);
    assert.equal(write.uid, 'uid-pending');
    assert.equal(write.cancelSubscriptionId, 'sub_lunar_2');
    assert.equal(write.data.status, 'free');
    assert.ok('refundedAt' in write.data && write.data.refundedAt instanceof Timestamp);
  });

  it('removes a refunded simulation from purchasedSimulations and leaves Student Plus and other simulations alone', () => {
    const event = buildChargeRefundedEvent({ amount: 1_000, amountRefunded: 1_000, refunded: true });
    const currentUser: UserDoc<Timestamp> = {
      status: 'paid',
      billing: 'admitere',
      accessUntil: ADMITERE_END,
      paidAt: PAID_AT,
      purchasedSimulations: ['simulare_09_05', 'simulation_test'],
    };
    const purchase: RefundedPurchase = {
      kind: 'simulation',
      uid: 'uid-sim',
      simulationId: 'simulation_test',
    };

    const write = planStripeWebhookWrite(event, currentUser, undefined, purchase);
    assert.ok(write);
    assert.equal(write.uid, 'uid-sim');
    assert.equal(write.cancelSubscriptionId, undefined);
    assert.equal(write.data.status, undefined);
    assert.ok('purchasedSimulations' in write.data);
    assert.ok('refundedAt' in write.data && write.data.refundedAt instanceof Timestamp);

    const after = applyWebhookWrite(currentUser, write.data);
    assert.deepEqual(after.purchasedSimulations, ['simulare_09_05']);
    assert.equal(after.status, 'paid');
    assert.equal(after.billing, 'admitere');
    assert.equal(after.accessUntil?.toMillis(), ADMITERE_END.toMillis());
    assert.ok(after.refundedAt instanceof Timestamp);
  });

  it('removes a refunded simulation on a Free account and records refundedAt', () => {
    const event = buildChargeRefundedEvent({ amount: 1_000, amountRefunded: 1_000, refunded: true });
    const currentUser: UserDoc<Timestamp> = {
      status: 'free',
      purchasedSimulations: ['simulation_test'],
    };
    const purchase: RefundedPurchase = {
      kind: 'simulation',
      uid: 'uid-free-sim',
      simulationId: 'simulation_test',
    };

    const write = planStripeWebhookWrite(event, currentUser, undefined, purchase);
    assert.ok(write);
    assert.equal(write.uid, 'uid-free-sim');
    assert.ok('purchasedSimulations' in write.data);
    assert.ok('refundedAt' in write.data && write.data.refundedAt instanceof Timestamp);

    const after = applyWebhookWrite(currentUser, write.data);
    assert.deepEqual(after.purchasedSimulations, []);
    assert.equal(after.status, 'free');
    assert.ok(after.refundedAt instanceof Timestamp);
  });

  it('returns null for partial refunds across fixed-term, subscription, and simulation purchases', () => {
    const partialEvent = buildChargeRefundedEvent({
      amount: 48_000,
      amountRefunded: 24_000,
      refunded: false,
    });

    assert.equal(
      planStripeWebhookWrite(
        partialEvent,
        { status: 'paid', billing: 'admitere', accessUntil: ADMITERE_END, paidAt: PAID_AT },
        undefined,
        { kind: 'fixed_term', uid: 'uid-adm', billing: 'admitere' },
      ),
      null,
    );

    assert.equal(
      planStripeWebhookWrite(
        partialEvent,
        {
          status: 'paid',
          billing: 'monthly',
          stripeSubscriptionId: 'sub_lunar_1',
          accessUntil: PERIOD_END,
          paidAt: PAID_AT,
        },
        undefined,
        { kind: 'subscription', uid: 'uid-sub', subscriptionId: 'sub_lunar_1' },
      ),
      null,
    );

    assert.equal(
      planStripeWebhookWrite(
        partialEvent,
        { status: 'free', purchasedSimulations: ['simulation_test'] },
        undefined,
        { kind: 'simulation', uid: 'uid-sim', simulationId: 'simulation_test' },
      ),
      null,
    );
  });

  it('returns null on duplicate charge.refunded events for fixed-term, subscription, and simulation purchases', () => {
    const fixedTermEvent = buildChargeRefundedEvent({ eventId: 'evt_dup_ft' });
    const fixedTermUser: UserDoc<Timestamp> = {
      status: 'paid',
      billing: 'admitere',
      accessUntil: ADMITERE_END,
      paidAt: PAID_AT,
    };
    const fixedTermPurchase: RefundedPurchase = {
      kind: 'fixed_term',
      uid: 'uid-dup-ft',
      billing: 'admitere',
    };
    const firstFt = planStripeWebhookWrite(fixedTermEvent, fixedTermUser, undefined, fixedTermPurchase);
    assert.ok(firstFt);
    const afterFt = applyWebhookWrite(fixedTermUser, firstFt.data);
    assert.equal(planStripeWebhookWrite(fixedTermEvent, afterFt, undefined, fixedTermPurchase), null);

    const subEvent = buildChargeRefundedEvent({
      eventId: 'evt_dup_sub',
      amount: 9_200,
      amountRefunded: 9_200,
    });
    const subUser: UserDoc<Timestamp> = {
      status: 'paid',
      billing: 'monthly',
      stripeSubscriptionId: 'sub_dup_1',
      accessUntil: PERIOD_END,
      paidAt: PAID_AT,
    };
    const subPurchase: RefundedPurchase = {
      kind: 'subscription',
      uid: 'uid-dup-sub',
      subscriptionId: 'sub_dup_1',
    };
    const firstSub = planStripeWebhookWrite(subEvent, subUser, undefined, subPurchase);
    assert.ok(firstSub);
    const afterSub = applyWebhookWrite(subUser, firstSub.data);
    assert.equal(planStripeWebhookWrite(subEvent, afterSub, undefined, subPurchase), null);

    const simEvent = buildChargeRefundedEvent({
      eventId: 'evt_dup_sim',
      amount: 1_000,
      amountRefunded: 1_000,
    });
    const simUser: UserDoc<Timestamp> = {
      status: 'free',
      purchasedSimulations: ['simulation_test'],
    };
    const simPurchase: RefundedPurchase = {
      kind: 'simulation',
      uid: 'uid-dup-sim',
      simulationId: 'simulation_test',
    };
    const firstSim = planStripeWebhookWrite(simEvent, simUser, undefined, simPurchase);
    assert.ok(firstSim);
    const afterSim = applyWebhookWrite(simUser, firstSim.data);
    assert.equal(planStripeWebhookWrite(simEvent, afterSim, undefined, simPurchase), null);
  });

  it('returns null when the refunded payment is one the account no longer relies on', () => {
    const event = buildChargeRefundedEvent({ amount: 34_500, amountRefunded: 34_500, refunded: true });

    assert.equal(
      planStripeWebhookWrite(
        event,
        { status: 'paid', billing: 'admitere', accessUntil: ADMITERE_END, paidAt: PAID_AT },
        undefined,
        { kind: 'fixed_term', uid: 'uid-1', billing: 'preadmitere' },
      ),
      null,
    );

    assert.equal(
      planStripeWebhookWrite(
        event,
        {
          status: 'paid',
          billing: 'monthly',
          stripeSubscriptionId: 'sub_new',
          accessUntil: PERIOD_END,
          paidAt: PAID_AT,
        },
        undefined,
        { kind: 'fixed_term', uid: 'uid-2', billing: 'admitere' },
      ),
      null,
    );

    assert.equal(
      planStripeWebhookWrite(
        event,
        {
          status: 'paid',
          billing: 'monthly',
          stripeSubscriptionId: 'sub_new',
          accessUntil: PERIOD_END,
          paidAt: PAID_AT,
        },
        undefined,
        { kind: 'subscription', uid: 'uid-3', subscriptionId: 'sub_old' },
      ),
      null,
    );

    assert.equal(
      planStripeWebhookWrite(
        event,
        { status: 'paid', billing: 'admitere', accessUntil: ADMITERE_END, paidAt: PAID_AT },
        undefined,
        { kind: 'subscription', uid: 'uid-4', subscriptionId: 'sub_old' },
      ),
      null,
    );

    assert.equal(
      planStripeWebhookWrite(
        event,
        { status: 'paid', billing: 'admitere', purchasedSimulations: ['simulare_09_05'] },
        undefined,
        { kind: 'simulation', uid: 'uid-5', simulationId: 'simulation_test' },
      ),
      null,
    );

    assert.equal(
      planStripeWebhookWrite(event, null, undefined, {
        kind: 'fixed_term',
        uid: 'uid-missing',
        billing: 'admitere',
      }),
      null,
    );
    assert.equal(
      planStripeWebhookWrite(
        event,
        { status: 'paid', billing: 'admitere', accessUntil: ADMITERE_END, paidAt: PAID_AT },
        undefined,
        null,
      ),
      null,
    );
  });
});

describe('handleStripeWebhook (signed charge.refunded events)', () => {
  function makeDeps(options: {
    initial?: Record<string, UserDoc<Timestamp>>;
    purchase?: RefundedPurchase | null;
    failCancel?: boolean;
  }): {
    deps: StripeWebhookDeps;
    db: FakeWebhookFirestore;
    canceledIds: string[];
    lookedUpChargeIds: string[];
  } {
    const db = new FakeWebhookFirestore(options.initial ?? {});
    const canceledIds: string[] = [];
    const lookedUpChargeIds: string[] = [];
    const deps: StripeWebhookDeps = {
      db,
      stripe: {
        webhooks: stripeClient.webhooks,
        subscriptions: {
          retrieve: async (id: string) => {
            throw new Error(`unexpected subscription retrieve: ${id}`);
          },
          cancel: async (id: string) => {
            canceledIds.push(id);
            if (options.failCancel) throw new Error('stripe cancel failed');
            return { id, status: 'canceled' };
          },
        },
      },
      webhookSecret: WEBHOOK_SECRET,
      lookupRefundedPurchase: async (charge: Stripe.Charge) => {
        lookedUpChargeIds.push(charge.id);
        return options.purchase ?? null;
      },
    };
    return { deps, db, canceledIds, lookedUpChargeIds };
  }

  it('verifies signed charge.refunded for Admitere and sets the account Free with refundedAt', async () => {
    const { deps, db, canceledIds, lookedUpChargeIds } = makeDeps({
      initial: {
        'uid-adm': { status: 'paid', billing: 'admitere', accessUntil: ADMITERE_END, paidAt: PAID_AT },
      },
      purchase: { kind: 'fixed_term', uid: 'uid-adm', billing: 'admitere' },
    });
    const event = buildChargeRefundedEvent({ chargeId: 'ch_adm_1', amount: 48_000, amountRefunded: 48_000 });
    const reply = makeResponse();

    await handleStripeWebhook(makeSignedRequest(event), reply.res, deps);

    assert.equal(reply.status, 200);
    assert.deepEqual(lookedUpChargeIds, ['ch_adm_1']);
    assert.deepEqual(canceledIds, []);
    const stored = db.users.get('uid-adm');
    assert.equal(stored?.status, 'free');
    assert.ok(stored?.refundedAt instanceof Timestamp);
  });

  it('verifies signed charge.refunded for Lunar, cancels the subscription in Stripe, and sets Free', async () => {
    const { deps, db, canceledIds } = makeDeps({
      initial: {
        'uid-sub': {
          status: 'paid',
          billing: 'monthly',
          stripeSubscriptionId: 'sub_live_1',
          accessUntil: PERIOD_END,
          paidAt: PAID_AT,
        },
      },
      purchase: { kind: 'subscription', uid: 'uid-sub', subscriptionId: 'sub_live_1' },
    });
    const event = buildChargeRefundedEvent({ chargeId: 'ch_sub_1', amount: 9_200, amountRefunded: 9_200 });
    const reply = makeResponse();

    await handleStripeWebhook(makeSignedRequest(event), reply.res, deps);

    assert.equal(reply.status, 200);
    assert.deepEqual(canceledIds, ['sub_live_1']);
    const stored = db.users.get('uid-sub');
    assert.equal(stored?.status, 'free');
    assert.ok(stored?.refundedAt instanceof Timestamp);
  });

  it('verifies signed charge.refunded for a simulation, removes it, and leaves Student Plus alone', async () => {
    const { deps, db, canceledIds } = makeDeps({
      initial: {
        'uid-sim': {
          status: 'paid',
          billing: 'admitere',
          accessUntil: ADMITERE_END,
          purchasedSimulations: ['simulare_09_05', 'simulation_test'],
        },
      },
      purchase: { kind: 'simulation', uid: 'uid-sim', simulationId: 'simulation_test' },
    });
    const event = buildChargeRefundedEvent({ chargeId: 'ch_sim_1', amount: 1_000, amountRefunded: 1_000 });
    const reply = makeResponse();

    await handleStripeWebhook(makeSignedRequest(event), reply.res, deps);

    assert.equal(reply.status, 200);
    assert.deepEqual(canceledIds, []);
    const stored = db.users.get('uid-sim');
    assert.deepEqual(stored?.purchasedSimulations, ['simulare_09_05']);
    assert.equal(stored?.status, 'paid');
    assert.equal(stored?.billing, 'admitere');
    assert.ok(stored?.refundedAt instanceof Timestamp);
  });

  it('returns 200 and changes nothing for a signed partial refund', async () => {
    const { deps, db, canceledIds } = makeDeps({
      initial: {
        'uid-sub': {
          status: 'paid',
          billing: 'monthly',
          stripeSubscriptionId: 'sub_live_1',
          accessUntil: PERIOD_END,
          paidAt: PAID_AT,
        },
      },
      purchase: { kind: 'subscription', uid: 'uid-sub', subscriptionId: 'sub_live_1' },
    });
    const event = buildChargeRefundedEvent({
      chargeId: 'ch_partial_1',
      amount: 9_200,
      amountRefunded: 4_600,
      refunded: false,
    });
    const reply = makeResponse();

    await handleStripeWebhook(makeSignedRequest(event), reply.res, deps);

    assert.equal(reply.status, 200);
    assert.equal(db.writes.length, 0);
    assert.deepEqual(canceledIds, []);
    assert.equal(db.users.get('uid-sub')?.status, 'paid');
  });

  it('handles duplicate signed charge.refunded events idempotently without canceling twice', async () => {
    const { deps, db, canceledIds } = makeDeps({
      initial: {
        'uid-dup': {
          status: 'paid',
          billing: 'monthly',
          stripeSubscriptionId: 'sub_dup_live',
          accessUntil: PERIOD_END,
          paidAt: PAID_AT,
        },
      },
      purchase: { kind: 'subscription', uid: 'uid-dup', subscriptionId: 'sub_dup_live' },
    });
    const event = buildChargeRefundedEvent({ chargeId: 'ch_dup_1', amount: 9_200, amountRefunded: 9_200 });

    const firstReply = makeResponse();
    await handleStripeWebhook(makeSignedRequest(event), firstReply.res, deps);
    assert.equal(firstReply.status, 200);

    const secondReply = makeResponse();
    await handleStripeWebhook(makeSignedRequest(event), secondReply.res, deps);
    assert.equal(secondReply.status, 200);

    assert.deepEqual(canceledIds, ['sub_dup_live']);
    assert.equal(db.writes.length, 1);
    assert.equal(db.users.get('uid-dup')?.status, 'free');
  });

  it('returns 200 and writes nothing when the purchase lookup finds nothing or the account no longer relies on it', async () => {
    const unresolved = makeDeps({
      initial: { 'uid-1': { status: 'paid', billing: 'admitere', accessUntil: ADMITERE_END } },
      purchase: null,
    });
    const unresolvedReply = makeResponse();
    await handleStripeWebhook(
      makeSignedRequest(buildChargeRefundedEvent({ chargeId: 'ch_unknown' })),
      unresolvedReply.res,
      unresolved.deps,
    );
    assert.equal(unresolvedReply.status, 200);
    assert.equal(unresolved.db.writes.length, 0);
    assert.deepEqual(unresolved.canceledIds, []);

    const stale = makeDeps({
      initial: {
        'uid-2': {
          status: 'paid',
          billing: 'monthly',
          stripeSubscriptionId: 'sub_new',
          accessUntil: PERIOD_END,
        },
      },
      purchase: { kind: 'subscription', uid: 'uid-2', subscriptionId: 'sub_old' },
    });
    const staleReply = makeResponse();
    await handleStripeWebhook(
      makeSignedRequest(buildChargeRefundedEvent({ chargeId: 'ch_old' })),
      staleReply.res,
      stale.deps,
    );
    assert.equal(staleReply.status, 200);
    assert.equal(stale.db.writes.length, 0);
    assert.deepEqual(stale.canceledIds, []);
    assert.equal(stale.db.users.get('uid-2')?.status, 'paid');
  });

  it('returns 500 when canceling the subscription in Stripe fails so Stripe retries', async () => {
    const { deps, canceledIds } = makeDeps({
      initial: {
        'uid-fail': {
          status: 'paid',
          billing: 'monthly',
          stripeSubscriptionId: 'sub_fail_1',
          accessUntil: PERIOD_END,
          paidAt: PAID_AT,
        },
      },
      purchase: { kind: 'subscription', uid: 'uid-fail', subscriptionId: 'sub_fail_1' },
      failCancel: true,
    });
    const event = buildChargeRefundedEvent({ chargeId: 'ch_fail_1', amount: 9_200, amountRefunded: 9_200 });
    const reply = makeResponse();
    const errorMock = mock.method(console, 'error', () => {});
    try {
      await handleStripeWebhook(makeSignedRequest(event), reply.res, deps);
      assert.equal(reply.status, 500);
      assert.deepEqual(canceledIds, ['sub_fail_1']);
    } finally {
      errorMock.mock.restore();
    }
  });

  it('skips purchase lookup on a signed partial refund', async () => {
    const { deps, db, lookedUpChargeIds } = makeDeps({
      initial: {
        'uid-partial': { status: 'paid', billing: 'admitere', accessUntil: ADMITERE_END, paidAt: PAID_AT },
      },
      purchase: { kind: 'fixed_term', uid: 'uid-partial', billing: 'admitere' },
    });
    const event = buildChargeRefundedEvent({
      chargeId: 'ch_partial_skip',
      amount: 48_000,
      amountRefunded: 12_000,
      refunded: false,
    });
    const reply = makeResponse();

    await handleStripeWebhook(makeSignedRequest(event), reply.res, deps);

    assert.equal(reply.status, 200);
    assert.deepEqual(lookedUpChargeIds, []);
    assert.equal(db.writes.length, 0);
  });

  it('treats an already-canceled subscription as canceled and still sets the account Free', async () => {
    const db = new FakeWebhookFirestore({
      'uid-already-canceled': {
        status: 'paid',
        billing: 'monthly',
        stripeSubscriptionId: 'sub_already_canceled',
        accessUntil: PERIOD_END,
        paidAt: PAID_AT,
      },
    });
    const deps: StripeWebhookDeps = {
      db,
      stripe: {
        webhooks: stripeClient.webhooks,
        subscriptions: {
          cancel: async () => {
            throw new Error('No such subscription or already canceled');
          },
          retrieve: async (id) => ({ id, status: 'canceled' }) as unknown as Stripe.Subscription,
        },
      },
      webhookSecret: WEBHOOK_SECRET,
      lookupRefundedPurchase: async () => ({
        kind: 'subscription',
        uid: 'uid-already-canceled',
        subscriptionId: 'sub_already_canceled',
      }),
    };
    const reply = makeResponse();

    await handleStripeWebhook(
      makeSignedRequest(buildChargeRefundedEvent({ chargeId: 'ch_already_canceled' })),
      reply.res,
      deps,
    );

    assert.equal(reply.status, 200);
    assert.equal(db.users.get('uid-already-canceled')?.status, 'free');
    assert.ok(db.users.get('uid-already-canceled')?.refundedAt instanceof Timestamp);
  });

  it('returns 500 without writing to Firestore when cancel fails and the subscription is still active', async () => {
    const db = new FakeWebhookFirestore({
      'uid-still-active': {
        status: 'paid',
        billing: 'monthly',
        stripeSubscriptionId: 'sub_still_active',
        accessUntil: PERIOD_END,
        paidAt: PAID_AT,
      },
    });
    const deps: StripeWebhookDeps = {
      db,
      stripe: {
        webhooks: stripeClient.webhooks,
        subscriptions: {
          cancel: async () => {
            throw new Error('temporary stripe failure');
          },
          retrieve: async (id) => ({ id, status: 'active' }) as unknown as Stripe.Subscription,
        },
      },
      webhookSecret: WEBHOOK_SECRET,
      lookupRefundedPurchase: async () => ({
        kind: 'subscription',
        uid: 'uid-still-active',
        subscriptionId: 'sub_still_active',
      }),
    };
    const reply = makeResponse();
    const errorMock = mock.method(console, 'error', () => {});
    try {
      await handleStripeWebhook(
        makeSignedRequest(buildChargeRefundedEvent({ chargeId: 'ch_still_active' })),
        reply.res,
        deps,
      );
      assert.equal(reply.status, 500);
      assert.equal(db.writes.length, 0);
      assert.equal(db.users.get('uid-still-active')?.status, 'paid');
    } finally {
      errorMock.mock.restore();
    }
  });
});
