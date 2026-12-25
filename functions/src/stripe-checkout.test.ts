import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { HttpsError } from 'firebase-functions/v2/https';
import type Stripe from 'stripe';

import type { UserDoc } from '../../shared/firestore.js';
import {
  handleCreateCheckoutSession,
  type CheckoutCallableRequest,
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
  readonly createdCustomerOptions: Array<Stripe.RequestOptions | undefined> = [];
  readonly priceLookups: Stripe.PriceListParams[] = [];
  readonly createdSessions: Stripe.Checkout.SessionCreateParams[] = [];
  private readonly pricesByLookupKey: Map<string, string>;
  nextCustomerId = 'cus_test_new';
  nextSessionUrl: string | null = 'https://checkout.stripe.com/c/pay/cs_test_123';

  constructor(pricesByLookupKey: Record<string, string>) {
    this.pricesByLookupKey = new Map(Object.entries(pricesByLookupKey));
  }

  readonly customers = {
    create: async (params: Stripe.CustomerCreateParams, options?: Stripe.RequestOptions) => {
      this.createdCustomers.push(params);
      this.createdCustomerOptions.push(options);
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
    student_plus_preadmitere: 'price_preadmitere_1',
    student_plus_admitere: 'price_admitere_1',
    student_plus_monthly: 'price_monthly_1',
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

describe('handleCreateCheckoutSession', () => {
  it('rejects a signed-out caller with unauthenticated', async () => {
    const { deps, db, stripe } = makeDeps();
    const request: CheckoutCallableRequest = {
      auth: undefined,
      data: { billing: 'preadmitere', cancelPath: '/informatii' },
    };

    await assert.rejects(
      () => handleCreateCheckoutSession(request, deps),
      (err) => assertHttpsErrorCode(err, 'unauthenticated'),
    );
    assert.equal(stripe.createdCustomers.length, 0);
    assert.equal(stripe.createdSessions.length, 0);
    assert.equal(db.writes.length, 0);
  });

  it('rejects invalid input with invalid-argument', async () => {
    const { deps, stripe } = makeDeps({ 'uid-1': { status: 'free', email: 'elev@example.com' } });
    const invalidInputs: unknown[] = [{}, { billing: 'yearly' }, null];

    for (const data of invalidInputs) {
      await assert.rejects(
        () =>
          handleCreateCheckoutSession(
            { auth: { uid: 'uid-1', token: { email: 'elev@example.com' } }, data },
            deps,
          ),
        (err) => assertHttpsErrorCode(err, 'invalid-argument'),
      );
    }
    assert.equal(stripe.createdSessions.length, 0);
  });

  it('refuses Student Plus checkout for a Paid account with failed-precondition', async () => {
    const { deps, stripe } = makeDeps({
      'uid-paid': { status: 'paid', billing: 'preadmitere', email: 'paid@example.com' },
    });

    await assert.rejects(
      () =>
        handleCreateCheckoutSession(
          {
            auth: { uid: 'uid-paid', token: { email: 'paid@example.com' } },
            data: { billing: 'admitere', cancelPath: '/profil' },
          },
          deps,
        ),
      (err) => assertHttpsErrorCode(err, 'failed-precondition'),
    );
    assert.equal(stripe.createdCustomers.length, 0);
    assert.equal(stripe.createdSessions.length, 0);
  });

  it('refuses Student Plus checkout for a Pending-cancellation account with failed-precondition', async () => {
    const { deps, stripe } = makeDeps({
      'uid-pending': { status: 'pending_cancellation', billing: 'monthly', email: 'pending@example.com' },
    });

    await assert.rejects(
      () =>
        handleCreateCheckoutSession(
          {
            auth: { uid: 'uid-pending', token: { email: 'pending@example.com' } },
            data: { billing: 'preadmitere', cancelPath: '/profil' },
          },
          deps,
        ),
      (err) => assertHttpsErrorCode(err, 'failed-precondition'),
    );
    assert.equal(stripe.createdSessions.length, 0);
  });

  it('creates a Stripe Customer once, stores stripeCustomerId, requires the withdrawal waiver, and returns the Checkout URL for Preadmitere', async () => {
    const { deps, db, stripe } = makeDeps({
      'uid-free': { status: 'free', email: 'elev@example.com' },
    });

    const result = await handleCreateCheckoutSession(
      {
        auth: { uid: 'uid-free', token: { email: 'elev@example.com' } },
        data: { billing: 'preadmitere', cancelPath: '/informatii' },
      },
      deps,
    );

    assert.equal(result.url, 'https://checkout.stripe.com/c/pay/cs_test_123');

    assert.equal(stripe.createdCustomers.length, 1);
    assert.equal(stripe.createdCustomers[0]?.email, 'elev@example.com');

    assert.equal(db.writes.length, 1);
    assert.deepEqual(db.writes[0], {
      uid: 'uid-free',
      data: { stripeCustomerId: 'cus_test_new' },
      options: { merge: true },
    });

    assert.equal(stripe.priceLookups.length, 1);
    assert.deepEqual(stripe.priceLookups[0]?.lookup_keys, ['student_plus_preadmitere']);

    assert.equal(stripe.createdSessions.length, 1);
    const session = stripe.createdSessions[0];
    assert.ok(session);
    assert.equal(session.mode, 'payment');
    assert.equal(session.customer, 'cus_test_new');
    assert.equal(session.client_reference_id, 'uid-free');
    assert.deepEqual(session.line_items, [{ price: 'price_preadmitere_1', quantity: 1 }]);
    assert.equal(session.metadata?.['billing'], 'preadmitere');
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

  it('reuses an existing stripeCustomerId for Admitere without creating another Customer', async () => {
    const { deps, db, stripe } = makeDeps({
      'uid-existing': {
        status: 'free',
        email: 'existing@example.com',
        stripeCustomerId: 'cus_existing_42',
      },
    });

    const result = await handleCreateCheckoutSession(
      {
        auth: { uid: 'uid-existing', token: { email: 'existing@example.com' } },
        data: { billing: 'admitere', cancelPath: '/simulari' },
      },
      deps,
    );

    assert.equal(result.url, 'https://checkout.stripe.com/c/pay/cs_test_123');
    assert.equal(stripe.createdCustomers.length, 0);
    assert.equal(db.writes.length, 0);

    assert.deepEqual(stripe.priceLookups[0]?.lookup_keys, ['student_plus_admitere']);
    const session = stripe.createdSessions[0];
    assert.ok(session);
    assert.equal(session.mode, 'payment');
    assert.equal(session.customer, 'cus_existing_42');
    assert.equal(session.client_reference_id, 'uid-existing');
    assert.deepEqual(session.line_items, [{ price: 'price_admitere_1', quantity: 1 }]);
    assert.equal(session.metadata?.['billing'], 'admitere');
    assert.equal(session.consent_collection?.terms_of_service, 'required');
    assert.equal(session.cancel_url, `${SITE_ORIGIN}/simulari`);
  });

  it('keeps cancel_url on the site origin when cancelPath is missing or points off-site', async () => {
    const { deps, stripe } = makeDeps({
      'uid-free': { status: 'free', email: 'elev@example.com', stripeCustomerId: 'cus_1' },
    });

    for (const cancelPath of [undefined, 'https://evil.example/phish', '//evil.example/phish']) {
      await handleCreateCheckoutSession(
        {
          auth: { uid: 'uid-free', token: { email: 'elev@example.com' } },
          data:
            cancelPath === undefined ? { billing: 'preadmitere' } : { billing: 'preadmitere', cancelPath },
        },
        deps,
      );
      const session = stripe.createdSessions.at(-1);
      assert.ok(session);
      assert.ok(session.cancel_url);
      assert.ok(session.cancel_url.startsWith(`${SITE_ORIGIN}/`), `unsafe cancel_url: ${session.cancel_url}`);
      assert.ok(!session.cancel_url.includes('evil.example'));
    }
  });

  it('fails without creating a Checkout Session when no Stripe price matches the lookup key', async () => {
    const { deps, stripe } = makeDeps(
      { 'uid-free': { status: 'free', email: 'elev@example.com', stripeCustomerId: 'cus_1' } },
      {},
    );

    await assert.rejects(
      () =>
        handleCreateCheckoutSession(
          {
            auth: { uid: 'uid-free', token: { email: 'elev@example.com' } },
            data: { billing: 'preadmitere', cancelPath: '/' },
          },
          deps,
        ),
      (err) => err instanceof HttpsError,
    );
    assert.equal(stripe.createdSessions.length, 0);
  });

  it('rejects monthly billing and simulationId with unimplemented before touching Stripe', async () => {
    const { deps, stripe } = makeDeps({ 'uid-free': { status: 'free', email: 'elev@example.com' } });

    for (const data of [
      { billing: 'monthly', cancelPath: '/' },
      { simulationId: 'simulare_09_05', cancelPath: '/simulari' },
    ]) {
      await assert.rejects(
        () =>
          handleCreateCheckoutSession(
            { auth: { uid: 'uid-free', token: { email: 'elev@example.com' } }, data },
            deps,
          ),
        (err) => assertHttpsErrorCode(err, 'unimplemented'),
      );
    }
    assert.equal(stripe.createdCustomers.length, 0);
    assert.equal(stripe.createdSessions.length, 0);
  });

  it('passes customer idempotency key and uid metadata, and falls back to Firestore email or omits it', async () => {
    const { deps, db, stripe } = makeDeps({
      'uid-doc-email': { status: 'free', email: 'stored@example.com' },
    });

    await handleCreateCheckoutSession(
      { auth: { uid: 'uid-doc-email' }, data: { billing: 'preadmitere', cancelPath: '/profil?tab=1' } },
      deps,
    );
    assert.deepEqual(stripe.createdCustomers[0], {
      email: 'stored@example.com',
      metadata: { uid: 'uid-doc-email' },
    });
    assert.deepEqual(stripe.createdCustomerOptions[0], { idempotencyKey: 'customer-uid-doc-email' });
    assert.equal(stripe.createdSessions[0]?.locale, 'ro');
    assert.equal(stripe.createdSessions[0]?.cancel_url, `${SITE_ORIGIN}/profil?tab=1`);

    await handleCreateCheckoutSession({ auth: { uid: 'uid-no-doc' }, data: { billing: 'admitere' } }, deps);
    assert.deepEqual(stripe.createdCustomers[1], { metadata: { uid: 'uid-no-doc' } });
    assert.equal(db.writes.at(-1)?.uid, 'uid-no-doc');
  });

  it('rejects javascript:, backslash, and lookalike-host cancelPath values back to site home', async () => {
    const { deps, stripe } = makeDeps({
      'uid-free': { status: 'free', stripeCustomerId: 'cus_1' },
    });

    for (const cancelPath of [
      'javascript:alert(1)',
      '\\\\evil.example/phish',
      'https://admiterepoli.com.evil.example/phish',
    ]) {
      await handleCreateCheckoutSession(
        { auth: { uid: 'uid-free' }, data: { billing: 'preadmitere', cancelPath } },
        deps,
      );
      assert.equal(stripe.createdSessions.at(-1)?.cancel_url, `${SITE_ORIGIN}/`);
    }
  });

  it('fails with internal when Stripe returns a Checkout Session without a URL', async () => {
    const { deps, stripe } = makeDeps({
      'uid-free': { status: 'free', stripeCustomerId: 'cus_1' },
    });
    stripe.nextSessionUrl = null;

    await assert.rejects(
      () =>
        handleCreateCheckoutSession(
          { auth: { uid: 'uid-free' }, data: { billing: 'preadmitere', cancelPath: '/' } },
          deps,
        ),
      (err) => assertHttpsErrorCode(err, 'internal'),
    );
  });
});
