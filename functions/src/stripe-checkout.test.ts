import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { UserDoc } from '../../shared/firestore.js';
import { handleCreateCheckoutSession } from './stripe-checkout.js';
import {
  assertHttpsErrorCode,
  countErrorLogs,
  makeCheckoutDeps,
  SITE_ORIGIN,
} from './stripe-test-helpers.js';

const UID = 'uid-1';
const BILLING_IDS = ['monthly', 'preadmitere', 'admitere'] as const;
const BENCH = { allowTestSimulation: true };
const TEST_SIMULATION = { simulationId: 'simulation_test' };
const RETURNING_BUYER: UserDoc = { status: 'free', stripeCustomerId: 'cus_existing' };

async function buy(data: unknown, user: UserDoc = RETURNING_BUYER) {
  const { deps, db, stripe } = makeCheckoutDeps({ [UID]: user }, BENCH);
  const { url } = await handleCreateCheckoutSession({ auth: { uid: UID }, data }, deps);
  const [session] = stripe.createdSessions;
  assert.ok(session);
  return { url, session, db, stripe };
}

describe('handleCreateCheckoutSession', () => {
  for (const { item, lookupKey, successPath, sessionParams } of [
    {
      item: { billing: 'monthly' },
      lookupKey: 'student_plus_monthly',
      successPath: '/profil?checkout=success',
      sessionParams: { mode: 'subscription', subscription_data: { metadata: { uid: UID } } },
    },
    {
      item: { billing: 'preadmitere' },
      lookupKey: 'student_plus_preadmitere',
      successPath: '/profil?checkout=success',
      sessionParams: { mode: 'payment' },
    },
    {
      item: { billing: 'admitere' },
      lookupKey: 'student_plus_admitere',
      successPath: '/profil?checkout=success',
      sessionParams: { mode: 'payment' },
    },
    {
      item: TEST_SIMULATION,
      lookupKey: 'simulation_test',
      successPath: '/simulare-test?checkout=success',
      sessionParams: { mode: 'payment' },
    },
  ]) {
    it(`opens a Checkout Session with the withdrawal waiver for ${lookupKey}`, async () => {
      const { url, session, db, stripe } = await buy(
        { ...item, cancelPath: '/informatii' },
        { status: 'free' },
      );

      assert.equal(url, 'https://checkout.stripe.com/c/pay/cs_test_123');
      assert.deepEqual(stripe.priceLookups, [{ lookup_keys: [lookupKey], active: true, limit: 1 }]);
      assert.deepEqual(db.writes, [{ uid: UID, data: { stripeCustomerId: 'cus_new' } }]);

      const { custom_text: customText, ...params } = session;
      assert.deepEqual(params, {
        ...sessionParams,
        metadata: item,
        locale: 'ro',
        customer: 'cus_new',
        client_reference_id: UID,
        line_items: [{ price: `price_of_${lookupKey}`, quantity: 1 }],
        consent_collection: { terms_of_service: 'required' },
        success_url: `${SITE_ORIGIN}${successPath}`,
        cancel_url: `${SITE_ORIGIN}/informatii`,
      });
      assert.match(
        JSON.stringify(customText?.terms_of_service_acceptance),
        /dreptul de retragere de 14 zile/,
      );
    });
  }

  it('reuses the Stripe Customer of a returning buyer', async () => {
    const { session, db, stripe } = await buy({ billing: 'admitere' });

    assert.equal(session.customer, 'cus_existing');
    assert.deepEqual(stripe.createdCustomers, []);
    assert.deepEqual(db.writes, []);
  });

  for (const { source, tokenEmail, user, email } of [
    { source: 'the sign-in token', tokenEmail: 'token@example.com', user: {}, email: 'token@example.com' },
    { source: 'the user document', user: { email: 'stored@example.com' }, email: 'stored@example.com' },
    { source: 'neither', user: {}, email: undefined },
  ]) {
    it(`creates one Customer per account, with the email from ${source}`, async () => {
      const { deps, stripe } = makeCheckoutDeps({ [UID]: user });
      const auth = { uid: UID, token: { email: tokenEmail } };

      await handleCreateCheckoutSession({ auth, data: { billing: 'preadmitere' } }, deps);

      assert.deepEqual(stripe.createdCustomers, [
        {
          params: { ...(email && { email }), metadata: { uid: UID } },
          options: { idempotencyKey: `customer-${UID}` },
        },
      ]);
    });
  }

  for (const [cancelPath, cancelUrl] of [
    ['/profil?tab=1', `${SITE_ORIGIN}/profil?tab=1`],
    [undefined, `${SITE_ORIGIN}/`],
    ['https://evil.example/phish', `${SITE_ORIGIN}/`],
    ['//evil.example/phish', `${SITE_ORIGIN}/`],
    ['\\\\evil.example/phish', `${SITE_ORIGIN}/`],
    ['https://admiterepoli.com.evil.example/phish', `${SITE_ORIGIN}/`],
    ['javascript:alert(1)', `${SITE_ORIGIN}/`],
    ['http://[', `${SITE_ORIGIN}/`],
  ]) {
    it(`cancelling returns to ${cancelUrl} for cancelPath ${cancelPath}`, async () => {
      const { session } = await buy({ billing: 'preadmitere', cancelPath });
      assert.equal(session.cancel_url, cancelUrl);
    });
  }

  for (const status of ['paid', 'pending_cancellation'] as const) {
    it(`sells a simulation to a ${status} account`, async () => {
      const { session } = await buy(TEST_SIMULATION, { ...RETURNING_BUYER, status });
      assert.deepEqual(session.metadata, TEST_SIMULATION);
    });
  }

  const refusals: Array<{
    name: string;
    data: unknown;
    code: string;
    user?: UserDoc;
    isSignedOut?: boolean;
    deployment?: { allowTestSimulation?: boolean };
  }> = [
    { name: 'a signed-out caller', data: { billing: 'monthly' }, code: 'unauthenticated', isSignedOut: true },
    ...[null, {}, { billing: 'yearly' }].map((data) => ({
      name: `the order ${JSON.stringify(data)}`,
      data,
      code: 'invalid-argument',
    })),
    ...[null, '', 42, 'simulare-inexistenta', 'simulare_09_05', 'simulare-21-07'].map((simulationId) => ({
      name: `the unknown or unpriced simulation ${JSON.stringify(simulationId)}`,
      data: { simulationId },
      code: 'invalid-argument',
    })),
    {
      name: 'the test simulation unless the deployment allows it',
      data: TEST_SIMULATION,
      code: 'invalid-argument',
      deployment: {},
    },
    ...(['paid', 'pending_cancellation'] as const).flatMap((status) =>
      BILLING_IDS.map((billing) => ({
        name: `${billing} for a ${status} account`,
        data: { billing },
        code: 'failed-precondition',
        user: { status },
      })),
    ),
    ...(['free', 'paid'] as const).map((status) => ({
      name: `a simulation that a ${status} account already owns`,
      data: TEST_SIMULATION,
      code: 'failed-precondition',
      user: { status, purchasedSimulations: ['simulation_test'] },
    })),
  ];
  for (const { name, data, code, user = {}, isSignedOut, deployment = BENCH } of refusals) {
    it(`refuses ${name} without touching Stripe`, async () => {
      const { deps, db, stripe } = makeCheckoutDeps({ [UID]: user }, deployment);
      const auth = isSignedOut ? undefined : { uid: UID };

      await assert.rejects(handleCreateCheckoutSession({ auth, data }, deps), (error) =>
        assertHttpsErrorCode(error, code),
      );
      assert.deepEqual(stripe.priceLookups, []);
      assert.deepEqual(stripe.createdCustomers, []);
      assert.deepEqual(stripe.createdSessions, []);
      assert.deepEqual(db.writes, []);
    });
  }

  it('fails without opening a Checkout Session when Stripe has no price for the lookup key', async () => {
    const { deps, stripe } = makeCheckoutDeps({ [UID]: RETURNING_BUYER }, { hasPrices: false });

    const errorLogs = await countErrorLogs(() =>
      assert.rejects(
        handleCreateCheckoutSession({ auth: { uid: UID }, data: { billing: 'monthly' } }, deps),
        (error) => assertHttpsErrorCode(error, 'internal'),
      ),
    );
    assert.equal(errorLogs, 1);
    assert.deepEqual(stripe.createdSessions, []);
  });

  it('fails when Stripe returns a Checkout Session without a URL', async () => {
    const { deps, stripe } = makeCheckoutDeps({ [UID]: RETURNING_BUYER });
    stripe.sessionUrl = null;

    await assert.rejects(
      handleCreateCheckoutSession({ auth: { uid: UID }, data: { billing: 'monthly' } }, deps),
      (error) => assertHttpsErrorCode(error, 'internal'),
    );
  });
});
