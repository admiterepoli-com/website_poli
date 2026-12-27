import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type Stripe from 'stripe';

import type { UserDoc } from '../../shared/firestore.js';
import { handleCreatePortalSession, type PortalDeps } from './stripe-portal.js';
import { assertHttpsErrorCode, FakeUsersFirestore, SITE_ORIGIN } from './stripe-test-helpers.js';

const UID = 'uid-1';
const PORTAL_URL = 'https://billing.stripe.com/p/session/bps_test_123';

function makePortalDeps(users: Record<string, UserDoc>) {
  const createdSessions: Stripe.BillingPortal.SessionCreateParams[] = [];
  const deps: PortalDeps = {
    db: new FakeUsersFirestore(users),
    stripe: {
      billingPortal: {
        sessions: {
          create: async (params) => {
            createdSessions.push(params);
            return { url: PORTAL_URL };
          },
        },
      },
    },
    siteOrigin: SITE_ORIGIN,
  };
  return { deps, createdSessions };
}

describe('handleCreatePortalSession', () => {
  for (const { name, auth, users, code } of [
    { name: 'a signed-out caller', auth: undefined, users: {}, code: 'unauthenticated' },
    { name: 'an account without a document', auth: { uid: UID }, users: {}, code: 'failed-precondition' },
    {
      name: 'an account that never bought',
      auth: { uid: UID },
      users: { [UID]: { status: 'free' as const } },
      code: 'failed-precondition',
    },
    {
      name: 'an account with an empty Customer id',
      auth: { uid: UID },
      users: { [UID]: { status: 'paid' as const, stripeCustomerId: '' } },
      code: 'failed-precondition',
    },
  ]) {
    it(`refuses ${name}`, async () => {
      const { deps, createdSessions } = makePortalDeps(users);
      await assert.rejects(handleCreatePortalSession({ auth }, deps), (error) =>
        assertHttpsErrorCode(error, code),
      );
      assert.deepEqual(createdSessions, []);
    });
  }

  const buyers: UserDoc[] = [
    { status: 'paid', billing: 'monthly' },
    { status: 'pending_cancellation', billing: 'monthly' },
    { status: 'paid', billing: 'preadmitere' },
    { status: 'free' },
  ];
  for (const buyer of buyers) {
    it(`opens the Customer Portal for the buyer ${JSON.stringify(buyer)}, returning to /profil`, async () => {
      const { deps, createdSessions } = makePortalDeps({ [UID]: { ...buyer, stripeCustomerId: 'cus_1' } });

      assert.deepEqual(await handleCreatePortalSession({ auth: { uid: UID } }, deps), { url: PORTAL_URL });
      assert.deepEqual(createdSessions, [
        { customer: 'cus_1', return_url: `${SITE_ORIGIN}/profil`, locale: 'ro' },
      ]);
    });
  }
});
