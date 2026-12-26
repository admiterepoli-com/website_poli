import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { HttpsError } from 'firebase-functions/v2/https';
import type Stripe from 'stripe';

import type { UserDoc } from '../../shared/firestore.js';
import {
  handleCreatePortalSession,
  type PortalCallableRequest,
  type PortalDeps,
  type PortalFirestore,
  type PortalStripeClient,
} from './stripe-portal.js';

const SITE_ORIGIN = 'https://admiterepoli.com';

class FakePortalFirestore implements PortalFirestore {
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
      }),
    };
  }
}

class FakePortalStripe implements PortalStripeClient {
  readonly createdSessions: Stripe.BillingPortal.SessionCreateParams[] = [];
  nextPortalUrl = 'https://billing.stripe.com/p/session/bps_test_123';

  readonly billingPortal = {
    sessions: {
      create: async (params: Stripe.BillingPortal.SessionCreateParams) => {
        this.createdSessions.push(params);
        return { url: this.nextPortalUrl };
      },
    },
  };
}

function makeDeps(users: Record<string, UserDoc> = {}): {
  deps: PortalDeps;
  stripe: FakePortalStripe;
} {
  const db = new FakePortalFirestore(users);
  const stripe = new FakePortalStripe();
  return {
    deps: { db, stripe, siteOrigin: SITE_ORIGIN },
    stripe,
  };
}

function assertHttpsErrorCode(error: unknown, expectedCode: string): boolean {
  assert.ok(error instanceof HttpsError, `expected HttpsError, got ${String(error)}`);
  assert.equal(error.code, expectedCode);
  return true;
}

describe('handleCreatePortalSession', () => {
  it('rejects a signed-out caller with unauthenticated', async () => {
    const { deps, stripe } = makeDeps();
    const request: PortalCallableRequest = { auth: undefined };

    await assert.rejects(
      () => handleCreatePortalSession(request, deps),
      (err) => assertHttpsErrorCode(err, 'unauthenticated'),
    );
    assert.equal(stripe.createdSessions.length, 0);
  });

  it('fails with failed-precondition when the account has no user document or no stripeCustomerId', async () => {
    const { deps, stripe } = makeDeps({
      'uid-no-customer': { status: 'free', email: 'free@example.com' },
      'uid-empty-customer': { status: 'paid', stripeCustomerId: '' },
    });

    for (const uid of ['uid-missing', 'uid-no-customer', 'uid-empty-customer']) {
      await assert.rejects(
        () => handleCreatePortalSession({ auth: { uid } }, deps),
        (err) => assertHttpsErrorCode(err, 'failed-precondition'),
      );
    }
    assert.equal(stripe.createdSessions.length, 0);
  });

  it('returns a Customer Portal URL returning to /profil for every account with a stripeCustomerId', async () => {
    const accounts: Array<{ uid: string; doc: UserDoc; customerId: string }> = [
      {
        uid: 'uid-monthly',
        doc: {
          status: 'paid',
          billing: 'monthly',
          stripeCustomerId: 'cus_monthly_1',
          stripeSubscriptionId: 'sub_1',
        },
        customerId: 'cus_monthly_1',
      },
      {
        uid: 'uid-pending',
        doc: {
          status: 'pending_cancellation',
          billing: 'monthly',
          stripeCustomerId: 'cus_pending_1',
          stripeSubscriptionId: 'sub_2',
        },
        customerId: 'cus_pending_1',
      },
      {
        uid: 'uid-fixed-term',
        doc: {
          status: 'paid',
          billing: 'preadmitere',
          stripeCustomerId: 'cus_fixed_1',
        },
        customerId: 'cus_fixed_1',
      },
      {
        uid: 'uid-free-past-buyer',
        doc: {
          status: 'free',
          stripeCustomerId: 'cus_past_1',
        },
        customerId: 'cus_past_1',
      },
    ];

    const users = Object.fromEntries(accounts.map(({ uid, doc }) => [uid, doc]));
    const { deps, stripe } = makeDeps(users);

    for (const { uid, customerId } of accounts) {
      const result = await handleCreatePortalSession({ auth: { uid } }, deps);
      assert.equal(result.url, 'https://billing.stripe.com/p/session/bps_test_123');
      const created = stripe.createdSessions.at(-1);
      assert.deepEqual(created, {
        customer: customerId,
        return_url: `${SITE_ORIGIN}/profil`,
        locale: 'ro',
      });
    }
    assert.equal(stripe.createdSessions.length, accounts.length);
  });
});
