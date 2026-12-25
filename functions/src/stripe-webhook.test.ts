import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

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

const WEBHOOK_SECRET = 'whsec_test_fixed_term_secret';
const PREADMITERE_END = new Date('2027-04-05T23:59:59+03:00');
const ADMITERE_END = new Date('2027-07-31T23:59:59+03:00');

const stripeClient = new Stripe('sk_test_webhook_unit');

function buildCheckoutCompletedEvent(options: {
  uid: string | null;
  billing: string;
  paymentStatus?: 'paid' | 'unpaid';
  created?: number;
  eventId?: string;
}): Stripe.Event {
  return {
    id: options.eventId ?? 'evt_test_1',
    object: 'event',
    api_version: '2026-03-25.dahlia',
    created: options.created ?? 1_780_000_000,
    livemode: false,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_test_1',
        object: 'checkout.session',
        client_reference_id: options.uid,
        customer: 'cus_test_1',
        mode: 'payment',
        payment_status: options.paymentStatus ?? 'paid',
        status: 'complete',
        metadata: { billing: options.billing },
      } as unknown as Stripe.Checkout.Session,
    },
  } as Stripe.Event;
}

function buildUnknownEvent(): Stripe.Event {
  return {
    id: 'evt_test_unknown',
    object: 'event',
    api_version: '2026-03-25.dahlia',
    created: 1_780_000_100,
    livemode: false,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    type: 'payment_intent.created',
    data: {
      object: { id: 'pi_test_1', object: 'payment_intent' } as unknown as Stripe.PaymentIntent,
    },
  } as Stripe.Event;
}

function resolvePaidAt(value: FixedTermPlanWrite['paidAt'], fallback: Timestamp): Timestamp {
  return value instanceof Timestamp ? value : fallback;
}

function assertFixedTermWrite(data: StripeWebhookUserWrite): FixedTermPlanWrite {
  assert.ok('billing' in data, 'expected a FixedTermPlanWrite');
  return data;
}

function applyWrite(
  current: UserDoc<Timestamp> | null,
  write: StripeWebhookUserWrite,
  serverNow: Timestamp,
): UserDoc<Timestamp> {
  if (write.status === 'free') {
    return { ...(current ?? {}), status: 'free' };
  }
  return {
    ...(current ?? {}),
    ...write,
    paidAt: write.paidAt instanceof Timestamp ? write.paidAt : (current?.paidAt ?? serverNow),
  };
}

class FakeWebhookFirestore implements StripeWebhookFirestore {
  readonly writes: Array<{ uid: string; data: StripeWebhookUserWrite }> = [];
  readonly users: Map<string, UserDoc<Timestamp>>;
  serverTime = Timestamp.fromDate(new Date('2026-06-01T10:00:00Z'));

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
          const next = applyWrite(this.users.get(uid) ?? null, data, this.serverTime);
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

describe('planStripeWebhookWrite', () => {
  it('activates Preadmitere until 2027-04-05 23:59:59 Bucharest time', () => {
    const event = buildCheckoutCompletedEvent({ uid: 'uid-pre', billing: 'preadmitere' });
    const write = planStripeWebhookWrite(event, { status: 'free' });

    assert.ok(write);
    assert.equal(write.uid, 'uid-pre');
    const data = assertFixedTermWrite(write.data);
    assert.equal(data.status, 'paid');
    assert.equal(data.billing, 'preadmitere');
    assert.equal(data.accessUntil.toMillis(), PREADMITERE_END.getTime());
    assert.ok(data.paidAt !== undefined);
  });

  it('activates Admitere until 2027-07-31 23:59:59 Bucharest time', () => {
    const event = buildCheckoutCompletedEvent({ uid: 'uid-adm', billing: 'admitere' });
    const write = planStripeWebhookWrite(event, { status: 'free' });

    assert.ok(write);
    assert.equal(write.uid, 'uid-adm');
    const data = assertFixedTermWrite(write.data);
    assert.equal(data.status, 'paid');
    assert.equal(data.billing, 'admitere');
    assert.equal(data.accessUntil.toMillis(), ADMITERE_END.getTime());
    assert.ok(data.paidAt !== undefined);
  });

  it('gives the same document when the same event is processed twice', () => {
    const event = buildCheckoutCompletedEvent({ uid: 'uid-dup', billing: 'preadmitere' });
    const firstWrite = planStripeWebhookWrite(event, { status: 'free' });
    assert.ok(firstWrite);

    const firstServerTime = Timestamp.fromDate(new Date('2026-06-01T10:00:00Z'));
    const afterFirst = applyWrite({ status: 'free' }, firstWrite.data, firstServerTime);

    const secondWrite = planStripeWebhookWrite(event, afterFirst);
    const laterServerTime = Timestamp.fromDate(new Date('2026-06-01T10:05:00Z'));
    const afterSecond = secondWrite ? applyWrite(afterFirst, secondWrite.data, laterServerTime) : afterFirst;

    assert.equal(afterSecond.status, afterFirst.status);
    assert.equal(afterSecond.billing, afterFirst.billing);
    assert.equal(afterSecond.accessUntil?.toMillis(), afterFirst.accessUntil?.toMillis());
    assert.equal(afterSecond.paidAt?.toMillis(), afterFirst.paidAt?.toMillis());
  });

  it('returns null for an unknown event type', () => {
    const write = planStripeWebhookWrite(buildUnknownEvent(), { status: 'free' });
    assert.equal(write, null);
  });

  it('returns null when client_reference_id is missing', () => {
    assert.equal(
      planStripeWebhookWrite(buildCheckoutCompletedEvent({ uid: null, billing: 'preadmitere' }), null),
      null,
    );
    assert.equal(
      planStripeWebhookWrite(buildCheckoutCompletedEvent({ uid: '', billing: 'admitere' }), null),
      null,
    );
  });

  it('returns null when checkout session payment_status is unpaid', () => {
    const event = buildCheckoutCompletedEvent({
      uid: 'uid-unpaid',
      billing: 'preadmitere',
      paymentStatus: 'unpaid',
    });
    assert.equal(planStripeWebhookWrite(event, { status: 'free' }), null);
  });

  it('does not shorten a longer active Fixed-term plan', () => {
    const preadmitereEvent = buildCheckoutCompletedEvent({
      uid: 'uid-adm',
      billing: 'preadmitere',
      created: 1_780_000_500,
    });
    const currentUser: UserDoc<Timestamp> = {
      status: 'paid',
      billing: 'admitere',
      accessUntil: Timestamp.fromDate(ADMITERE_END),
      paidAt: Timestamp.fromMillis(1_780_000_000 * 1000),
    };
    assert.equal(planStripeWebhookWrite(preadmitereEvent, currentUser), null);
  });

  it('extends a shorter active Fixed-term plan to Admitere', () => {
    const admitereEvent = buildCheckoutCompletedEvent({
      uid: 'uid-pre',
      billing: 'admitere',
      created: 1_780_000_500,
    });
    const currentUser: UserDoc<Timestamp> = {
      status: 'paid',
      billing: 'preadmitere',
      accessUntil: Timestamp.fromDate(PREADMITERE_END),
      paidAt: Timestamp.fromMillis(1_780_000_000 * 1000),
    };
    const write = planStripeWebhookWrite(admitereEvent, currentUser);
    assert.ok(write);
    assert.equal(write.data.status, 'paid');
    assert.equal(write.data.billing, 'admitere');
    assert.equal(write.data.accessUntil.toMillis(), ADMITERE_END.getTime());
  });

  it('does not re-grant access when a previously applied event is replayed after refund or expiry', () => {
    const event = buildCheckoutCompletedEvent({
      uid: 'uid-refunded',
      billing: 'preadmitere',
      created: 1_780_000_000,
    });
    const currentUser: UserDoc<Timestamp> = {
      status: 'free',
      billing: 'preadmitere',
      paidAt: Timestamp.fromMillis(1_780_000_000 * 1000),
    };
    assert.equal(planStripeWebhookWrite(event, currentUser), null);
  });

  it('ignores unknown billing metadata on checkout.session.completed', () => {
    const unknownEvent = buildCheckoutCompletedEvent({ uid: 'uid-u', billing: 'unknown' });
    assert.equal(planStripeWebhookWrite(unknownEvent, { status: 'free' }), null);
  });
});

describe('handleStripeWebhook', () => {
  function makeDeps(initial: Record<string, UserDoc<Timestamp>> = {}): {
    deps: StripeWebhookDeps;
    db: FakeWebhookFirestore;
  } {
    const db = new FakeWebhookFirestore(initial);
    return {
      db,
      deps: {
        db,
        stripe: stripeClient,
        webhookSecret: WEBHOOK_SECRET,
      },
    };
  }

  it('verifies a signed Preadmitere checkout event and updates users/{uid}', async () => {
    const { deps, db } = makeDeps({ 'uid-pre': { status: 'free' } });
    const req = makeSignedRequest(buildCheckoutCompletedEvent({ uid: 'uid-pre', billing: 'preadmitere' }));
    const reply = makeResponse();

    await handleStripeWebhook(req, reply.res, deps);

    assert.equal(reply.status, 200);
    const stored = db.users.get('uid-pre');
    assert.equal(stored?.status, 'paid');
    assert.equal(stored?.billing, 'preadmitere');
    assert.equal(stored?.accessUntil?.toMillis(), PREADMITERE_END.getTime());
    assert.ok(stored?.paidAt instanceof Timestamp);
  });

  it('verifies a signed Admitere checkout event and updates users/{uid}', async () => {
    const { deps, db } = makeDeps({ 'uid-adm': { status: 'free' } });
    const req = makeSignedRequest(buildCheckoutCompletedEvent({ uid: 'uid-adm', billing: 'admitere' }));
    const reply = makeResponse();

    await handleStripeWebhook(req, reply.res, deps);

    assert.equal(reply.status, 200);
    const stored = db.users.get('uid-adm');
    assert.equal(stored?.status, 'paid');
    assert.equal(stored?.billing, 'admitere');
    assert.equal(stored?.accessUntil?.toMillis(), ADMITERE_END.getTime());
    assert.ok(stored?.paidAt instanceof Timestamp);
  });

  it('produces the same stored document when the same signed event arrives twice', async () => {
    const { deps, db } = makeDeps({ 'uid-dup': { status: 'free' } });
    const event = buildCheckoutCompletedEvent({ uid: 'uid-dup', billing: 'admitere' });

    const firstReply = makeResponse();
    await handleStripeWebhook(makeSignedRequest(event), firstReply.res, deps);
    assert.equal(firstReply.status, 200);
    const afterFirst = { ...db.users.get('uid-dup') };

    db.serverTime = Timestamp.fromDate(new Date('2026-06-01T10:10:00Z'));
    const secondReply = makeResponse();
    await handleStripeWebhook(makeSignedRequest(event), secondReply.res, deps);
    assert.equal(secondReply.status, 200);
    const afterSecond = db.users.get('uid-dup');

    assert.equal(afterSecond?.status, afterFirst.status);
    assert.equal(afterSecond?.billing, afterFirst.billing);
    assert.equal(afterSecond?.accessUntil?.toMillis(), afterFirst.accessUntil?.toMillis());
    assert.equal(afterSecond?.paidAt?.toMillis(), afterFirst.paidAt?.toMillis());
  });

  it('returns 200 and changes nothing for a signed unknown event', async () => {
    const { deps, db } = makeDeps({ 'uid-1': { status: 'free' } });
    const reply = makeResponse();

    await handleStripeWebhook(makeSignedRequest(buildUnknownEvent()), reply.res, deps);

    assert.equal(reply.status, 200);
    assert.equal(db.writes.length, 0);
    assert.equal(db.users.get('uid-1')?.status, 'free');
  });

  it('logs and writes nothing when client_reference_id is missing', async () => {
    const { deps, db } = makeDeps();
    const warnMock = mock.method(console, 'warn', () => {});
    const errorMock = mock.method(console, 'error', () => {});
    try {
      const req = makeSignedRequest(buildCheckoutCompletedEvent({ uid: null, billing: 'preadmitere' }));
      const reply = makeResponse();

      await handleStripeWebhook(req, reply.res, deps);

      assert.equal(reply.status, 200);
      assert.equal(db.writes.length, 0);
      assert.ok(
        warnMock.mock.callCount() + errorMock.mock.callCount() > 0,
        'expected missing client_reference_id to be logged',
      );
    } finally {
      warnMock.mock.restore();
      errorMock.mock.restore();
    }
  });

  it('returns 400 and writes nothing when the signature is invalid or missing', async () => {
    const { deps, db } = makeDeps({ 'uid-pre': { status: 'free' } });
    const event = buildCheckoutCompletedEvent({ uid: 'uid-pre', billing: 'preadmitere' });

    const wrongSecretReq = makeSignedRequest(event, 'whsec_wrong_secret');
    const wrongReply = makeResponse();
    await handleStripeWebhook(wrongSecretReq, wrongReply.res, deps);
    assert.equal(wrongReply.status, 400);

    const tamperedReq = makeSignedRequest(event);
    tamperedReq.rawBody = Buffer.from(`${tamperedReq.rawBody.toString('utf8')} `, 'utf8');
    const tamperedReply = makeResponse();
    await handleStripeWebhook(tamperedReq, tamperedReply.res, deps);
    assert.equal(tamperedReply.status, 400);

    const missingHeaderReq: StripeWebhookRequest = {
      method: 'POST',
      rawBody: Buffer.from(JSON.stringify(event), 'utf8'),
      headers: {},
    };
    const missingReply = makeResponse();
    await handleStripeWebhook(missingHeaderReq, missingReply.res, deps);
    assert.equal(missingReply.status, 400);

    assert.equal(db.writes.length, 0);
    assert.equal(db.users.get('uid-pre')?.status, 'free');
  });

  it('returns 405 and writes nothing for non-POST methods', async () => {
    const { deps, db } = makeDeps();
    const req: StripeWebhookRequest = {
      method: 'GET',
      rawBody: Buffer.alloc(0),
      headers: {},
    };
    const reply = makeResponse();

    await handleStripeWebhook(req, reply.res, deps);

    assert.equal(reply.status, 405);
    assert.equal(db.writes.length, 0);
  });

  it('returns 500 and writes nothing when STRIPE_WEBHOOK_SECRET is unset', async () => {
    const { db } = makeDeps({ 'uid-pre': { status: 'free' } });
    const req = makeSignedRequest(buildCheckoutCompletedEvent({ uid: 'uid-pre', billing: 'preadmitere' }));
    const reply = makeResponse();
    const errorMock = mock.method(console, 'error', () => {});
    try {
      await handleStripeWebhook(req, reply.res, { db, stripe: stripeClient, webhookSecret: undefined });
      assert.equal(reply.status, 500);
      assert.equal(db.writes.length, 0);
    } finally {
      errorMock.mock.restore();
    }
  });

  it('returns 500 when Firestore fails so Stripe retries the delivery', async () => {
    const failingDb: StripeWebhookFirestore = {
      collection: () => ({
        doc: () => ({
          get: async () => ({ exists: true, data: () => ({ status: 'free' }) }),
          set: async () => {
            throw new Error('firestore unavailable');
          },
        }),
      }),
    };
    const req = makeSignedRequest(buildCheckoutCompletedEvent({ uid: 'uid-pre', billing: 'preadmitere' }));
    const reply = makeResponse();
    const errorMock = mock.method(console, 'error', () => {});
    try {
      await handleStripeWebhook(req, reply.res, {
        db: failingDb,
        stripe: stripeClient,
        webhookSecret: WEBHOOK_SECRET,
      });
      assert.equal(reply.status, 500);
    } finally {
      errorMock.mock.restore();
    }
  });
});
