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
  return charge != null && typeof charge !== 'string' && !charge.refunded;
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

function isDeletedCustomer(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'resource_missing';
}

async function listCustomerSessions(
  stripe: RefundLookupStripeClient,
  customer: string,
): Promise<Stripe.Checkout.Session[]> {
  try {
    const { data } = await stripe.checkout.sessions.list({
      customer,
      status: 'complete',
      limit: 100,
      expand: ['data.payment_intent.latest_charge'],
    });
    return data;
  } catch (error) {
    if (isDeletedCustomer(error)) return [];
    throw error;
  }
}

export async function findRefundedPurchase(
  stripe: RefundLookupStripeClient,
  charge: Stripe.Charge,
): Promise<RefundedPurchase | null> {
  const paymentIntentId = stripeId(charge.payment_intent);
  if (!paymentIntentId) return null;

  const { data } = await stripe.checkout.sessions.list({ payment_intent: paymentIntentId, limit: 1 });
  const purchase = data[0] ? oneTimePurchase(data[0]) : null;
  if (!purchase) return findSubscriptionPurchase(stripe, paymentIntentId);

  const customer = stripeId(charge.customer);
  if (!customer) return purchase;

  const customerSessions = await listCustomerSessions(stripe, customer);
  const isStillPaidFor = customerSessions.some(
    (session) =>
      stripeId(session.payment_intent) !== paymentIntentId &&
      isPaidAndKept(session) &&
      isSamePurchase(purchase, oneTimePurchase(session)),
  );
  return isStillPaidFor ? null : purchase;
}
