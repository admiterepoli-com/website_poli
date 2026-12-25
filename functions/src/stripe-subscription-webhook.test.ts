import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { Timestamp } from 'firebase-admin/firestore';
import Stripe from 'stripe';

import type { UserDoc } from '../../shared/firestore.js';
import {
  handleStripeWebhook,
  planStripeWebhookWrite,
  type StripeWebhookDeps,
  type StripeWebhookFirestore,
  type StripeWebhookRequest,
  type StripeWebhookResponse,
  type StripeWebhookUserWrite,
} from './stripe-webhook.js';

const WEBHOOK_SECRET = 'whsec_test_subscription_secret';
const stripeClient = new Stripe('sk_test_subscription_webhook_unit');

const PERIOD_END_1 = 1_782_000_000;
const PERIOD_END_2 = 1_784_678_400;

function buildSubscription(options: {
  id?: string;
  uid?: string | null;
  customer?: string;
  status: Stripe.Subscription.Status;
  cancelAtPeriodEnd?: boolean;
  cancelAt?: number | null;
  currentPeriodEnd?: number;
}): Stripe.Subscription {
  const metadata: Stripe.Metadata = {};
  if (options.uid) metadata['uid'] = options.uid;
  return {
    id: options.id ?? 'sub_test_1',
    object: 'subscription',
    customer: options.customer ?? 'cus_test_1',
    status: options.status,
    cancel_at_period_end: options.cancelAtPeriodEnd ?? false,
    cancel_at: options.cancelAt ?? null,
    metadata,
    items: {
      object: 'list',
      data: [
        {
          id: 'si_test_1',
          object: 'subscription_item',
          current_period_end: options.currentPeriodEnd ?? PERIOD_END_1,
        } as unknown as Stripe.SubscriptionItem,
      ],
      has_more: false,
      url: '/v1/subscription_items',
    },
  } as unknown as Stripe.Subscription;
}

function buildSubscriptionCheckoutEvent(options: {
  uid: string | null;
  subscriptionId?: string;
  paymentStatus?: 'paid' | 'unpaid';
  created?: number;
  eventId?: string;
}): Stripe.Event {
  return {
    id: options.eventId ?? 'evt_sub_checkout_1',
    object: 'event',
    api_version: '2026-03-25.dahlia',
    created: options.created ?? 1_780_000_000,
    livemode: false,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_test_sub_1',
        object: 'checkout.session',
        client_reference_id: options.uid,
        customer: 'cus_test_1',
        mode: 'subscription',
        subscription: options.subscriptionId ?? 'sub_test_1',
        payment_status: options.paymentStatus ?? 'paid',
        status: 'complete',
        metadata: { billing: 'monthly' },
      } as unknown as Stripe.Checkout.Session,
    },
  } as Stripe.Event;
}

function buildSubscriptionEvent(
  type: 'customer.subscription.updated' | 'customer.subscription.deleted',
  subscription: Stripe.Subscription,
  created = 1_780_000_500,
  eventId = `evt_${type}_1`,
): Stripe.Event {
  return {
    id: eventId,
    object: 'event',
    api_version: '2026-03-25.dahlia',
    created,
    livemode: false,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    type,
    data: { object: subscription },
  } as Stripe.Event;
}

function applyWrite(current: UserDoc<Timestamp> | null, write: StripeWebhookUserWrite): UserDoc<Timestamp> {
  if (write.status === 'free') {
    return { ...(current ?? {}), status: 'free' };
  }
  return { ...(current ?? {}), ...write };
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
          this.users.set(uid, applyWrite(this.users.get(uid) ?? null, data));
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

describe('planStripeWebhookWrite (subscriptions)', () => {
  it('activates a monthly subscription on checkout.session.completed with accessUntil = period end', () => {
    const sub = buildSubscription({
      id: 'sub_monthly_1',
      uid: 'uid-sub',
      status: 'active',
      currentPeriodEnd: PERIOD_END_1,
    });
    const event = buildSubscriptionCheckoutEvent({
      uid: 'uid-sub',
      subscriptionId: 'sub_monthly_1',
      created: 1_780_000_000,
    });

    const write = planStripeWebhookWrite(event, { status: 'free' }, sub);
    assert.ok(write);
    assert.equal(write.uid, 'uid-sub');
    assert.equal(write.data.status, 'paid');
    assert.equal(write.data.billing, 'monthly');
    assert.ok('stripeSubscriptionId' in write.data);
    assert.equal(write.data.stripeSubscriptionId, 'sub_monthly_1');
    assert.equal(write.data.accessUntil.toMillis(), PERIOD_END_1 * 1000);
    assert.ok(write.data.paidAt instanceof Timestamp);
  });

  it('ignores checkout.session.completed for a subscription when payment_status is unpaid', () => {
    const sub = buildSubscription({ uid: 'uid-sub', status: 'incomplete', currentPeriodEnd: PERIOD_END_1 });
    const event = buildSubscriptionCheckoutEvent({ uid: 'uid-sub', paymentStatus: 'unpaid' });

    assert.equal(planStripeWebhookWrite(event, { status: 'free' }, sub), null);
  });

  it('sets pending_cancellation with period end when cancel_at_period_end becomes true', () => {
    const sub = buildSubscription({
      id: 'sub_1',
      uid: 'uid-sub',
      status: 'active',
      cancelAtPeriodEnd: true,
      currentPeriodEnd: PERIOD_END_1,
    });
    const event = buildSubscriptionEvent('customer.subscription.updated', sub);

    const write = planStripeWebhookWrite(event, {
      status: 'paid',
      billing: 'monthly',
      stripeSubscriptionId: 'sub_1',
      accessUntil: Timestamp.fromMillis(PERIOD_END_1 * 1000),
    });

    assert.ok(write);
    assert.equal(write.uid, 'uid-sub');
    assert.equal(write.data.status, 'pending_cancellation');
    assert.equal(write.data.accessUntil.toMillis(), PERIOD_END_1 * 1000);
  });

  it('sets pending_cancellation with period end when cancel_at is set and cancel_at_period_end is false', () => {
    const sub = buildSubscription({
      id: 'sub_1',
      uid: 'uid-sub',
      status: 'active',
      cancelAtPeriodEnd: false,
      cancelAt: PERIOD_END_1,
      currentPeriodEnd: PERIOD_END_1,
    });
    const event = buildSubscriptionEvent('customer.subscription.updated', sub);

    const write = planStripeWebhookWrite(event, {
      status: 'paid',
      billing: 'monthly',
      stripeSubscriptionId: 'sub_1',
      accessUntil: Timestamp.fromMillis(PERIOD_END_1 * 1000),
    });

    assert.ok(write);
    assert.equal(write.uid, 'uid-sub');
    assert.equal(write.data.status, 'pending_cancellation');
    assert.equal(write.data.accessUntil.toMillis(), PERIOD_END_1 * 1000);
  });

  it('restores paid when cancellation is undone (cancel_at_period_end false and cancel_at null)', () => {
    const sub = buildSubscription({
      id: 'sub_1',
      uid: 'uid-sub',
      status: 'active',
      cancelAtPeriodEnd: false,
      currentPeriodEnd: PERIOD_END_1,
    });
    const event = buildSubscriptionEvent('customer.subscription.updated', sub);

    const write = planStripeWebhookWrite(event, {
      status: 'pending_cancellation',
      billing: 'monthly',
      stripeSubscriptionId: 'sub_1',
      accessUntil: Timestamp.fromMillis(PERIOD_END_1 * 1000),
    });

    assert.ok(write);
    assert.equal(write.uid, 'uid-sub');
    assert.equal(write.data.status, 'paid');
    assert.equal(write.data.accessUntil.toMillis(), PERIOD_END_1 * 1000);
  });

  it('moves accessUntil forward on renewal while staying paid', () => {
    const sub = buildSubscription({
      id: 'sub_1',
      uid: 'uid-sub',
      status: 'active',
      cancelAtPeriodEnd: false,
      currentPeriodEnd: PERIOD_END_2,
    });
    const event = buildSubscriptionEvent('customer.subscription.updated', sub);

    const write = planStripeWebhookWrite(event, {
      status: 'paid',
      billing: 'monthly',
      stripeSubscriptionId: 'sub_1',
      accessUntil: Timestamp.fromMillis(PERIOD_END_1 * 1000),
    });

    assert.ok(write);
    assert.equal(write.uid, 'uid-sub');
    assert.equal(write.data.status, 'paid');
    assert.equal(write.data.accessUntil.toMillis(), PERIOD_END_2 * 1000);
  });

  it('sets status to free on customer.subscription.deleted', () => {
    const sub = buildSubscription({
      id: 'sub_1',
      uid: 'uid-sub',
      status: 'canceled',
      cancelAtPeriodEnd: true,
      currentPeriodEnd: PERIOD_END_1,
    });
    const event = buildSubscriptionEvent('customer.subscription.deleted', sub);

    const write = planStripeWebhookWrite(event, {
      status: 'pending_cancellation',
      billing: 'monthly',
      stripeSubscriptionId: 'sub_1',
      accessUntil: Timestamp.fromMillis(PERIOD_END_1 * 1000),
    });

    assert.ok(write);
    assert.equal(write.uid, 'uid-sub');
    assert.equal(write.data.status, 'free');
  });

  it('is idempotent when a duplicate subscription event arrives', () => {
    const sub = buildSubscription({
      id: 'sub_1',
      uid: 'uid-dup',
      status: 'active',
      cancelAtPeriodEnd: true,
      currentPeriodEnd: PERIOD_END_1,
    });
    const event = buildSubscriptionEvent('customer.subscription.updated', sub);
    const initial: UserDoc<Timestamp> = {
      status: 'paid',
      billing: 'monthly',
      stripeSubscriptionId: 'sub_1',
      accessUntil: Timestamp.fromMillis(PERIOD_END_1 * 1000),
    };

    const first = planStripeWebhookWrite(event, initial);
    assert.ok(first);
    const afterFirst = applyWrite(initial, first.data);

    const second = planStripeWebhookWrite(event, afterFirst);
    const afterSecond = second ? applyWrite(afterFirst, second.data) : afterFirst;

    assert.equal(afterSecond.status, 'pending_cancellation');
    assert.equal(afterSecond.accessUntil?.toMillis(), PERIOD_END_1 * 1000);
  });

  it('does not resurrect access when an older updated event arrives after deleted', () => {
    const deletedSub = buildSubscription({
      id: 'sub_1',
      uid: 'uid-ooo',
      status: 'canceled',
      cancelAtPeriodEnd: true,
      currentPeriodEnd: PERIOD_END_1,
    });
    const deleteWrite = planStripeWebhookWrite(
      buildSubscriptionEvent('customer.subscription.deleted', deletedSub, 1_782_000_100, 'evt_del'),
      {
        status: 'pending_cancellation',
        billing: 'monthly',
        stripeSubscriptionId: 'sub_1',
        accessUntil: Timestamp.fromMillis(PERIOD_END_1 * 1000),
      },
    );
    assert.ok(deleteWrite);
    const afterDelete = applyWrite(
      {
        status: 'pending_cancellation',
        billing: 'monthly',
        stripeSubscriptionId: 'sub_1',
        accessUntil: Timestamp.fromMillis(PERIOD_END_1 * 1000),
      },
      deleteWrite.data,
    );
    assert.equal(afterDelete.status, 'free');

    const staleUpdatedSub = buildSubscription({
      id: 'sub_1',
      uid: 'uid-ooo',
      status: 'active',
      cancelAtPeriodEnd: true,
      currentPeriodEnd: PERIOD_END_1,
    });
    const staleWrite = planStripeWebhookWrite(
      buildSubscriptionEvent('customer.subscription.updated', staleUpdatedSub, 1_780_000_500, 'evt_upd_old'),
      afterDelete,
    );
    const finalDoc = staleWrite ? applyWrite(afterDelete, staleWrite.data) : afterDelete;
    assert.equal(finalDoc.status, 'free');
  });

  it('derives free when customer.subscription.updated carries a canceled subscription', () => {
    const canceledSub = buildSubscription({
      id: 'sub_1',
      uid: 'uid-can',
      status: 'canceled',
      currentPeriodEnd: PERIOD_END_1,
    });
    const write = planStripeWebhookWrite(
      buildSubscriptionEvent('customer.subscription.updated', canceledSub),
      {
        status: 'paid',
        billing: 'monthly',
        stripeSubscriptionId: 'sub_1',
      },
    );

    assert.ok(write);
    assert.equal(write.data.status, 'free');
  });

  it('does not downgrade a user when deleted arrives for an older subscription id', () => {
    const oldSub = buildSubscription({
      id: 'sub_old',
      uid: 'uid-resub',
      status: 'canceled',
      currentPeriodEnd: PERIOD_END_1,
    });
    const write = planStripeWebhookWrite(buildSubscriptionEvent('customer.subscription.deleted', oldSub), {
      status: 'paid',
      billing: 'monthly',
      stripeSubscriptionId: 'sub_new',
      accessUntil: Timestamp.fromMillis(PERIOD_END_2 * 1000),
    });

    assert.equal(write, null);
  });

  it('keeps access while a renewal is past_due (Stripe still retrying) and ignores incomplete', () => {
    const pastDueSub = buildSubscription({
      id: 'sub_1',
      uid: 'uid-retry',
      status: 'past_due',
      currentPeriodEnd: PERIOD_END_1,
    });
    const pastDueWrite = planStripeWebhookWrite(
      buildSubscriptionEvent('customer.subscription.updated', pastDueSub),
      {
        status: 'paid',
        billing: 'monthly',
        stripeSubscriptionId: 'sub_1',
        accessUntil: Timestamp.fromMillis(PERIOD_END_1 * 1000),
      },
    );
    if (pastDueWrite) {
      assert.notEqual(pastDueWrite.data.status, 'free');
    }

    const incompleteSub = buildSubscription({
      id: 'sub_2',
      uid: 'uid-inc',
      status: 'incomplete',
      currentPeriodEnd: PERIOD_END_1,
    });
    assert.equal(
      planStripeWebhookWrite(buildSubscriptionEvent('customer.subscription.updated', incompleteSub), {
        status: 'free',
      }),
      null,
    );
  });

  it('returns null when subscription metadata has no uid', () => {
    const sub = buildSubscription({
      id: 'sub_1',
      uid: null,
      status: 'active',
      currentPeriodEnd: PERIOD_END_1,
    });
    assert.equal(
      planStripeWebhookWrite(buildSubscriptionEvent('customer.subscription.updated', sub), null),
      null,
    );
  });

  it('ignores an out-of-order customer.subscription.updated from an earlier billing period after renewal', () => {
    const staleSub = buildSubscription({
      id: 'sub_1',
      uid: 'uid-renewed',
      status: 'active',
      cancelAtPeriodEnd: true,
      currentPeriodEnd: PERIOD_END_1,
    });
    const write = planStripeWebhookWrite(buildSubscriptionEvent('customer.subscription.updated', staleSub), {
      status: 'paid',
      billing: 'monthly',
      stripeSubscriptionId: 'sub_1',
      accessUntil: Timestamp.fromMillis(PERIOD_END_2 * 1000),
    });

    assert.equal(write, null);
  });

  it('does not resurrect access when a duplicate checkout.session.completed arrives after cancellation', () => {
    const canceledSub = buildSubscription({
      id: 'sub_1',
      uid: 'uid-ended',
      status: 'canceled',
      currentPeriodEnd: PERIOD_END_1,
    });
    const event = buildSubscriptionCheckoutEvent({ uid: 'uid-ended', subscriptionId: 'sub_1' });

    assert.equal(planStripeWebhookWrite(event, { status: 'free' }, canceledSub), null);
  });

  it('preserves pending_cancellation when a duplicate checkout.session.completed sees cancel_at set', () => {
    const cancellingSub = buildSubscription({
      id: 'sub_1',
      uid: 'uid-cancelling',
      status: 'active',
      cancelAt: PERIOD_END_1,
      currentPeriodEnd: PERIOD_END_1,
    });
    const event = buildSubscriptionCheckoutEvent({ uid: 'uid-cancelling', subscriptionId: 'sub_1' });

    const write = planStripeWebhookWrite(
      event,
      {
        status: 'pending_cancellation',
        billing: 'monthly',
        stripeSubscriptionId: 'sub_1',
        accessUntil: Timestamp.fromMillis(PERIOD_END_1 * 1000),
      },
      cancellingSub,
    );

    assert.ok(write);
    assert.equal(write.data.status, 'pending_cancellation');
  });

  it('sets status to free when customer.subscription.updated reports status unpaid', () => {
    const unpaidSub = buildSubscription({
      id: 'sub_1',
      uid: 'uid-unpaid',
      status: 'unpaid',
      currentPeriodEnd: PERIOD_END_1,
    });
    const write = planStripeWebhookWrite(buildSubscriptionEvent('customer.subscription.updated', unpaidSub), {
      status: 'paid',
      billing: 'monthly',
      stripeSubscriptionId: 'sub_1',
      accessUntil: Timestamp.fromMillis(PERIOD_END_1 * 1000),
    });

    assert.ok(write);
    assert.equal(write.data.status, 'free');
  });

  it('ignores subscription events when the user is on a fixed-term plan', () => {
    const canceledSub = buildSubscription({
      id: 'sub_old',
      uid: 'uid-fixed',
      status: 'canceled',
      currentPeriodEnd: PERIOD_END_1,
    });
    const write = planStripeWebhookWrite(
      buildSubscriptionEvent('customer.subscription.deleted', canceledSub),
      {
        status: 'paid',
        billing: 'preadmitere',
        stripeSubscriptionId: 'sub_old',
        accessUntil: Timestamp.fromMillis(PERIOD_END_2 * 1000),
      },
    );

    assert.equal(write, null);
  });

  it('ignores customer.subscription.updated arriving before checkout.session.completed while user is free', () => {
    const activeSub = buildSubscription({
      id: 'sub_early',
      uid: 'uid-early',
      status: 'active',
      currentPeriodEnd: PERIOD_END_1,
    });
    const write = planStripeWebhookWrite(buildSubscriptionEvent('customer.subscription.updated', activeSub), {
      status: 'free',
    });

    assert.equal(write, null);
  });

  it('does not shorten access when checkout.session.completed arrives for a user with longer paid accessUntil', () => {
    const sub = buildSubscription({
      id: 'sub_short',
      uid: 'uid-longer',
      status: 'active',
      currentPeriodEnd: PERIOD_END_1,
    });
    const event = buildSubscriptionCheckoutEvent({ uid: 'uid-longer', subscriptionId: 'sub_short' });

    const write = planStripeWebhookWrite(
      event,
      {
        status: 'paid',
        billing: 'admitere',
        accessUntil: Timestamp.fromMillis(PERIOD_END_2 * 1000),
      },
      sub,
    );

    assert.equal(write, null);
  });
});

describe('handleStripeWebhook (signed subscription events)', () => {
  function makeDeps(
    initial: Record<string, UserDoc<Timestamp>>,
    subscriptions: Record<string, Stripe.Subscription> = {},
  ): { deps: StripeWebhookDeps; db: FakeWebhookFirestore; retrievedIds: string[] } {
    const db = new FakeWebhookFirestore(initial);
    const retrievedIds: string[] = [];
    const deps: StripeWebhookDeps = {
      db,
      stripe: {
        webhooks: stripeClient.webhooks,
        subscriptions: {
          retrieve: async (id: string) => {
            retrievedIds.push(id);
            const sub = subscriptions[id];
            if (!sub) throw new Error(`unexpected subscription retrieve: ${id}`);
            return sub;
          },
        },
      },
      webhookSecret: WEBHOOK_SECRET,
    };
    return { deps, db, retrievedIds };
  }

  it('verifies signed checkout.session.completed (subscription), retrieves the subscription, and activates monthly', async () => {
    const sub = buildSubscription({
      id: 'sub_live_1',
      uid: 'uid-sub',
      status: 'active',
      currentPeriodEnd: PERIOD_END_1,
    });
    const { deps, db, retrievedIds } = makeDeps({ 'uid-sub': { status: 'free' } }, { sub_live_1: sub });
    const req = makeSignedRequest(
      buildSubscriptionCheckoutEvent({ uid: 'uid-sub', subscriptionId: 'sub_live_1' }),
    );
    const reply = makeResponse();

    await handleStripeWebhook(req, reply.res, deps);

    assert.equal(reply.status, 200);
    assert.deepEqual(retrievedIds, ['sub_live_1']);
    const stored = db.users.get('uid-sub');
    assert.equal(stored?.status, 'paid');
    assert.equal(stored?.billing, 'monthly');
    assert.equal(stored?.stripeSubscriptionId, 'sub_live_1');
    assert.equal(stored?.accessUntil?.toMillis(), PERIOD_END_1 * 1000);
    assert.ok(stored?.paidAt instanceof Timestamp);
  });

  it('processes signed updated (cancel, undo, renew) and deleted events, and rejects stale updated after deleted', async () => {
    const { deps, db } = makeDeps({
      'uid-sub': {
        status: 'paid',
        billing: 'monthly',
        stripeSubscriptionId: 'sub_life',
        accessUntil: Timestamp.fromMillis(PERIOD_END_1 * 1000),
      },
    });

    const cancelEvent = buildSubscriptionEvent(
      'customer.subscription.updated',
      buildSubscription({
        id: 'sub_life',
        uid: 'uid-sub',
        status: 'active',
        cancelAtPeriodEnd: true,
        currentPeriodEnd: PERIOD_END_1,
      }),
      1_780_001_000,
      'evt_cancel',
    );
    const cancelReply = makeResponse();
    await handleStripeWebhook(makeSignedRequest(cancelEvent), cancelReply.res, deps);
    assert.equal(cancelReply.status, 200);
    assert.equal(db.users.get('uid-sub')?.status, 'pending_cancellation');
    assert.equal(db.users.get('uid-sub')?.accessUntil?.toMillis(), PERIOD_END_1 * 1000);

    const renewEvent = buildSubscriptionEvent(
      'customer.subscription.updated',
      buildSubscription({
        id: 'sub_life',
        uid: 'uid-sub',
        status: 'active',
        cancelAtPeriodEnd: false,
        currentPeriodEnd: PERIOD_END_2,
      }),
      1_782_000_050,
      'evt_renew',
    );
    const renewReply = makeResponse();
    await handleStripeWebhook(makeSignedRequest(renewEvent), renewReply.res, deps);
    assert.equal(renewReply.status, 200);
    assert.equal(db.users.get('uid-sub')?.status, 'paid');
    assert.equal(db.users.get('uid-sub')?.accessUntil?.toMillis(), PERIOD_END_2 * 1000);

    const deleteEvent = buildSubscriptionEvent(
      'customer.subscription.deleted',
      buildSubscription({
        id: 'sub_life',
        uid: 'uid-sub',
        status: 'canceled',
        cancelAtPeriodEnd: true,
        currentPeriodEnd: PERIOD_END_2,
      }),
      1_784_678_500,
      'evt_delete',
    );
    const deleteReply = makeResponse();
    await handleStripeWebhook(makeSignedRequest(deleteEvent), deleteReply.res, deps);
    assert.equal(deleteReply.status, 200);
    assert.equal(db.users.get('uid-sub')?.status, 'free');

    const staleReply = makeResponse();
    await handleStripeWebhook(makeSignedRequest(cancelEvent), staleReply.res, deps);
    assert.equal(staleReply.status, 200);
    assert.equal(db.users.get('uid-sub')?.status, 'free');
  });

  it('rejects a subscription event with an invalid signature', async () => {
    const { deps, db } = makeDeps({ 'uid-sub': { status: 'paid', billing: 'monthly' } });
    const event = buildSubscriptionEvent(
      'customer.subscription.deleted',
      buildSubscription({ id: 'sub_1', uid: 'uid-sub', status: 'canceled' }),
    );
    const reply = makeResponse();

    await handleStripeWebhook(makeSignedRequest(event, 'whsec_wrong'), reply.res, deps);

    assert.equal(reply.status, 400);
    assert.equal(db.writes.length, 0);
    assert.equal(db.users.get('uid-sub')?.status, 'paid');
  });

  it('returns HTTP 500 without writing when an active subscription has no billing period item', async () => {
    const malformedSub = buildSubscription({
      id: 'sub_no_items',
      uid: 'uid-bad',
      status: 'active',
      currentPeriodEnd: PERIOD_END_1,
    });
    malformedSub.items.data = [];
    const { deps, db } = makeDeps({ 'uid-bad': { status: 'free' } }, { sub_no_items: malformedSub });
    const req = makeSignedRequest(
      buildSubscriptionCheckoutEvent({ uid: 'uid-bad', subscriptionId: 'sub_no_items' }),
    );
    const reply = makeResponse();

    await handleStripeWebhook(req, reply.res, deps);

    assert.equal(reply.status, 500);
    assert.equal(db.writes.length, 0);
    assert.equal(db.users.get('uid-bad')?.status, 'free');
  });

  it('supports resubscribing under a new subscription id while ignoring stale events from the old one', async () => {
    const sub1 = buildSubscription({
      id: 'sub_first',
      uid: 'uid-resub',
      status: 'active',
      currentPeriodEnd: PERIOD_END_1,
    });
    const sub2 = buildSubscription({
      id: 'sub_second',
      uid: 'uid-resub',
      status: 'active',
      currentPeriodEnd: PERIOD_END_2,
    });
    const { deps, db } = makeDeps({ 'uid-resub': { status: 'free' } }, { sub_first: sub1, sub_second: sub2 });

    const firstReply = makeResponse();
    await handleStripeWebhook(
      makeSignedRequest(buildSubscriptionCheckoutEvent({ uid: 'uid-resub', subscriptionId: 'sub_first' })),
      firstReply.res,
      deps,
    );
    assert.equal(firstReply.status, 200);
    assert.equal(db.users.get('uid-resub')?.stripeSubscriptionId, 'sub_first');

    const delReply = makeResponse();
    await handleStripeWebhook(
      makeSignedRequest(
        buildSubscriptionEvent(
          'customer.subscription.deleted',
          buildSubscription({ id: 'sub_first', uid: 'uid-resub', status: 'canceled' }),
        ),
      ),
      delReply.res,
      deps,
    );
    assert.equal(delReply.status, 200);
    assert.equal(db.users.get('uid-resub')?.status, 'free');

    const secondReply = makeResponse();
    await handleStripeWebhook(
      makeSignedRequest(buildSubscriptionCheckoutEvent({ uid: 'uid-resub', subscriptionId: 'sub_second' })),
      secondReply.res,
      deps,
    );
    assert.equal(secondReply.status, 200);
    assert.equal(db.users.get('uid-resub')?.status, 'paid');
    assert.equal(db.users.get('uid-resub')?.stripeSubscriptionId, 'sub_second');

    const staleOldReply = makeResponse();
    await handleStripeWebhook(
      makeSignedRequest(
        buildSubscriptionEvent(
          'customer.subscription.deleted',
          buildSubscription({ id: 'sub_first', uid: 'uid-resub', status: 'canceled' }),
        ),
      ),
      staleOldReply.res,
      deps,
    );
    assert.equal(staleOldReply.status, 200);
    assert.equal(db.users.get('uid-resub')?.status, 'paid');
    assert.equal(db.users.get('uid-resub')?.stripeSubscriptionId, 'sub_second');
  });
});
