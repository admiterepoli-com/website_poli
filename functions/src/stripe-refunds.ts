import type Stripe from 'stripe';

import type { SimulationId } from '../../shared/checkout.js';
import type { FixedTermBillingId } from '../../shared/firestore.js';
import { isFixedTermBilling } from './fixed-term-plans.js';
import { isSimulationId } from './paid-simulations.js';

export type RefundedPurchase =
  | { kind: 'fixed_term'; uid: string; billing: FixedTermBillingId }
  | { kind: 'subscription'; uid: string; subscriptionId: string }
  | { kind: 'simulation'; uid: string; simulationId: SimulationId };

type OneTimePurchase = Exclude<RefundedPurchase, { kind: 'subscription' }>;

export interface RefundLookupStripeClient {
  checkout: {
    sessions: {
      list(params: Stripe.Checkout.SessionListParams): Promise<{ data: Stripe.Checkout.Session[] }>;
    };
  };
  invoicePayments: {
    list(params: Stripe.InvoicePaymentListParams): Promise<{ data: Stripe.InvoicePayment[] }>;
  };
}

function stripeId(reference: string | { id: string } | null | undefined): string | null {
  return (typeof reference === 'string' ? reference : reference?.id) ?? null;
}

function oneTimePurchase(session: Stripe.Checkout.Session): OneTimePurchase | null {
  const uid = session.client_reference_id;
  if (!uid) return null;
  const simulationId = session.metadata?.['simulationId'];
  if (isSimulationId(simulationId)) return { kind: 'simulation', uid, simulationId };
  const billing = session.metadata?.['billing'];
  return isFixedTermBilling(billing) ? { kind: 'fixed_term', uid, billing } : null;
}

function isSamePurchase(a: OneTimePurchase, b: OneTimePurchase | null): boolean {
  if (a.uid !== b?.uid) return false;
  return a.kind === 'simulation'
    ? b.kind === 'simulation' && a.simulationId === b.simulationId
    : b.kind === 'fixed_term' && a.billing === b.billing;
}

function isPaidAndKept(session: Stripe.Checkout.Session): boolean {
  const paymentIntent = session.payment_intent;
  if (session.payment_status !== 'paid' || !paymentIntent || typeof paymentIntent === 'string') return false;
  const charge = paymentIntent.latest_charge;
  return charge !== null && typeof charge !== 'string' && !charge.refunded;
}

async function findSubscriptionPurchase(
  stripe: RefundLookupStripeClient,
  paymentIntentId: string,
): Promise<RefundedPurchase | null> {
  const { data } = await stripe.invoicePayments.list({
    payment: { type: 'payment_intent', payment_intent: paymentIntentId },
    expand: ['data.invoice'],
    limit: 1,
  });
  const invoice = data[0]?.invoice;
  if (!invoice || typeof invoice === 'string' || invoice.deleted) return null;
  const details = invoice.parent?.subscription_details;
  const uid = details?.metadata?.['uid'];
  const subscriptionId = stripeId(details?.subscription);
  return uid && subscriptionId ? { kind: 'subscription', uid, subscriptionId } : null;
}

/** Returns `null` when another payment that was not refunded still covers the same purchase. */
export async function findRefundedPurchase(
  stripe: RefundLookupStripeClient,
  charge: Stripe.Charge,
): Promise<RefundedPurchase | null> {
  const paymentIntentId = stripeId(charge.payment_intent);
  const customer = stripeId(charge.customer);
  if (!paymentIntentId || !customer) return null;

  const { data: sessions } = await stripe.checkout.sessions.list({
    customer,
    status: 'complete',
    limit: 100,
    expand: ['data.payment_intent.latest_charge'],
  });
  const refundedSession = sessions.find((session) => stripeId(session.payment_intent) === paymentIntentId);
  if (!refundedSession) return findSubscriptionPurchase(stripe, paymentIntentId);

  const purchase = oneTimePurchase(refundedSession);
  if (!purchase) return null;
  const isStillPaidFor = sessions.some(
    (session) =>
      session !== refundedSession &&
      isPaidAndKept(session) &&
      isSamePurchase(purchase, oneTimePurchase(session)),
  );
  return isStillPaidFor ? null : purchase;
}
