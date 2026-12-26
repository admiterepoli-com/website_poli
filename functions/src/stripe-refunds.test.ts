import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type Stripe from 'stripe';

import { findRefundedPurchase, type RefundLookupStripeClient } from './stripe-refunds.js';

interface FakeSessionSpec {
  id: string;
  customer: string;
  clientReferenceId: string | null;
  paymentIntentId: string;
  mode?: Stripe.Checkout.Session.Mode;
  paymentStatus?: Stripe.Checkout.Session.PaymentStatus;
  chargeRefunded?: boolean;
  omitLatestCharge?: boolean;
  metadata?: Record<string, string>;
}

interface FakeInvoicePaymentSpec {
  paymentIntentId: string;
  invoice:
    | { deleted: true }
    | {
        deleted?: false;
        subscriptionId?: string | null;
        uid?: string | null;
      };
}

function makeCharge(overrides: {
  id?: string;
  paymentIntent?: string | { id: string } | null;
  customer?: string | { id: string } | null;
}): Stripe.Charge {
  return {
    id: overrides.id ?? 'ch_test_1',
    object: 'charge',
    payment_intent: overrides.paymentIntent === undefined ? 'pi_test_1' : overrides.paymentIntent,
    customer: overrides.customer === undefined ? 'cus_test_1' : overrides.customer,
  } as unknown as Stripe.Charge;
}

function toStripeSession(spec: FakeSessionSpec): Stripe.Checkout.Session {
  const mode = spec.mode ?? 'payment';
  return {
    id: spec.id,
    object: 'checkout.session',
    mode,
    status: 'complete',
    customer: spec.customer,
    client_reference_id: spec.clientReferenceId,
    payment_status: spec.paymentStatus ?? 'paid',
    metadata: spec.metadata ?? {},
    payment_intent:
      mode === 'subscription'
        ? null
        : {
            id: spec.paymentIntentId,
            object: 'payment_intent',
            latest_charge: spec.omitLatestCharge
              ? undefined
              : {
                  id: `ch_${spec.paymentIntentId}`,
                  object: 'charge',
                  refunded: spec.chargeRefunded ?? false,
                },
          },
  } as unknown as Stripe.Checkout.Session;
}

function toStripeInvoicePayment(spec: FakeInvoicePaymentSpec): Stripe.InvoicePayment {
  const invoice = spec.invoice.deleted
    ? { id: 'in_deleted', object: 'invoice', deleted: true }
    : {
        id: 'in_test_1',
        object: 'invoice',
        parent: {
          subscription_details: {
            subscription: spec.invoice.subscriptionId ?? null,
            metadata: spec.invoice.uid ? { uid: spec.invoice.uid } : {},
          },
        },
      };
  return {
    id: `inpay_${spec.paymentIntentId}`,
    object: 'invoice_payment',
    invoice,
  } as unknown as Stripe.InvoicePayment;
}

function makeFakeStripe(options: {
  sessions?: FakeSessionSpec[];
  invoicePayments?: FakeInvoicePaymentSpec[];
  deletedCustomers?: string[];
  customerListError?: Error;
}): {
  stripe: RefundLookupStripeClient;
  sessionListCalls: Stripe.Checkout.SessionListParams[];
  invoicePaymentListCalls: Stripe.InvoicePaymentListParams[];
} {
  const sessions = options.sessions ?? [];
  const invoicePayments = options.invoicePayments ?? [];
  const deletedCustomers = new Set(options.deletedCustomers ?? []);
  const sessionListCalls: Stripe.Checkout.SessionListParams[] = [];
  const invoicePaymentListCalls: Stripe.InvoicePaymentListParams[] = [];

  const stripe: RefundLookupStripeClient = {
    checkout: {
      sessions: {
        list: async (params) => {
          sessionListCalls.push(params);
          if (params.customer && options.customerListError) {
            throw options.customerListError;
          }
          if (params.customer && deletedCustomers.has(params.customer)) {
            const err = new Error(`No such customer: '${params.customer}'`) as Error & {
              code?: string;
              statusCode?: number;
            };
            err.code = 'resource_missing';
            err.statusCode = 400;
            throw err;
          }
          const filtered = sessions.filter((session) => {
            if (params.payment_intent && session.paymentIntentId !== params.payment_intent) return false;
            if (params.customer && session.customer !== params.customer) return false;
            return true;
          });
          return { data: filtered.map(toStripeSession) };
        },
      },
    },
    invoicePayments: {
      list: async (params) => {
        invoicePaymentListCalls.push(params);
        const pi = params.payment?.payment_intent;
        const filtered = invoicePayments.filter((entry) => !pi || entry.paymentIntentId === pi);
        return { data: filtered.map(toStripeInvoicePayment) };
      },
    },
  };

  return { stripe, sessionListCalls, invoicePaymentListCalls };
}

describe('findRefundedPurchase', () => {
  it('resolves a Fixed-term plan purchase from its Checkout Session', async () => {
    const { stripe } = makeFakeStripe({
      sessions: [
        {
          id: 'cs_adm_1',
          customer: 'cus_1',
          clientReferenceId: 'uid-adm',
          paymentIntentId: 'pi_adm_1',
          chargeRefunded: true,
          metadata: { billing: 'admitere' },
        },
      ],
    });

    const result = await findRefundedPurchase(
      stripe,
      makeCharge({ paymentIntent: 'pi_adm_1', customer: 'cus_1' }),
    );
    assert.deepEqual(result, { kind: 'fixed_term', uid: 'uid-adm', billing: 'admitere' });
  });

  it('resolves a Simulation purchase from its Checkout Session', async () => {
    const { stripe } = makeFakeStripe({
      sessions: [
        {
          id: 'cs_sim_1',
          customer: 'cus_1',
          clientReferenceId: 'uid-sim',
          paymentIntentId: 'pi_sim_1',
          chargeRefunded: true,
          metadata: { simulationId: 'simulation_test' },
        },
      ],
    });

    const result = await findRefundedPurchase(
      stripe,
      makeCharge({ paymentIntent: 'pi_sim_1', customer: 'cus_1' }),
    );
    assert.deepEqual(result, { kind: 'simulation', uid: 'uid-sim', simulationId: 'simulation_test' });
  });

  it('resolves a Lunar subscription payment through invoicePayments when no one-time session matches', async () => {
    const { stripe } = makeFakeStripe({
      invoicePayments: [
        {
          paymentIntentId: 'pi_sub_1',
          invoice: { subscriptionId: 'sub_lunar_1', uid: 'uid-sub' },
        },
      ],
    });

    const result = await findRefundedPurchase(
      stripe,
      makeCharge({ paymentIntent: 'pi_sub_1', customer: 'cus_1' }),
    );
    assert.deepEqual(result, { kind: 'subscription', uid: 'uid-sub', subscriptionId: 'sub_lunar_1' });
  });

  it('returns null when another unrefunded payment still covers the same one-time purchase', async () => {
    const { stripe } = makeFakeStripe({
      sessions: [
        {
          id: 'cs_sim_refunded',
          customer: 'cus_1',
          clientReferenceId: 'uid-dup',
          paymentIntentId: 'pi_sim_1',
          chargeRefunded: true,
          metadata: { simulationId: 'simulation_test' },
        },
        {
          id: 'cs_sim_kept',
          customer: 'cus_1',
          clientReferenceId: 'uid-dup',
          paymentIntentId: 'pi_sim_2',
          chargeRefunded: false,
          metadata: { simulationId: 'simulation_test' },
        },
      ],
    });

    const result = await findRefundedPurchase(
      stripe,
      makeCharge({ paymentIntent: 'pi_sim_1', customer: 'cus_1' }),
    );
    assert.equal(result, null);
  });

  it('returns the purchase when a duplicate session for the same purchase was also refunded', async () => {
    const { stripe } = makeFakeStripe({
      sessions: [
        {
          id: 'cs_adm_1',
          customer: 'cus_1',
          clientReferenceId: 'uid-dup',
          paymentIntentId: 'pi_adm_1',
          chargeRefunded: true,
          metadata: { billing: 'admitere' },
        },
        {
          id: 'cs_adm_2',
          customer: 'cus_1',
          clientReferenceId: 'uid-dup',
          paymentIntentId: 'pi_adm_2',
          chargeRefunded: true,
          metadata: { billing: 'admitere' },
        },
      ],
    });

    const result = await findRefundedPurchase(
      stripe,
      makeCharge({ paymentIntent: 'pi_adm_2', customer: 'cus_1' }),
    );
    assert.deepEqual(result, { kind: 'fixed_term', uid: 'uid-dup', billing: 'admitere' });
  });

  it('does not treat an unrefunded payment for a different purchase as covering the refunded one', async () => {
    const { stripe } = makeFakeStripe({
      sessions: [
        {
          id: 'cs_sim_1',
          customer: 'cus_1',
          clientReferenceId: 'uid-diff',
          paymentIntentId: 'pi_sim_1',
          chargeRefunded: true,
          metadata: { simulationId: 'simulation_test' },
        },
        {
          id: 'cs_adm_1',
          customer: 'cus_1',
          clientReferenceId: 'uid-diff',
          paymentIntentId: 'pi_adm_1',
          chargeRefunded: false,
          metadata: { billing: 'admitere' },
        },
      ],
    });

    const result = await findRefundedPurchase(
      stripe,
      makeCharge({ paymentIntent: 'pi_sim_1', customer: 'cus_1' }),
    );
    assert.deepEqual(result, { kind: 'simulation', uid: 'uid-diff', simulationId: 'simulation_test' });
  });

  it('returns null when payment_intent is missing, metadata is unknown, or the invoice is deleted', async () => {
    const { stripe } = makeFakeStripe({
      sessions: [
        {
          id: 'cs_no_uid',
          customer: 'cus_1',
          clientReferenceId: null,
          paymentIntentId: 'pi_no_uid',
          chargeRefunded: true,
          metadata: { billing: 'admitere' },
        },
        {
          id: 'cs_unknown',
          customer: 'cus_1',
          clientReferenceId: 'uid-1',
          paymentIntentId: 'pi_unknown',
          chargeRefunded: true,
          metadata: { billing: 'monthly' },
        },
      ],
      invoicePayments: [{ paymentIntentId: 'pi_deleted_inv', invoice: { deleted: true } }],
    });

    assert.equal(await findRefundedPurchase(stripe, makeCharge({ paymentIntent: null })), null);
    assert.equal(
      await findRefundedPurchase(stripe, makeCharge({ paymentIntent: 'pi_no_uid', customer: 'cus_1' })),
      null,
    );
    assert.equal(
      await findRefundedPurchase(stripe, makeCharge({ paymentIntent: 'pi_unknown', customer: 'cus_1' })),
      null,
    );
    assert.equal(
      await findRefundedPurchase(stripe, makeCharge({ paymentIntent: 'pi_deleted_inv', customer: 'cus_1' })),
      null,
    );
  });

  it('still resolves a Lunar subscription refund when the Stripe customer was deleted', async () => {
    const { stripe } = makeFakeStripe({
      deletedCustomers: ['cus_deleted'],
      invoicePayments: [
        {
          paymentIntentId: 'pi_sub_del',
          invoice: { subscriptionId: 'sub_del_1', uid: 'uid-del-sub' },
        },
      ],
    });

    const result = await findRefundedPurchase(
      stripe,
      makeCharge({ paymentIntent: 'pi_sub_del', customer: 'cus_deleted' }),
    );
    assert.deepEqual(result, { kind: 'subscription', uid: 'uid-del-sub', subscriptionId: 'sub_del_1' });
  });

  it('still resolves a one-time purchase refund when the Stripe customer was deleted', async () => {
    const { stripe } = makeFakeStripe({
      deletedCustomers: ['cus_deleted'],
      sessions: [
        {
          id: 'cs_adm_del',
          customer: 'cus_deleted',
          clientReferenceId: 'uid-del-adm',
          paymentIntentId: 'pi_adm_del',
          chargeRefunded: true,
          metadata: { billing: 'admitere' },
        },
      ],
    });

    const result = await findRefundedPurchase(
      stripe,
      makeCharge({ paymentIntent: 'pi_adm_del', customer: 'cus_deleted' }),
    );
    assert.deepEqual(result, { kind: 'fixed_term', uid: 'uid-del-adm', billing: 'admitere' });
  });

  it('falls back to invoicePayments for a first Lunar payment that has a Checkout Session', async () => {
    const { stripe, sessionListCalls, invoicePaymentListCalls } = makeFakeStripe({
      sessions: [
        {
          id: 'cs_sub_first',
          customer: 'cus_lunar',
          clientReferenceId: 'uid-lunar-first',
          paymentIntentId: 'pi_lunar_first',
          mode: 'subscription',
          metadata: { billing: 'monthly' },
        },
      ],
      invoicePayments: [
        {
          paymentIntentId: 'pi_lunar_first',
          invoice: { subscriptionId: 'sub_lunar_first', uid: 'uid-lunar-first' },
        },
      ],
    });

    const result = await findRefundedPurchase(
      stripe,
      makeCharge({ paymentIntent: 'pi_lunar_first', customer: 'cus_lunar' }),
    );
    assert.deepEqual(result, {
      kind: 'subscription',
      uid: 'uid-lunar-first',
      subscriptionId: 'sub_lunar_first',
    });
    assert.equal(sessionListCalls.length, 1);
    assert.deepEqual(sessionListCalls[0], { payment_intent: 'pi_lunar_first', limit: 1 });
    assert.equal(invoicePaymentListCalls.length, 1);
  });

  it('resolves a one-time purchase without listing customer sessions when charge.customer is null', async () => {
    const { stripe, sessionListCalls } = makeFakeStripe({
      sessions: [
        {
          id: 'cs_no_cus',
          customer: 'cus_1',
          clientReferenceId: 'uid-no-cus',
          paymentIntentId: 'pi_no_cus',
          chargeRefunded: true,
          metadata: { billing: 'preadmitere' },
        },
      ],
    });

    const result = await findRefundedPurchase(
      stripe,
      makeCharge({ paymentIntent: 'pi_no_cus', customer: null }),
    );
    assert.deepEqual(result, { kind: 'fixed_term', uid: 'uid-no-cus', billing: 'preadmitere' });
    assert.equal(sessionListCalls.length, 1);
  });

  it('rethrows non-resource_missing errors when listing customer sessions', async () => {
    const { stripe } = makeFakeStripe({
      sessions: [
        {
          id: 'cs_transient',
          customer: 'cus_1',
          clientReferenceId: 'uid-transient',
          paymentIntentId: 'pi_transient',
          chargeRefunded: true,
          metadata: { billing: 'admitere' },
        },
      ],
      customerListError: new Error('Stripe API temporarily unavailable'),
    });

    await assert.rejects(
      () => findRefundedPurchase(stripe, makeCharge({ paymentIntent: 'pi_transient', customer: 'cus_1' })),
      /Stripe API temporarily unavailable/,
    );
  });

  it('ignores a sibling session whose expanded payment_intent has no latest_charge', async () => {
    const { stripe } = makeFakeStripe({
      sessions: [
        {
          id: 'cs_sim_refunded',
          customer: 'cus_1',
          clientReferenceId: 'uid-undef-charge',
          paymentIntentId: 'pi_sim_1',
          chargeRefunded: true,
          metadata: { simulationId: 'simulation_test' },
        },
        {
          id: 'cs_sim_missing_charge',
          customer: 'cus_1',
          clientReferenceId: 'uid-undef-charge',
          paymentIntentId: 'pi_sim_2',
          omitLatestCharge: true,
          metadata: { simulationId: 'simulation_test' },
        },
      ],
    });

    const result = await findRefundedPurchase(
      stripe,
      makeCharge({ paymentIntent: 'pi_sim_1', customer: 'cus_1' }),
    );
    assert.deepEqual(result, {
      kind: 'simulation',
      uid: 'uid-undef-charge',
      simulationId: 'simulation_test',
    });
  });
});
