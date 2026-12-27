import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type Stripe from 'stripe';

import { findRefundedPurchase, type RefundLookupStripeClient } from './stripe-refunds.js';

const UID = 'uid-1';
const REFUNDED = 'pi_refunded';
const OTHER_PAYMENT = 'pi_other';
const ADMITERE = { billing: 'admitere' };
const SIMULATION = { simulationId: 'simulation_test' };
const ADMITERE_PURCHASE = { kind: 'fixed_term', uid: UID, billing: 'admitere' };
const SIMULATION_PURCHASE = { kind: 'simulation', uid: UID, simulationId: 'simulation_test' };
const LUNAR_PURCHASE = { kind: 'subscription', uid: UID, subscriptionId: 'sub_1' };

interface FakePayment {
  id: string;
  metadata: Stripe.Metadata;
  uid?: string | null;
  charge?: { refunded: boolean } | null;
}

type FakeInvoice =
  | { deleted: true }
  | { parent: { subscription_details: { subscription: string; metadata: Stripe.Metadata } } };

const LUNAR_INVOICE: FakeInvoice = {
  parent: { subscription_details: { subscription: 'sub_1', metadata: { uid: UID } } },
};

function buildSession({
  id,
  metadata,
  uid = UID,
  charge = { refunded: true },
}: FakePayment): Stripe.Checkout.Session {
  return {
    client_reference_id: uid,
    payment_status: 'paid',
    metadata,
    payment_intent: { id, latest_charge: charge },
  } as unknown as Stripe.Checkout.Session;
}

function makeRefundLookup({
  payments = [],
  invoice,
  customerListError,
}: {
  payments?: FakePayment[];
  invoice?: FakeInvoice;
  customerListError?: Error;
}) {
  const sessionLists: Stripe.Checkout.SessionListParams[] = [];
  const stripe: RefundLookupStripeClient = {
    checkout: {
      sessions: {
        list: async (params) => {
          sessionLists.push(params);
          if (params.customer && customerListError) throw customerListError;
          const listed = params.customer
            ? payments
            : payments.filter(({ id }) => id === params.payment_intent);
          const sessions = listed.map(buildSession);
          if (params.expand?.includes('data.payment_intent.latest_charge')) return { data: sessions };
          return {
            data: sessions.map((session, index) => ({
              ...session,
              payment_intent: listed[index]?.id ?? null,
            })),
          };
        },
      },
    },
    invoicePayments: {
      list: async ({ payment, expand }) => {
        assert.deepEqual(payment, { type: 'payment_intent', payment_intent: REFUNDED });
        assert.deepEqual(expand, ['data.invoice']);
        return { data: invoice ? [{ invoice } as unknown as Stripe.InvoicePayment] : [] };
      },
    },
  };
  const findPurchase = ({
    paymentIntent = REFUNDED,
    customer = 'cus_1',
  }: { paymentIntent?: string | null; customer?: string | null } = {}) =>
    findRefundedPurchase(stripe, { payment_intent: paymentIntent, customer } as Stripe.Charge);
  return { findPurchase, sessionLists };
}

describe('findRefundedPurchase', () => {
  const cases: Array<{
    name: string;
    payments?: FakePayment[];
    invoice?: FakeInvoice;
    expected: object | null;
  }> = [
    {
      name: 'finds a Fixed-term plan by its Checkout Session',
      payments: [{ id: REFUNDED, metadata: ADMITERE }],
      expected: ADMITERE_PURCHASE,
    },
    {
      name: 'finds a simulation by its Checkout Session',
      payments: [{ id: REFUNDED, metadata: SIMULATION }],
      expected: SIMULATION_PURCHASE,
    },
    {
      name: 'finds a Lunar renewal, which has no Checkout Session, by its invoice',
      invoice: LUNAR_INVOICE,
      expected: LUNAR_PURCHASE,
    },
    {
      name: 'finds a first Lunar payment by its invoice, not by its Checkout Session',
      payments: [{ id: REFUNDED, metadata: { billing: 'monthly' } }],
      invoice: LUNAR_INVOICE,
      expected: LUNAR_PURCHASE,
    },
    {
      name: 'finds nothing while another payment for the same simulation is kept',
      payments: [
        { id: REFUNDED, metadata: SIMULATION },
        { id: OTHER_PAYMENT, metadata: SIMULATION, charge: { refunded: false } },
      ],
      expected: null,
    },
    {
      name: 'finds nothing while another payment for the same Fixed-term plan is kept',
      payments: [
        { id: REFUNDED, metadata: ADMITERE },
        { id: OTHER_PAYMENT, metadata: ADMITERE, charge: { refunded: false } },
      ],
      expected: null,
    },
    {
      name: 'finds the purchase when its duplicate was refunded too',
      payments: [
        { id: REFUNDED, metadata: ADMITERE },
        { id: OTHER_PAYMENT, metadata: ADMITERE },
      ],
      expected: ADMITERE_PURCHASE,
    },
    {
      name: 'finds the purchase when the kept payment is for something else',
      payments: [
        { id: REFUNDED, metadata: SIMULATION },
        { id: OTHER_PAYMENT, metadata: ADMITERE, charge: { refunded: false } },
      ],
      expected: SIMULATION_PURCHASE,
    },
    {
      name: 'finds the purchase when its duplicate has no charge',
      payments: [
        { id: REFUNDED, metadata: SIMULATION },
        { id: OTHER_PAYMENT, metadata: SIMULATION, charge: null },
      ],
      expected: SIMULATION_PURCHASE,
    },
    {
      name: 'finds nothing for a Checkout Session without an account',
      payments: [{ id: REFUNDED, metadata: ADMITERE, uid: null }],
      expected: null,
    },
    {
      name: 'finds nothing for an unknown product',
      payments: [{ id: REFUNDED, metadata: { billing: 'unknown' } }],
      expected: null,
    },
    { name: 'finds nothing for a deleted invoice', invoice: { deleted: true }, expected: null },
  ];
  for (const { name, expected, ...stripeState } of cases) {
    it(name, async () => {
      assert.deepEqual(await makeRefundLookup(stripeState).findPurchase(), expected);
    });
  }

  it('finds nothing for a charge without a payment', async () => {
    const { findPurchase, sessionLists } = makeRefundLookup({});
    assert.equal(await findPurchase({ paymentIntent: null }), null);
    assert.deepEqual(sessionLists, []);
  });

  it('finds the purchase of a charge without a Customer from its own Checkout Session', async () => {
    const { findPurchase, sessionLists } = makeRefundLookup({
      payments: [{ id: REFUNDED, metadata: ADMITERE }],
    });
    assert.deepEqual(await findPurchase({ customer: null }), ADMITERE_PURCHASE);
    assert.deepEqual(sessionLists, [{ payment_intent: REFUNDED, limit: 1 }]);
  });

  it("looks for other payments among the Customer's 100 latest completed Checkout Sessions", async () => {
    const { findPurchase, sessionLists } = makeRefundLookup({
      payments: [{ id: REFUNDED, metadata: ADMITERE }],
    });
    await findPurchase();
    assert.deepEqual(sessionLists[1], {
      customer: 'cus_1',
      status: 'complete',
      limit: 100,
      expand: ['data.payment_intent.latest_charge'],
    });
  });

  it('finds the purchase of a Customer deleted in Stripe', async () => {
    const { findPurchase } = makeRefundLookup({
      payments: [{ id: REFUNDED, metadata: ADMITERE }],
      customerListError: Object.assign(new Error('No such customer'), { code: 'resource_missing' }),
    });
    assert.deepEqual(await findPurchase(), ADMITERE_PURCHASE);
  });

  it('passes on any other Stripe failure', async () => {
    const { findPurchase } = makeRefundLookup({
      payments: [{ id: REFUNDED, metadata: ADMITERE }],
      customerListError: new Error('Stripe is unavailable'),
    });
    await assert.rejects(findPurchase(), /Stripe is unavailable/);
  });
});
