import { defineBoolean } from 'firebase-functions/params';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import type Stripe from 'stripe';

import type { CheckoutSessionResult, SimulationId, StudentPlusLookupKeys } from '../../shared/checkout.js';
import type { BillingId, UserDoc } from '../../shared/firestore.js';
import { benchMetadata, ownBenchId } from './bench.js';
import { siteFirestore } from './firebase.js';
import { isSimulationId, PAID_SIMULATIONS } from './paid-simulations.js';
import { siteOrigin } from './site.js';
import { stripeClient, stripeSecretKey } from './stripe.js';

const allowTestSimulation = defineBoolean('ALLOW_TEST_SIMULATION', { default: false });

const LOOKUP_KEYS = {
  monthly: 'student_plus_monthly',
  preadmitere: 'student_plus_preadmitere',
  admitere: 'student_plus_admitere',
} as const satisfies StudentPlusLookupKeys;

export interface CheckoutCallableRequest {
  auth?:
    | {
        uid: string;
        token?: { email?: string | undefined };
      }
    | undefined;
  data: unknown;
}

export interface CheckoutUserDocRef {
  get(): Promise<{ exists: boolean; data(): UserDoc | undefined }>;
  set(data: Partial<UserDoc>, options: { merge: true }): Promise<unknown>;
}

export interface CheckoutFirestore {
  collection(path: 'users'): {
    doc(uid: string): CheckoutUserDocRef;
  };
}

export interface CheckoutStripeClient {
  customers: {
    create(params: Stripe.CustomerCreateParams, options?: Stripe.RequestOptions): Promise<{ id: string }>;
  };
  prices: {
    list(params: Stripe.PriceListParams): Promise<{ data: readonly { id: string }[] }>;
  };
  checkout: {
    sessions: {
      create(params: Stripe.Checkout.SessionCreateParams): Promise<{ url: string | null }>;
    };
  };
}

export interface CheckoutDeps {
  db: CheckoutFirestore;
  stripe: CheckoutStripeClient;
  siteOrigin: string;
  allowTestSimulation?: boolean;
  benchId?: string | undefined;
}

type CheckoutOrder = { cancelPath: string } & ({ billing: BillingId } | { simulationId: SimulationId });

type CheckoutItem = { lookupKey: string; successPath: string } & Pick<
  Stripe.Checkout.SessionCreateParams,
  'mode' | 'subscription_data' | 'metadata'
>;

function isBillingId(value: unknown): value is BillingId {
  return typeof value === 'string' && Object.hasOwn(LOOKUP_KEYS, value);
}

function readOrder(data: unknown): CheckoutOrder {
  const input: { billing?: unknown; simulationId?: unknown; cancelPath?: unknown } =
    typeof data === 'object' && data !== null ? data : {};
  const { billing, simulationId } = input;
  const cancelPath = typeof input.cancelPath === 'string' ? input.cancelPath : '/';
  if (simulationId !== undefined) {
    if (!isSimulationId(simulationId)) throw new HttpsError('invalid-argument', 'Unknown simulation.');
    return { simulationId, cancelPath };
  }
  if (!isBillingId(billing)) {
    throw new HttpsError('invalid-argument', 'Expected a billing option.');
  }
  return { billing, cancelPath };
}

function planItem(billing: BillingId, uid: string, user: UserDoc | undefined): CheckoutItem {
  if (user?.status === 'paid' || user?.status === 'pending_cancellation') {
    throw new HttpsError('failed-precondition', 'This account already has Student Plus.');
  }
  return {
    ...(billing === 'monthly'
      ? { mode: 'subscription', subscription_data: { metadata: { uid } } }
      : { mode: 'payment' }),
    lookupKey: LOOKUP_KEYS[billing],
    metadata: { billing },
    successPath: '/profil?checkout=success',
  };
}

function simulationItem(
  simulationId: SimulationId,
  user: UserDoc | undefined,
  isTestSimulationAllowed: boolean,
): CheckoutItem {
  const { price, lookupKey, path } = PAID_SIMULATIONS[simulationId];
  if (price === null || (simulationId === 'simulation_test' && !isTestSimulationAllowed)) {
    throw new HttpsError('invalid-argument', 'This simulation is not sold separately.');
  }
  if (user?.purchasedSimulations?.includes(simulationId)) {
    throw new HttpsError('failed-precondition', 'This account already has this simulation.');
  }
  return {
    mode: 'payment',
    lookupKey,
    metadata: { simulationId },
    successPath: `${path}?checkout=success`,
  };
}

function withBenchId(item: CheckoutItem, benchId: string | undefined): CheckoutItem {
  const bench = benchMetadata(benchId);
  return {
    ...item,
    metadata: { ...item.metadata, ...bench },
    ...(item.subscription_data && {
      subscription_data: {
        ...item.subscription_data,
        metadata: { ...item.subscription_data.metadata, ...bench },
      },
    }),
  };
}

function urlOnSite(path: string, origin: string): string {
  const home = `${origin}/`;
  if (!URL.canParse(path, home)) return home;
  const url = new URL(path, home);
  return url.origin === new URL(home).origin ? url.href : home;
}

function withdrawalWaiver(origin: string): string {
  return `Sunt de acord cu [Termenii și condițiile](${origin}/termeni-si-conditii) și cu începerea imediată a accesului. Înțeleg că astfel îmi pierd dreptul de retragere de 14 zile.`;
}

async function findPriceId(stripe: CheckoutStripeClient, lookupKey: string): Promise<string> {
  const { data } = await stripe.prices.list({ lookup_keys: [lookupKey], active: true, limit: 1 });
  const price = data[0];
  if (!price) {
    console.error(`[Checkout] No active Stripe price has the lookup key ${lookupKey}; run stripe:setup`);
    throw new HttpsError('internal', 'The price is not available.');
  }
  return price.id;
}

async function createCustomer(
  stripe: CheckoutStripeClient,
  uid: string,
  email: string | null | undefined,
): Promise<string> {
  const customer = await stripe.customers.create(
    { ...(email && { email }), metadata: { uid } },
    { idempotencyKey: `customer-${uid}` },
  );
  return customer.id;
}

export async function handleCreateCheckoutSession(
  request: CheckoutCallableRequest,
  { db, stripe, siteOrigin, allowTestSimulation = false, benchId }: CheckoutDeps,
): Promise<CheckoutSessionResult> {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in to buy.');
  const { uid, token } = request.auth;
  const order = readOrder(request.data);

  const userRef = db.collection('users').doc(uid);
  const user = (await userRef.get()).data();
  const item =
    'simulationId' in order
      ? simulationItem(order.simulationId, user, allowTestSimulation)
      : planItem(order.billing, uid, user);
  const { lookupKey, successPath, ...sessionParams } = withBenchId(item, benchId);

  const price = await findPriceId(stripe, lookupKey);

  let customer = user?.stripeCustomerId;
  if (!customer) {
    customer = await createCustomer(stripe, uid, token?.email ?? user?.email);
    await userRef.set({ stripeCustomerId: customer }, { merge: true });
  }

  const session = await stripe.checkout.sessions.create({
    ...sessionParams,
    locale: 'ro',
    customer,
    client_reference_id: uid,
    line_items: [{ price, quantity: 1 }],
    consent_collection: { terms_of_service: 'required' },
    custom_text: { terms_of_service_acceptance: { message: withdrawalWaiver(siteOrigin) } },
    success_url: `${siteOrigin}${successPath}`,
    cancel_url: urlOnSite(order.cancelPath, siteOrigin),
  });
  if (!session.url) throw new HttpsError('internal', 'Stripe returned no Checkout URL.');
  return { url: session.url };
}

export const createCheckoutSession = onCall({ secrets: [stripeSecretKey] }, (request) =>
  handleCreateCheckoutSession(request, {
    db: siteFirestore(),
    stripe: stripeClient(),
    siteOrigin: siteOrigin.value(),
    allowTestSimulation: allowTestSimulation.value(),
    benchId: ownBenchId(),
  }),
);
