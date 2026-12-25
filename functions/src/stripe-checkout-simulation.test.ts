import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { HttpsError } from 'firebase-functions/v2/https';
import type Stripe from 'stripe';

import type { UserDoc } from '../../shared/firestore.js';
import {
  handleCreateCheckoutSession,
  type CheckoutDeps,
  type CheckoutFirestore,
  type CheckoutStripeClient,
} from './stripe-checkout.js';

const SITE_ORIGIN = 'https://admiterepoli.com';
const BENCH_ORIGIN = 'http://127.0.0.1:4321';

interface RecordedWrite {
  uid: string;
  data: Partial<UserDoc>;
  options: { merge: true };
}

class FakeCheckoutFirestore implements CheckoutFirestore {
  readonly writes: RecordedWrite[] = [];
  private readonly users: Map<string, UserDoc>;

  constructor(users: Record<string, UserDoc> = {}) {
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
        set: async (data: Partial<UserDoc>, options: { merge: true }) => {
          this.writes.push({ uid, data, options });
          const existing = this.users.get(uid) ?? {};
          this.users.set(uid, { ...existing, ...data });
        },
      }),
    };
  }
}

class FakeCheckoutStripe implements CheckoutStripeClient {
  readonly createdCustomers: Stripe.CustomerCreateParams[] = [];
  readonly priceLookups: Stripe.PriceListParams[] = [];
  readonly createdSessions: Stripe.Checkout.SessionCreateParams[] = [];
  private readonly pricesByLookupKey: Map<string, string>;
  nextCustomerId = 'cus_sim_new';
  nextSessionUrl: string | null = 'https://checkout.stripe.com/c/pay/cs_sim_123';

  constructor(pricesByLookupKey: Record<string, string>) {
    this.pricesByLookupKey = new Map(Object.entries(pricesByLookupKey));
  }

  readonly customers = {
    create: async (params: Stripe.CustomerCreateParams) => {
      this.createdCustomers.push(params);
      return { id: this.nextCustomerId };
    },
  };

  readonly prices = {
    list: async (params: Stripe.PriceListParams) => {
      this.priceLookups.push(params);
      const keys = params.lookup_keys ?? [];
      const data = keys
        .map((key) => this.pricesByLookupKey.get(key))
        .filter((id): id is string => id !== undefined)
        .map((id) => ({ id }));
      return { data };
    },
  };

  readonly checkout = {
    sessions: {
      create: async (params: Stripe.Checkout.SessionCreateParams) => {
        this.createdSessions.push(params);
        return { url: this.nextSessionUrl };
      },
    },
  };
}

function makeDeps(
  users: Record<string, UserDoc> = {},
  options: {
    prices?: Record<string, string>;
    siteOrigin?: string;
    allowTestSimulation?: boolean | undefined;
  } = {},
): { deps: CheckoutDeps; db: FakeCheckoutFirestore; stripe: FakeCheckoutStripe } {
  const db = new FakeCheckoutFirestore(users);
  const stripe = new FakeCheckoutStripe(
    options.prices ?? {
      simulation_test: 'price_simulation_test_1',
    },
  );
  return {
    deps: {
      db,
      stripe,
      siteOrigin: options.siteOrigin ?? BENCH_ORIGIN,
      ...(options.allowTestSimulation !== undefined && {
        allowTestSimulation: options.allowTestSimulation,
      }),
    },
    db,
    stripe,
  };
}

function assertHttpsError(error: unknown, allowedCodes: readonly string[]): boolean {
  assert.ok(error instanceof HttpsError, `expected HttpsError, got ${String(error)}`);
  assert.ok(
    allowedCodes.includes(error.code),
    `expected one of [${allowedCodes.join(', ')}], got ${error.code}`,
  );
  return true;
}

describe('handleCreateCheckoutSession (single simulation)', () => {
  it('creates a one-time Checkout Session with withdrawal waiver for a Free account buying simulation_test', async () => {
    const { deps, db, stripe } = makeDeps(
      { 'uid-free': { status: 'free', email: 'elev@example.com' } },
      { allowTestSimulation: true },
    );

    const result = await handleCreateCheckoutSession(
      {
        auth: { uid: 'uid-free', token: { email: 'elev@example.com' } },
        data: { simulationId: 'simulation_test', cancelPath: '/simulare-test' },
      },
      deps,
    );

    assert.equal(result.url, 'https://checkout.stripe.com/c/pay/cs_sim_123');
    assert.equal(stripe.createdCustomers.length, 1);
    assert.equal(db.writes.length, 1);
    assert.deepEqual(db.writes[0], {
      uid: 'uid-free',
      data: { stripeCustomerId: 'cus_sim_new' },
      options: { merge: true },
    });

    assert.equal(stripe.priceLookups.length, 1);
    assert.deepEqual(stripe.priceLookups[0]?.lookup_keys, ['simulation_test']);

    assert.equal(stripe.createdSessions.length, 1);
    const session = stripe.createdSessions[0];
    assert.ok(session);
    assert.equal(session.mode, 'payment');
    assert.equal(session.customer, 'cus_sim_new');
    assert.equal(session.client_reference_id, 'uid-free');
    assert.deepEqual(session.line_items, [{ price: 'price_simulation_test_1', quantity: 1 }]);
    assert.equal(session.metadata?.['simulationId'], 'simulation_test');
    assert.equal(session.consent_collection?.terms_of_service, 'required');

    const tosAcceptance = session.custom_text?.terms_of_service_acceptance;
    const waiverText =
      typeof tosAcceptance === 'object' && tosAcceptance !== null ? tosAcceptance.message : '';
    assert.ok(waiverText.length > 0, 'expected Romanian withdrawal waiver custom_text');
    assert.match(waiverText, /14/, 'withdrawal waiver must mention the 14-day right of withdrawal');
    assert.match(waiverText, /retragere/i, 'withdrawal waiver must be in Romanian (retragere)');

    assert.equal(session.success_url, `${BENCH_ORIGIN}/simulare-test?checkout=success`);
    assert.equal(session.cancel_url, `${BENCH_ORIGIN}/simulare-test`);
  });

  it('returns to the simulation page on success even when bought from /simulari, and keeps cancelPath on-site', async () => {
    const { deps, stripe } = makeDeps(
      { 'uid-free': { status: 'free', stripeCustomerId: 'cus_1' } },
      { allowTestSimulation: true },
    );

    await handleCreateCheckoutSession(
      {
        auth: { uid: 'uid-free' },
        data: { simulationId: 'simulation_test', cancelPath: '/simulari' },
      },
      deps,
    );

    assert.equal(stripe.createdSessions[0]?.success_url, `${BENCH_ORIGIN}/simulare-test?checkout=success`);
    assert.equal(stripe.createdSessions[0]?.cancel_url, `${BENCH_ORIGIN}/simulari`);

    await handleCreateCheckoutSession(
      {
        auth: { uid: 'uid-free' },
        data: { simulationId: 'simulation_test', cancelPath: 'https://evil.example/steal' },
      },
      deps,
    );

    assert.equal(stripe.createdSessions[1]?.cancel_url, `${BENCH_ORIGIN}/`);
  });

  it('rejects null, empty, or non-string simulationId values without touching Stripe', async () => {
    const { deps, stripe } = makeDeps(
      { 'uid-free': { status: 'free', stripeCustomerId: 'cus_1' } },
      { allowTestSimulation: true },
    );

    for (const simulationId of [null, '', 42]) {
      await assert.rejects(
        () =>
          handleCreateCheckoutSession(
            {
              auth: { uid: 'uid-free' },
              data: { simulationId, cancelPath: '/simulari' },
            },
            deps,
          ),
        (err) => assertHttpsError(err, ['invalid-argument']),
      );
    }
    assert.equal(stripe.createdSessions.length, 0);
  });

  it('does not refuse a Paid or Pending-cancellation account buying a priced simulation', async () => {
    for (const user of [
      { status: 'paid' as const, billing: 'preadmitere' as const, stripeCustomerId: 'cus_paid' },
      {
        status: 'pending_cancellation' as const,
        billing: 'monthly' as const,
        stripeCustomerId: 'cus_pending',
      },
    ]) {
      const { deps, stripe } = makeDeps({ 'uid-plus': user }, { allowTestSimulation: true });

      const result = await handleCreateCheckoutSession(
        {
          auth: { uid: 'uid-plus', token: { email: 'plus@example.com' } },
          data: { simulationId: 'simulation_test', cancelPath: '/simulari' },
        },
        deps,
      );

      assert.equal(result.url, 'https://checkout.stripe.com/c/pay/cs_sim_123');
      assert.equal(stripe.createdCustomers.length, 0);
      assert.equal(stripe.createdSessions.length, 1);
      assert.equal(stripe.createdSessions[0]?.metadata?.['simulationId'], 'simulation_test');
    }
  });

  it('refuses a simulation with no price without touching Stripe', async () => {
    const { deps, stripe } = makeDeps(
      { 'uid-free': { status: 'free', email: 'elev@example.com', stripeCustomerId: 'cus_1' } },
      { allowTestSimulation: true },
    );

    for (const simulationId of ['simulare_09_05', 'simulare-21-07']) {
      await assert.rejects(
        () =>
          handleCreateCheckoutSession(
            {
              auth: { uid: 'uid-free', token: { email: 'elev@example.com' } },
              data: { simulationId, cancelPath: '/simulari' },
            },
            deps,
          ),
        (err) => assertHttpsError(err, ['failed-precondition', 'invalid-argument']),
      );
    }
    assert.equal(stripe.priceLookups.length, 0);
    assert.equal(stripe.createdSessions.length, 0);
  });

  it('refuses an unknown simulation id without touching Stripe', async () => {
    const { deps, stripe } = makeDeps(
      { 'uid-free': { status: 'free', stripeCustomerId: 'cus_1' } },
      { allowTestSimulation: true },
    );

    await assert.rejects(
      () =>
        handleCreateCheckoutSession(
          {
            auth: { uid: 'uid-free' },
            data: { simulationId: 'simulare-inexistenta', cancelPath: '/simulari' },
          },
          deps,
        ),
      (err) => assertHttpsError(err, ['invalid-argument', 'failed-precondition', 'not-found']),
    );
    assert.equal(stripe.createdSessions.length, 0);
  });

  it('refuses simulation_test when allowTestSimulation is false or omitted', async () => {
    for (const allowTestSimulation of [false, undefined]) {
      const { deps, stripe } = makeDeps(
        { 'uid-free': { status: 'free', stripeCustomerId: 'cus_1' } },
        { siteOrigin: SITE_ORIGIN, allowTestSimulation },
      );

      await assert.rejects(
        () =>
          handleCreateCheckoutSession(
            {
              auth: { uid: 'uid-free' },
              data: { simulationId: 'simulation_test', cancelPath: '/simulari' },
            },
            deps,
          ),
        (err) => assertHttpsError(err, ['failed-precondition', 'invalid-argument', 'not-found']),
      );
      assert.equal(stripe.createdSessions.length, 0);
    }
  });

  it('refuses a simulation the account already owns, whether Free or Paid', async () => {
    for (const status of ['free', 'paid'] as const) {
      const { deps, stripe } = makeDeps(
        {
          'uid-owner': {
            status,
            stripeCustomerId: 'cus_owner',
            purchasedSimulations: ['simulation_test'],
          },
        },
        { allowTestSimulation: true },
      );

      await assert.rejects(
        () =>
          handleCreateCheckoutSession(
            {
              auth: { uid: 'uid-owner' },
              data: { simulationId: 'simulation_test', cancelPath: '/simulare-test' },
            },
            deps,
          ),
        (err) => assertHttpsError(err, ['failed-precondition']),
      );
      assert.equal(stripe.createdSessions.length, 0);
    }
  });

  it('rejects a signed-out caller with unauthenticated', async () => {
    const { deps, stripe } = makeDeps({}, { allowTestSimulation: true });

    await assert.rejects(
      () =>
        handleCreateCheckoutSession(
          {
            auth: undefined,
            data: { simulationId: 'simulation_test', cancelPath: '/simulare-test' },
          },
          deps,
        ),
      (err) => assertHttpsError(err, ['unauthenticated']),
    );
    assert.equal(stripe.createdSessions.length, 0);
  });

  it('fails without creating a Checkout Session when no Stripe price matches the simulation lookup key', async () => {
    const { deps, stripe } = makeDeps(
      { 'uid-free': { status: 'free', stripeCustomerId: 'cus_1' } },
      { prices: {}, allowTestSimulation: true },
    );

    await assert.rejects(
      () =>
        handleCreateCheckoutSession(
          {
            auth: { uid: 'uid-free' },
            data: { simulationId: 'simulation_test', cancelPath: '/simulare-test' },
          },
          deps,
        ),
      (err) => assertHttpsError(err, ['internal']),
    );
    assert.equal(stripe.createdSessions.length, 0);
  });
});
