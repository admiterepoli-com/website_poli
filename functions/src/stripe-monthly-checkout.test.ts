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
          return {
            exists: doc !== undefined,
            data: () => doc,
          };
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
  nextCustomerId = 'cus_monthly_new';
  nextSessionUrl: string | null = 'https://checkout.stripe.com/c/pay/cs_test_monthly';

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
  prices: Record<string, string> = {
    student_plus_monthly: 'price_monthly_1',
    student_plus_preadmitere: 'price_preadmitere_1',
    student_plus_admitere: 'price_admitere_1',
  },
): { deps: CheckoutDeps; db: FakeCheckoutFirestore; stripe: FakeCheckoutStripe } {
  const db = new FakeCheckoutFirestore(users);
  const stripe = new FakeCheckoutStripe(prices);
  return {
    deps: { db, stripe, siteOrigin: SITE_ORIGIN },
    db,
    stripe,
  };
}

function assertHttpsErrorCode(error: unknown, expectedCode: string): boolean {
  assert.ok(error instanceof HttpsError, `expected HttpsError, got ${String(error)}`);
  assert.equal(error.code, expectedCode);
  return true;
}

describe('handleCreateCheckoutSession (monthly subscription)', () => {
  it('creates a subscription-mode Checkout Session for Lunar with lookup key student_plus_monthly and withdrawal waiver', async () => {
    const { deps, db, stripe } = makeDeps({
      'uid-free': { status: 'free', email: 'elev@example.com' },
    });

    const result = await handleCreateCheckoutSession(
      {
        auth: { uid: 'uid-free', token: { email: 'elev@example.com' } },
        data: { billing: 'monthly', cancelPath: '/informatii' },
      },
      deps,
    );

    assert.equal(result.url, 'https://checkout.stripe.com/c/pay/cs_test_monthly');
    assert.equal(stripe.createdCustomers.length, 1);
    assert.deepEqual(db.writes, [
      {
        uid: 'uid-free',
        data: { stripeCustomerId: 'cus_monthly_new' },
        options: { merge: true },
      },
    ]);

    assert.equal(stripe.priceLookups.length, 1);
    assert.deepEqual(stripe.priceLookups[0]?.lookup_keys, ['student_plus_monthly']);

    assert.equal(stripe.createdSessions.length, 1);
    const session = stripe.createdSessions[0];
    assert.ok(session);
    assert.equal(session.mode, 'subscription');
    assert.equal(session.customer, 'cus_monthly_new');
    assert.equal(session.client_reference_id, 'uid-free');
    assert.deepEqual(session.line_items, [{ price: 'price_monthly_1', quantity: 1 }]);
    assert.equal(session.metadata?.['billing'], 'monthly');
    assert.equal(session.subscription_data?.metadata?.['uid'], 'uid-free');
    assert.equal(session.consent_collection?.terms_of_service, 'required');

    const tosAcceptance = session.custom_text?.terms_of_service_acceptance;
    const waiverText =
      typeof tosAcceptance === 'object' && tosAcceptance !== null ? tosAcceptance.message : '';
    assert.ok(waiverText.length > 0, 'expected Romanian withdrawal waiver custom_text');
    assert.match(waiverText, /14/, 'withdrawal waiver must mention the 14-day right of withdrawal');
    assert.match(waiverText, /retragere/i, 'withdrawal waiver must be in Romanian (retragere)');

    assert.ok(
      session.success_url?.startsWith(`${SITE_ORIGIN}/profil?checkout=success`),
      `expected success_url to target /profil?checkout=success, got ${String(session.success_url)}`,
    );
    assert.equal(session.cancel_url, `${SITE_ORIGIN}/informatii`);
  });

  it('reuses an existing stripeCustomerId for Lunar without creating another Customer', async () => {
    const { deps, db, stripe } = makeDeps({
      'uid-existing': {
        status: 'free',
        email: 'existing@example.com',
        stripeCustomerId: 'cus_existing_99',
      },
    });

    const result = await handleCreateCheckoutSession(
      {
        auth: { uid: 'uid-existing', token: { email: 'existing@example.com' } },
        data: { billing: 'monthly', cancelPath: '/profil' },
      },
      deps,
    );

    assert.equal(result.url, 'https://checkout.stripe.com/c/pay/cs_test_monthly');
    assert.equal(stripe.createdCustomers.length, 0);
    assert.equal(db.writes.length, 0);
    assert.equal(stripe.createdSessions[0]?.customer, 'cus_existing_99');
    assert.equal(stripe.createdSessions[0]?.mode, 'subscription');
  });

  it('refuses Lunar checkout for a Paid account with failed-precondition', async () => {
    const { deps, stripe } = makeDeps({
      'uid-paid': { status: 'paid', billing: 'monthly', email: 'paid@example.com' },
    });

    await assert.rejects(
      () =>
        handleCreateCheckoutSession(
          {
            auth: { uid: 'uid-paid', token: { email: 'paid@example.com' } },
            data: { billing: 'monthly', cancelPath: '/profil' },
          },
          deps,
        ),
      (err) => assertHttpsErrorCode(err, 'failed-precondition'),
    );
    assert.equal(stripe.createdCustomers.length, 0);
    assert.equal(stripe.createdSessions.length, 0);
  });

  it('refuses Lunar checkout for a Pending-cancellation account with failed-precondition', async () => {
    const { deps, stripe } = makeDeps({
      'uid-pending': { status: 'pending_cancellation', billing: 'monthly', email: 'pending@example.com' },
    });

    await assert.rejects(
      () =>
        handleCreateCheckoutSession(
          {
            auth: { uid: 'uid-pending', token: { email: 'pending@example.com' } },
            data: { billing: 'monthly', cancelPath: '/profil' },
          },
          deps,
        ),
      (err) => assertHttpsErrorCode(err, 'failed-precondition'),
    );
    assert.equal(stripe.createdSessions.length, 0);
  });

  it('fails without creating a Checkout Session when student_plus_monthly price is missing', async () => {
    const { deps, stripe } = makeDeps(
      { 'uid-free': { status: 'free', email: 'elev@example.com', stripeCustomerId: 'cus_1' } },
      {},
    );

    await assert.rejects(
      () =>
        handleCreateCheckoutSession(
          {
            auth: { uid: 'uid-free', token: { email: 'elev@example.com' } },
            data: { billing: 'monthly', cancelPath: '/' },
          },
          deps,
        ),
      (err) => err instanceof HttpsError,
    );
    assert.equal(stripe.createdSessions.length, 0);
  });

  it('rejects a signed-out caller requesting Lunar with unauthenticated', async () => {
    const { deps, stripe } = makeDeps();

    await assert.rejects(
      () =>
        handleCreateCheckoutSession(
          {
            auth: undefined,
            data: { billing: 'monthly', cancelPath: '/profil' },
          },
          deps,
        ),
      (err) => assertHttpsErrorCode(err, 'unauthenticated'),
    );
    assert.equal(stripe.createdCustomers.length, 0);
    assert.equal(stripe.createdSessions.length, 0);
  });

  it('falls back to site origin for an external cancelPath on Lunar checkout', async () => {
    const { deps, stripe } = makeDeps({
      'uid-free': { status: 'free', email: 'elev@example.com', stripeCustomerId: 'cus_1' },
    });

    await handleCreateCheckoutSession(
      {
        auth: { uid: 'uid-free', token: { email: 'elev@example.com' } },
        data: { billing: 'monthly', cancelPath: 'https://evil.example/phish' },
      },
      deps,
    );

    assert.equal(stripe.createdSessions[0]?.cancel_url, `${SITE_ORIGIN}/`);
  });
});
