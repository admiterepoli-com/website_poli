import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import Stripe from 'stripe';

import type { UserDoc } from '../../shared/firestore.js';
import {
  handleStripeWebhook,
  planStripeWebhookWrite,
  type SimulationPurchaseWrite,
  type StripeWebhookDeps,
  type StripeWebhookFirestore,
  type StripeWebhookRequest,
  type StripeWebhookResponse,
  type StripeWebhookUserWrite,
} from './stripe-webhook.js';

const WEBHOOK_SECRET = 'whsec_test_simulation_secret';
const stripeClient = new Stripe('sk_test_webhook_sim_unit');

function buildSimulationCheckoutEvent(options: {
  uid: string | null;
  simulationId: string;
  paymentStatus?: 'paid' | 'unpaid';
  eventId?: string;
}): Stripe.Event {
  return {
    id: options.eventId ?? 'evt_sim_1',
    object: 'event',
    api_version: '2026-03-25.dahlia',
    created: 1_780_000_000,
    livemode: false,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_sim_1',
        object: 'checkout.session',
        client_reference_id: options.uid,
        customer: 'cus_sim_1',
        mode: 'payment',
        payment_status: options.paymentStatus ?? 'paid',
        status: 'complete',
        metadata: { simulationId: options.simulationId },
      } as unknown as Stripe.Checkout.Session,
    },
  } as Stripe.Event;
}

function applySimulationField(
  existing: readonly string[] | undefined,
  value: SimulationPurchaseWrite['purchasedSimulations'],
  knownSimulationIds: readonly string[],
): string[] {
  const current = [...(existing ?? [])];
  if (Array.isArray(value)) return [...value];
  assert.ok(value instanceof FieldValue, 'expected string[] or FieldValue.arrayUnion');
  for (const id of knownSimulationIds) {
    if (value.isEqual(FieldValue.arrayUnion(id))) {
      return current.includes(id) ? current : [...current, id];
    }
  }
  assert.fail('FieldValue did not match FieldValue.arrayUnion for any known simulation id');
}

function applyWrite(
  current: UserDoc<Timestamp> | null,
  write: StripeWebhookUserWrite,
  knownSimulationIds: readonly string[],
): UserDoc<Timestamp> {
  if ('purchasedSimulations' in write) {
    return {
      ...(current ?? {}),
      purchasedSimulations: applySimulationField(
        current?.purchasedSimulations,
        write.purchasedSimulations,
        knownSimulationIds,
      ),
    };
  }
  return {
    ...(current ?? {}),
    status: write.status,
    billing: write.billing,
    accessUntil: write.accessUntil,
    paidAt: write.paidAt,
  };
}

class FakeWebhookFirestore implements StripeWebhookFirestore {
  readonly writes: Array<{ uid: string; data: StripeWebhookUserWrite }> = [];
  readonly users: Map<string, UserDoc<Timestamp>>;
  private readonly knownSimulationIds: readonly string[];

  constructor(
    initial: Record<string, UserDoc<Timestamp>> = {},
    knownSimulationIds: readonly string[] = ['simulation_test', 'simulare_09_05', 'simulare-21-07'],
  ) {
    this.users = new Map(Object.entries(initial));
    this.knownSimulationIds = knownSimulationIds;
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
          const next = applyWrite(this.users.get(uid) ?? null, data, this.knownSimulationIds);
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

describe('planStripeWebhookWrite (single simulation)', () => {
  it('adds the simulation to purchasedSimulations and changes nothing else', () => {
    const event = buildSimulationCheckoutEvent({ uid: 'uid-free', simulationId: 'simulation_test' });
    const currentUser: UserDoc<Timestamp> = { status: 'free' };
    const write = planStripeWebhookWrite(event, currentUser);

    assert.ok(write);
    assert.equal(write.uid, 'uid-free');
    assert.deepEqual(Object.keys(write.data), ['purchasedSimulations']);

    const after = applyWrite(currentUser, write.data, ['simulation_test']);
    assert.deepEqual(after.purchasedSimulations, ['simulation_test']);
    assert.equal(after.status, 'free');
    assert.equal(after.billing, undefined);
  });

  it('preserves existing purchasedSimulations, status, and billing for a Paid account', () => {
    const event = buildSimulationCheckoutEvent({ uid: 'uid-paid', simulationId: 'simulation_test' });
    const currentUser: UserDoc<Timestamp> = {
      status: 'paid',
      billing: 'preadmitere',
      purchasedSimulations: ['simulare_09_05'],
    };
    const write = planStripeWebhookWrite(event, currentUser);

    assert.ok(write);
    assert.deepEqual(Object.keys(write.data), ['purchasedSimulations']);

    const after = applyWrite(currentUser, write.data, ['simulation_test', 'simulare_09_05']);
    assert.deepEqual(after.purchasedSimulations, ['simulare_09_05', 'simulation_test']);
    assert.equal(after.status, 'paid');
    assert.equal(after.billing, 'preadmitere');
  });

  it('adds a simulation only once even for a duplicate event, leaving status and billing untouched', () => {
    const event = buildSimulationCheckoutEvent({ uid: 'uid-dup', simulationId: 'simulation_test' });
    const initial: UserDoc<Timestamp> = { status: 'free' };

    const firstWrite = planStripeWebhookWrite(event, initial);
    assert.ok(firstWrite);
    const afterFirst = applyWrite(initial, firstWrite.data, ['simulation_test']);
    assert.deepEqual(afterFirst.purchasedSimulations, ['simulation_test']);

    const secondWrite = planStripeWebhookWrite(event, afterFirst);
    const afterSecond = secondWrite
      ? applyWrite(afterFirst, secondWrite.data, ['simulation_test'])
      : afterFirst;

    assert.deepEqual(afterSecond.purchasedSimulations, ['simulation_test']);
    assert.equal(afterSecond.status, 'free');
    assert.equal(afterSecond.billing, undefined);
  });

  it('returns null when payment_status is unpaid or client_reference_id is missing', () => {
    assert.equal(
      planStripeWebhookWrite(
        buildSimulationCheckoutEvent({
          uid: 'uid-free',
          simulationId: 'simulation_test',
          paymentStatus: 'unpaid',
        }),
        { status: 'free' },
      ),
      null,
    );
    assert.equal(
      planStripeWebhookWrite(
        buildSimulationCheckoutEvent({ uid: null, simulationId: 'simulation_test' }),
        null,
      ),
      null,
    );
    assert.equal(
      planStripeWebhookWrite(
        buildSimulationCheckoutEvent({ uid: '', simulationId: 'simulation_test' }),
        null,
      ),
      null,
    );
  });

  it('returns null for an unknown simulationId in metadata', () => {
    assert.equal(
      planStripeWebhookWrite(
        buildSimulationCheckoutEvent({ uid: 'uid-free', simulationId: 'simulare_inexistenta' }),
        { status: 'free' },
      ),
      null,
    );
  });

  it('writes only purchasedSimulations when the user document does not exist yet', () => {
    const event = buildSimulationCheckoutEvent({ uid: 'uid-new', simulationId: 'simulation_test' });
    const write = planStripeWebhookWrite(event, null);

    assert.ok(write);
    assert.equal(write.uid, 'uid-new');
    assert.deepEqual(Object.keys(write.data), ['purchasedSimulations']);

    const after = applyWrite(null, write.data, ['simulation_test']);
    assert.deepEqual(after.purchasedSimulations, ['simulation_test']);
    assert.equal(after.status, undefined);
    assert.equal(after.billing, undefined);
  });

  it('preserves pending_cancellation status, billing, and accessUntil', () => {
    const accessUntil = Timestamp.fromDate(new Date('2026-06-01T00:00:00Z'));
    const currentUser: UserDoc<Timestamp> = {
      status: 'pending_cancellation',
      billing: 'monthly',
      accessUntil,
    };
    const event = buildSimulationCheckoutEvent({ uid: 'uid-pending', simulationId: 'simulation_test' });
    const write = planStripeWebhookWrite(event, currentUser);

    assert.ok(write);
    assert.deepEqual(Object.keys(write.data), ['purchasedSimulations']);

    const after = applyWrite(currentUser, write.data, ['simulation_test']);
    assert.deepEqual(after.purchasedSimulations, ['simulation_test']);
    assert.equal(after.status, 'pending_cancellation');
    assert.equal(after.billing, 'monthly');
    assert.equal(after.accessUntil, accessUntil);
  });
});

describe('handleStripeWebhook (single simulation)', () => {
  function makeDeps(initial: Record<string, UserDoc<Timestamp>> = {}): {
    deps: StripeWebhookDeps;
    db: FakeWebhookFirestore;
  } {
    const db = new FakeWebhookFirestore(initial);
    return {
      db,
      deps: { db, stripe: stripeClient, webhookSecret: WEBHOOK_SECRET },
    };
  }

  it('adds the simulation once across duplicate signed events and leaves status and billing untouched', async () => {
    const { deps, db } = makeDeps({ 'uid-free': { status: 'free' } });
    const event = buildSimulationCheckoutEvent({ uid: 'uid-free', simulationId: 'simulation_test' });

    const firstReply = makeResponse();
    await handleStripeWebhook(makeSignedRequest(event), firstReply.res, deps);
    assert.equal(firstReply.status, 200);

    const secondReply = makeResponse();
    await handleStripeWebhook(makeSignedRequest(event), secondReply.res, deps);
    assert.equal(secondReply.status, 200);

    const stored = db.users.get('uid-free');
    assert.deepEqual(stored?.purchasedSimulations, ['simulation_test']);
    assert.equal(stored?.status, 'free');
    assert.equal(stored?.billing, undefined);
  });

  it('preserves status and billing when a Paid account completes a simulation purchase', async () => {
    const { deps, db } = makeDeps({
      'uid-paid': { status: 'paid', billing: 'admitere' },
    });
    const event = buildSimulationCheckoutEvent({ uid: 'uid-paid', simulationId: 'simulation_test' });

    const reply = makeResponse();
    await handleStripeWebhook(makeSignedRequest(event), reply.res, deps);

    assert.equal(reply.status, 200);
    const stored = db.users.get('uid-paid');
    assert.deepEqual(stored?.purchasedSimulations, ['simulation_test']);
    assert.equal(stored?.status, 'paid');
    assert.equal(stored?.billing, 'admitere');
  });

  it('logs and writes nothing when client_reference_id is missing on a simulation event', async () => {
    const { deps, db } = makeDeps();
    const warnMock = mock.method(console, 'warn', () => {});
    const errorMock = mock.method(console, 'error', () => {});
    try {
      const event = buildSimulationCheckoutEvent({ uid: null, simulationId: 'simulation_test' });
      const reply = makeResponse();
      await handleStripeWebhook(makeSignedRequest(event), reply.res, deps);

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
});
