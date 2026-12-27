import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import type Stripe from 'stripe';

import type { UserDoc } from '../../shared/firestore.js';
import type { RefundedPurchase } from './stripe-refunds.js';
import {
  buildCheckoutEvent,
  buildRefundEvent,
  buildSubscription,
  buildSubscriptionEvent,
  buildUnknownEvent,
} from './stripe-test-helpers.js';
import { planStripeWebhookWrite, type StripeWebhookUserWrite } from './stripe-webhook.js';

type User = UserDoc<Timestamp>;

const UID = 'uid-1';
const EVENT_SECONDS = 1_780_000_000;
const FIRST_PERIOD_END = 1_782_000_000;
const SECOND_PERIOD_END = 1_784_678_400;

const atSeconds = (seconds: number): Timestamp => Timestamp.fromMillis(seconds * 1000);
const EVENT_TIME = atSeconds(EVENT_SECONDS);

const FREE = { status: 'free' } as const satisfies User;
const ON_PREADMITERE = {
  status: 'paid',
  billing: 'preadmitere',
  accessUntil: Timestamp.fromDate(new Date('2027-04-05T23:59:59+03:00')),
  paidAt: EVENT_TIME,
} as const satisfies User;
const ON_ADMITERE = {
  status: 'paid',
  billing: 'admitere',
  accessUntil: Timestamp.fromDate(new Date('2027-07-31T23:59:59+03:00')),
  paidAt: EVENT_TIME,
} as const satisfies User;
const ON_LUNAR = {
  status: 'paid',
  billing: 'monthly',
  stripeSubscriptionId: 'sub_1',
  accessUntil: atSeconds(FIRST_PERIOD_END),
} as const satisfies User;
const CANCELLING_LUNAR = { ...ON_LUNAR, status: 'pending_cancellation' } as const satisfies User;
const ENDED_LUNAR = { ...ON_LUNAR, status: 'free' } as const satisfies User;
const RENEWED_LUNAR = { ...ON_LUNAR, accessUntil: atSeconds(SECOND_PERIOD_END) } as const satisfies User;

function lunarSubscription(overrides: Partial<Parameters<typeof buildSubscription>[0]> = {}) {
  return buildSubscription({
    id: 'sub_1',
    uid: UID,
    status: 'active',
    periodEnd: FIRST_PERIOD_END,
    ...overrides,
  });
}

function assertPlans(
  write: ReturnType<typeof planStripeWebhookWrite>,
  expected: StripeWebhookUserWrite | null,
): void {
  assert.deepEqual(write, expected && { uid: UID, data: expected });
}

describe('planStripeWebhookWrite: one-time purchases', () => {
  function planPurchase(metadata: Stripe.Metadata, user: User | null, created = EVENT_SECONDS) {
    return planStripeWebhookWrite(buildCheckoutEvent({ uid: UID, metadata, created }), user);
  }
  const SIMULATION_ADDED = { purchasedSimulations: FieldValue.arrayUnion('simulation_test') };

  const cases: Array<{
    name: string;
    metadata: Stripe.Metadata;
    user: User | null;
    expected: StripeWebhookUserWrite | null;
  }> = [
    {
      name: 'gives Preadmitere until 2027-04-05 23:59:59 Bucharest time',
      metadata: { billing: 'preadmitere' },
      user: FREE,
      expected: ON_PREADMITERE,
    },
    {
      name: 'gives Admitere until 2027-07-31 23:59:59 Bucharest time',
      metadata: { billing: 'admitere' },
      user: FREE,
      expected: ON_ADMITERE,
    },
    {
      name: 'ignores a replayed plan purchase',
      metadata: { billing: 'preadmitere' },
      user: ON_PREADMITERE,
      expected: null,
    },
    {
      name: 'ignores a plan purchase replayed after its refund or expiry',
      metadata: { billing: 'preadmitere' },
      user: { ...ON_PREADMITERE, status: 'free' },
      expected: null,
    },
    { name: 'ignores an unknown plan', metadata: { billing: 'unknown' }, user: FREE, expected: null },
    {
      name: 'adds a simulation for an account without a document',
      metadata: { simulationId: 'simulation_test' },
      user: null,
      expected: SIMULATION_ADDED,
    },
    ...[FREE, { ...ON_PREADMITERE, purchasedSimulations: ['simulare_09_05'] }, CANCELLING_LUNAR].map(
      (user) => ({
        name: `adds a simulation and changes nothing else for a ${user.status} account`,
        metadata: { simulationId: 'simulation_test' },
        user,
        expected: SIMULATION_ADDED,
      }),
    ),
    {
      name: 'ignores a simulation the account already has',
      metadata: { simulationId: 'simulation_test' },
      user: { ...FREE, purchasedSimulations: ['simulation_test'] },
      expected: null,
    },
    {
      name: 'ignores an unknown simulation',
      metadata: { simulationId: 'simulare_inexistenta' },
      user: FREE,
      expected: null,
    },
  ];
  for (const { name, metadata, user, expected } of cases) {
    it(name, () => assertPlans(planPurchase(metadata, user), expected));
  }

  const LATER = EVENT_SECONDS + 500;
  it('does not replace a longer plan with a shorter one', () => {
    assertPlans(planPurchase({ billing: 'preadmitere' }, ON_ADMITERE, LATER), null);
  });
  it('replaces a shorter plan with a longer one', () => {
    assertPlans(planPurchase({ billing: 'admitere' }, ON_PREADMITERE, LATER), {
      ...ON_ADMITERE,
      paidAt: atSeconds(LATER),
    });
  });
  it('gives a new plan to an account whose longer plan was refunded', () => {
    assertPlans(planPurchase({ billing: 'preadmitere' }, { ...ON_ADMITERE, status: 'free' }), ON_PREADMITERE);
  });
});

describe('planStripeWebhookWrite: events that carry no purchase', () => {
  for (const metadata of [
    { billing: 'monthly' },
    { billing: 'preadmitere' },
    { simulationId: 'simulation_test' },
  ]) {
    const label = JSON.stringify(metadata);
    it(`ignores an unpaid Checkout Session for ${label}`, () => {
      const event = buildCheckoutEvent({ uid: UID, metadata, paymentStatus: 'unpaid' });
      assertPlans(planStripeWebhookWrite(event, FREE, lunarSubscription()), null);
    });
    it(`ignores a Checkout Session without an account for ${label}`, () => {
      for (const uid of [null, '']) {
        const event = buildCheckoutEvent({ uid, metadata });
        assertPlans(planStripeWebhookWrite(event, null, lunarSubscription()), null);
      }
    });
  }

  it('ignores an unknown event type', () => {
    assertPlans(planStripeWebhookWrite(buildUnknownEvent(), FREE), null);
  });
});

describe('planStripeWebhookWrite: subscription purchases', () => {
  function planSubscription(user: User, subscription: Stripe.Subscription) {
    const event = buildCheckoutEvent({
      uid: UID,
      metadata: { billing: 'monthly' },
      subscriptionId: subscription.id,
      created: EVENT_SECONDS,
    });
    return planStripeWebhookWrite(event, user, subscription);
  }

  for (const { name, user, subscription, expected } of [
    {
      name: 'gives Lunar until the end of the paid period',
      user: FREE,
      subscription: lunarSubscription(),
      expected: { ...ON_LUNAR, paidAt: EVENT_TIME },
    },
    {
      name: 'gives Lunar again under a new subscription',
      user: ENDED_LUNAR,
      subscription: lunarSubscription({ id: 'sub_2', periodEnd: SECOND_PERIOD_END }),
      expected: { ...RENEWED_LUNAR, stripeSubscriptionId: 'sub_2', paidAt: EVENT_TIME },
    },
    {
      name: 'keeps Pending cancellation when the purchase is replayed',
      user: CANCELLING_LUNAR,
      subscription: lunarSubscription({ cancelAt: FIRST_PERIOD_END }),
      expected: { ...CANCELLING_LUNAR, paidAt: EVENT_TIME },
    },
    {
      name: 'ignores a purchase replayed after the subscription ended',
      user: ENDED_LUNAR,
      subscription: lunarSubscription({ status: 'canceled' }),
      expected: null,
    },
    {
      name: 'does not shorten a longer plan',
      user: ON_ADMITERE,
      subscription: lunarSubscription(),
      expected: null,
    },
  ]) {
    it(name, () => assertPlans(planSubscription(user, subscription), expected));
  }

  it('fails on an active subscription without a billing period', () => {
    const subscription = lunarSubscription();
    subscription.items.data = [];
    assert.throws(() => planSubscription(FREE, subscription), /sub_1 has no billing period/);
  });
});

describe('planStripeWebhookWrite: subscription changes', () => {
  const UPDATED = 'customer.subscription.updated';
  const DELETED = 'customer.subscription.deleted';

  const cases: Array<{
    name: string;
    user: User | null;
    type?: typeof UPDATED | typeof DELETED;
    change: Parameters<typeof lunarSubscription>[0];
    expected: StripeWebhookUserWrite | null;
  }> = [
    {
      name: 'cancelling at the period end gives Pending cancellation until then',
      user: ON_LUNAR,
      change: { cancelAtPeriodEnd: true },
      expected: CANCELLING_LUNAR,
    },
    {
      name: 'cancelling at a date gives Pending cancellation until the period end',
      user: ON_LUNAR,
      change: { cancelAt: FIRST_PERIOD_END },
      expected: CANCELLING_LUNAR,
    },
    {
      name: 'a replayed cancellation plans the same document',
      user: CANCELLING_LUNAR,
      change: { cancelAtPeriodEnd: true },
      expected: CANCELLING_LUNAR,
    },
    { name: 'undoing a cancellation gives Paid', user: CANCELLING_LUNAR, change: {}, expected: ON_LUNAR },
    {
      name: 'a renewal moves the access end forward',
      user: ON_LUNAR,
      change: { periodEnd: SECOND_PERIOD_END },
      expected: RENEWED_LUNAR,
    },
    {
      name: 'a failed renewal that Stripe still retries keeps access',
      user: ON_LUNAR,
      change: { status: 'past_due' },
      expected: ON_LUNAR,
    },
    {
      name: 'a renewal that Stripe gave up on gives Free',
      user: ON_LUNAR,
      change: { status: 'unpaid' },
      expected: FREE,
    },
    {
      name: 'an update to canceled gives Free',
      user: ON_LUNAR,
      change: { status: 'canceled' },
      expected: FREE,
    },
    {
      name: 'the end of a cancelled subscription gives Free',
      user: CANCELLING_LUNAR,
      type: DELETED,
      change: { status: 'canceled' },
      expected: FREE,
    },
    {
      name: 'an incomplete subscription changes nothing',
      user: ON_LUNAR,
      change: { status: 'incomplete' },
      expected: null,
    },
    {
      name: 'an update from an earlier period changes nothing',
      user: RENEWED_LUNAR,
      change: { cancelAtPeriodEnd: true },
      expected: null,
    },
    {
      name: 'an update after the subscription ended changes nothing',
      user: ENDED_LUNAR,
      change: { cancelAtPeriodEnd: true },
      expected: null,
    },
    { name: 'an update before the purchase changes nothing', user: FREE, change: {}, expected: null },
    {
      name: 'the end of an older subscription changes nothing',
      user: { ...ON_LUNAR, stripeSubscriptionId: 'sub_2' },
      type: DELETED,
      change: { status: 'canceled' },
      expected: null,
    },
    {
      name: 'the end of a subscription replaced by a Fixed-term plan changes nothing',
      user: { ...ON_PREADMITERE, stripeSubscriptionId: 'sub_1' },
      type: DELETED,
      change: { status: 'canceled' },
      expected: null,
    },
    {
      name: 'a subscription without an account changes nothing',
      user: ON_LUNAR,
      change: { uid: null, cancelAtPeriodEnd: true },
      expected: null,
    },
  ];
  for (const { name, user, type = UPDATED, change, expected } of cases) {
    it(name, () => {
      assertPlans(
        planStripeWebhookWrite(buildSubscriptionEvent(type, lunarSubscription(change)), user),
        expected,
      );
    });
  }
});

describe('planStripeWebhookWrite: refunds', () => {
  const PREADMITERE: RefundedPurchase = { kind: 'fixed_term', uid: UID, billing: 'preadmitere' };
  const ADMITERE: RefundedPurchase = { kind: 'fixed_term', uid: UID, billing: 'admitere' };
  const LUNAR: RefundedPurchase = { kind: 'subscription', uid: UID, subscriptionId: 'sub_1' };
  const SIMULATION: RefundedPurchase = { kind: 'simulation', uid: UID, simulationId: 'simulation_test' };
  const WITH_SIMULATIONS = { purchasedSimulations: ['simulare_09_05', 'simulation_test'] };

  function planRefund(purchase: RefundedPurchase | null, user: User | null, refunded = true) {
    return planStripeWebhookWrite(buildRefundEvent({ refunded }), user, undefined, purchase);
  }

  const PLAN_REFUNDED = { status: 'free', refundedAt: EVENT_TIME };
  const SIMULATION_REFUNDED = {
    purchasedSimulations: FieldValue.arrayRemove('simulation_test'),
    refundedAt: EVENT_TIME,
  };
  for (const { name, purchase, user, expected } of [
    { name: 'Preadmitere', purchase: PREADMITERE, user: ON_PREADMITERE, expected: { data: PLAN_REFUNDED } },
    { name: 'Admitere', purchase: ADMITERE, user: ON_ADMITERE, expected: { data: PLAN_REFUNDED } },
    ...[ON_LUNAR, CANCELLING_LUNAR].map((user) => ({
      name: `Lunar on a ${user.status} account, cancelling the subscription`,
      purchase: LUNAR,
      user,
      expected: { data: PLAN_REFUNDED, cancelSubscriptionId: 'sub_1' },
    })),
    ...[FREE, ON_ADMITERE].map((user) => ({
      name: `only the simulation on a ${user.status} account`,
      purchase: SIMULATION,
      user: { ...user, ...WITH_SIMULATIONS },
      expected: { data: SIMULATION_REFUNDED },
    })),
  ]) {
    it(`a full refund takes back ${name}`, () => {
      assert.deepEqual(planRefund(purchase, user), { uid: UID, ...expected });
    });
    it(`a partial refund does not take back ${name}`, () => {
      assert.equal(planRefund(purchase, user, false), null);
    });
  }

  const outdatedRefunds: Array<{ name: string; purchase: RefundedPurchase | null; user: User | null }> = [
    { name: 'a replayed Fixed-term refund', purchase: ADMITERE, user: { ...ON_ADMITERE, status: 'free' } },
    { name: 'a replayed Lunar refund', purchase: LUNAR, user: ENDED_LUNAR },
    {
      name: 'a replayed simulation refund',
      purchase: SIMULATION,
      user: { ...FREE, purchasedSimulations: [] },
    },
    { name: 'another Fixed-term plan', purchase: PREADMITERE, user: ON_ADMITERE },
    { name: 'a Fixed-term plan replaced by Lunar', purchase: ADMITERE, user: ON_LUNAR },
    { name: 'an older subscription', purchase: LUNAR, user: { ...ON_LUNAR, stripeSubscriptionId: 'sub_2' } },
    {
      name: 'a subscription replaced by a Fixed-term plan',
      purchase: LUNAR,
      user: { ...ON_ADMITERE, stripeSubscriptionId: 'sub_1' },
    },
    {
      name: 'a simulation the account does not have',
      purchase: SIMULATION,
      user: { ...ON_ADMITERE, purchasedSimulations: ['simulare_09_05'] },
    },
    { name: 'an account without a document', purchase: ADMITERE, user: null },
    { name: 'an unknown purchase', purchase: null, user: ON_ADMITERE },
  ];
  for (const { name, purchase, user } of outdatedRefunds) {
    it(`a full refund of ${name} changes nothing`, () => {
      assert.equal(planRefund(purchase, user), null);
    });
  }
});
