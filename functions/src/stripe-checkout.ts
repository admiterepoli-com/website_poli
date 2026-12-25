import { HttpsError, onCall } from 'firebase-functions/v2/https';
import type Stripe from 'stripe';

import type { CheckoutSessionResult, StudentPlusLookupKeys } from '../../shared/checkout.js';
import type { BillingId, UserDoc } from '../../shared/firestore.js';
import { siteFirestore } from './firebase.js';
import { siteOrigin } from './site.js';
import { stripeClient, stripeSecretKey } from './stripe.js';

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
}

interface CheckoutOrder {
  billing: BillingId;
  cancelPath: string;
}

function isBillingId(value: unknown): value is BillingId {
  return typeof value === 'string' && Object.hasOwn(LOOKUP_KEYS, value);
}

function readOrder(data: unknown): CheckoutOrder {
  const input: { billing?: unknown; simulationId?: unknown; cancelPath?: unknown } =
    typeof data === 'object' && data !== null ? data : {};
  const { billing, simulationId, cancelPath } = input;
  if (typeof simulationId === 'string') {
    throw new HttpsError('unimplemented', 'This purchase is not sold through Stripe yet.');
  }
  if (!isBillingId(billing)) {
    throw new HttpsError('invalid-argument', 'Expected a billing option.');
  }
  return { billing, cancelPath: typeof cancelPath === 'string' ? cancelPath : '/' };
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
  { db, stripe, siteOrigin }: CheckoutDeps,
): Promise<CheckoutSessionResult> {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in to buy.');
  const { uid, token } = request.auth;
  const { billing, cancelPath } = readOrder(request.data);

  const userRef = db.collection('users').doc(uid);
  const user = (await userRef.get()).data();
  if (user?.status === 'paid' || user?.status === 'pending_cancellation') {
    throw new HttpsError('failed-precondition', 'This account already has Student Plus.');
  }

  const price = await findPriceId(stripe, LOOKUP_KEYS[billing]);

  let customer = user?.stripeCustomerId;
  if (!customer) {
    customer = await createCustomer(stripe, uid, token?.email ?? user?.email);
    await userRef.set({ stripeCustomerId: customer }, { merge: true });
  }

  const session = await stripe.checkout.sessions.create({
    ...(billing === 'monthly'
      ? { mode: 'subscription', subscription_data: { metadata: { uid } } }
      : { mode: 'payment' }),
    locale: 'ro',
    customer,
    client_reference_id: uid,
    line_items: [{ price, quantity: 1 }],
    metadata: { billing },
    consent_collection: { terms_of_service: 'required' },
    custom_text: { terms_of_service_acceptance: { message: withdrawalWaiver(siteOrigin) } },
    success_url: `${siteOrigin}/profil?checkout=success`,
    cancel_url: urlOnSite(cancelPath, siteOrigin),
  });
  if (!session.url) throw new HttpsError('internal', 'Stripe returned no Checkout URL.');
  return { url: session.url };
}

export const createCheckoutSession = onCall({ secrets: [stripeSecretKey] }, (request) =>
  handleCreateCheckoutSession(request, {
    db: siteFirestore(),
    stripe: stripeClient(),
    siteOrigin: siteOrigin.value(),
  }),
);
