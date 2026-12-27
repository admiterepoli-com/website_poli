import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import Stripe from 'stripe';

import { TEST_SIMULATION } from '../src/bench/test-simulation.ts';
import { STUDENT_PLUS_LOOKUP_KEYS, STUDENT_PLUS_OFFERS } from '../src/data/offers.ts';
import type { BillingId } from '../src/types/firestore.ts';

export type StripeLookupKey = (typeof STUDENT_PLUS_LOOKUP_KEYS)[BillingId] | typeof TEST_SIMULATION.lookupKey;

export interface ExistingProduct {
  id: string;
  name: string;
  active: boolean;
  lookupKey?: string | null;
}

export interface ExistingPrice {
  id: string;
  productId: string;
  lookupKey: string | null;
  currency: string;
  unitAmount: number;
  active: boolean;
  recurringInterval: Stripe.Price.Recurring.Interval | null;
}

export interface PortalConfigFeatures {
  invoiceHistory: boolean;
  subscriptionCancel: {
    enabled: boolean;
    mode: Stripe.BillingPortal.Configuration.Features.SubscriptionCancel.Mode;
  };
  subscriptionUpdate: boolean;
  paymentMethodUpdate: boolean;
  customerUpdate: boolean;
}

export interface ExistingPortalConfig {
  id: string;
  active: boolean;
  features: PortalConfigFeatures;
}

export interface ExistingStripeState {
  products: readonly ExistingProduct[];
  prices: readonly ExistingPrice[];
  portalConfig: ExistingPortalConfig | null;
}

export interface DesiredOfferPrice {
  readonly price: number;
}

export type SetupOffers = Readonly<Record<BillingId, DesiredOfferPrice>>;

export interface PlannedProductCreate {
  lookupKey: StripeLookupKey;
  name: string;
}

export interface PlannedProductUpdate {
  id: string;
  name: string;
}

export interface PlannedPriceCreate {
  lookupKey: StripeLookupKey;
  productId: string | null;
  currency: 'ron';
  unitAmount: number;
  recurringInterval: 'month' | null;
  transferLookupKey: boolean;
}

export type PlannedPortalAction =
  | { kind: 'keep' }
  | { kind: 'create'; features: PortalConfigFeatures }
  | { kind: 'update'; id: string; features: PortalConfigFeatures };

export interface StripeSetupPlan {
  createProducts: PlannedProductCreate[];
  updateProducts: PlannedProductUpdate[];
  createPrices: PlannedPriceCreate[];
  deactivatePriceIds: string[];
  portal: PlannedPortalAction;
  inSync: boolean;
  drifts: string[];
}

interface CatalogItem {
  readonly lookupKey: StripeLookupKey;
  readonly name: string;
  readonly priceInRon: (offers: SetupOffers) => number;
  readonly recurringInterval: 'month' | null;
  readonly testOnly?: true;
}

export const TEST_CATALOG: readonly CatalogItem[] = [
  {
    lookupKey: STUDENT_PLUS_LOOKUP_KEYS.monthly,
    name: 'Student Plus Lunar',
    priceInRon: (offers) => offers.monthly.price,
    recurringInterval: 'month',
  },
  {
    lookupKey: STUDENT_PLUS_LOOKUP_KEYS.preadmitere,
    name: 'Student Plus Preadmitere',
    priceInRon: (offers) => offers.preadmitere.price,
    recurringInterval: null,
  },
  {
    lookupKey: STUDENT_PLUS_LOOKUP_KEYS.admitere,
    name: 'Student Plus Admitere',
    priceInRon: (offers) => offers.admitere.price,
    recurringInterval: null,
  },
  {
    lookupKey: TEST_SIMULATION.lookupKey,
    name: 'Simulare de test',
    priceInRon: () => TEST_SIMULATION.price,
    recurringInterval: null,
    testOnly: true,
  },
];

export const LIVE_CATALOG: readonly CatalogItem[] = TEST_CATALOG.filter(({ testOnly }) => !testOnly);

const CURRENCY = 'ron';
const BANI_PER_RON = 100;

const PORTAL_FEATURES: PortalConfigFeatures = {
  invoiceHistory: true,
  subscriptionCancel: { enabled: true, mode: 'at_period_end' },
  subscriptionUpdate: false,
  paymentMethodUpdate: false,
  customerUpdate: false,
};

const LOOKUP_METADATA_KEY = 'lookup_key';
const PORTAL_LOOKUP_KEY = 'customer_portal';

export function assertTestStripeKey(apiKey: string | undefined): string {
  if (apiKey && /^[sr]k_live_/.test(apiKey)) {
    throw new Error('Refusing a live Stripe key: use a test key, or pass --live to change live Stripe.');
  }
  if (!apiKey || !/^[sr]k_test_/.test(apiKey)) {
    throw new Error('STRIPE_SECRET_KEY must be a Stripe test key (sk_test_ or rk_test_). Run ./setup first.');
  }
  return apiKey;
}

export function assertLiveStripeKey(apiKey: string | undefined): string {
  if (!apiKey || !/^[sr]k_live_/.test(apiKey)) {
    throw new Error('--live needs STRIPE_SECRET_KEY to be a live key (sk_live_ or rk_live_).');
  }
  return apiKey;
}

function planPortal(current: ExistingPortalConfig | null): PlannedPortalAction {
  if (!current) return { kind: 'create', features: PORTAL_FEATURES };
  const { features } = current;
  const matches =
    current.active &&
    features.invoiceHistory === PORTAL_FEATURES.invoiceHistory &&
    features.subscriptionCancel.enabled === PORTAL_FEATURES.subscriptionCancel.enabled &&
    features.subscriptionCancel.mode === PORTAL_FEATURES.subscriptionCancel.mode &&
    features.subscriptionUpdate === PORTAL_FEATURES.subscriptionUpdate &&
    features.paymentMethodUpdate === PORTAL_FEATURES.paymentMethodUpdate &&
    features.customerUpdate === PORTAL_FEATURES.customerUpdate;
  return matches ? { kind: 'keep' } : { kind: 'update', id: current.id, features: PORTAL_FEATURES };
}

export function planStripeSetup(
  existing: ExistingStripeState,
  offers: SetupOffers = STUDENT_PLUS_OFFERS,
  catalog: readonly CatalogItem[] = TEST_CATALOG,
): StripeSetupPlan {
  const createProducts: PlannedProductCreate[] = [];
  const updateProducts: PlannedProductUpdate[] = [];
  const createPrices: PlannedPriceCreate[] = [];
  const deactivatePriceIds: string[] = [];
  const drifts: string[] = [];

  for (const { lookupKey, name, priceInRon, recurringInterval } of catalog) {
    const products = existing.products.filter((product) => product.lookupKey === lookupKey);
    const product = products.find(({ active }) => active) ?? products[0];
    if (!product) {
      createProducts.push({ lookupKey, name });
      drifts.push(`${lookupKey}: no product`);
    } else if (!product.active || product.name !== name) {
      updateProducts.push({ id: product.id, name });
      drifts.push(`${lookupKey}: product ${product.id} is archived or renamed`);
    }

    const unitAmount = Math.round(priceInRon(offers) * BANI_PER_RON);
    const pricesWithKey = existing.prices.filter((price) => price.lookupKey === lookupKey);
    const activePrices = pricesWithKey.filter(({ active }) => active);
    const current = activePrices.find(
      (price) =>
        price.productId === product?.id &&
        price.currency === CURRENCY &&
        price.unitAmount === unitAmount &&
        price.recurringInterval === recurringInterval,
    );
    if (!current) {
      createPrices.push({
        lookupKey,
        productId: product?.id ?? null,
        currency: CURRENCY,
        unitAmount,
        recurringInterval,
        transferLookupKey: pricesWithKey.length > 0,
      });
      drifts.push(`${lookupKey}: no active price of ${unitAmount / BANI_PER_RON} RON as in offers.ts`);
    }
    for (const price of activePrices) {
      if (price === current) continue;
      deactivatePriceIds.push(price.id);
      drifts.push(`${lookupKey}: outdated or duplicate price ${price.id}`);
    }
  }

  const portal = planPortal(existing.portalConfig);
  if (portal.kind !== 'keep') drifts.push('customer portal: configuration is missing or different');

  return {
    createProducts,
    updateProducts,
    createPrices,
    deactivatePriceIds,
    portal,
    inSync: drifts.length === 0,
    drifts,
  };
}

function toExistingPortalConfig(config: Stripe.BillingPortal.Configuration): ExistingPortalConfig {
  const { features } = config;
  return {
    id: config.id,
    active: config.active,
    features: {
      invoiceHistory: features.invoice_history.enabled,
      subscriptionCancel: {
        enabled: features.subscription_cancel.enabled,
        mode: features.subscription_cancel.mode,
      },
      subscriptionUpdate: features.subscription_update.enabled,
      paymentMethodUpdate: features.payment_method_update.enabled,
      customerUpdate: features.customer_update.enabled,
    },
  };
}

async function readStripeState(
  stripe: Stripe,
  catalog: readonly CatalogItem[],
): Promise<ExistingStripeState> {
  const [products, prices, portalConfigs] = await Promise.all([
    Array.fromAsync(stripe.products.list({ limit: 100 })),
    Array.fromAsync(
      stripe.prices.list({ lookup_keys: catalog.map(({ lookupKey }) => lookupKey), limit: 100 }),
    ),
    Array.fromAsync(stripe.billingPortal.configurations.list({ limit: 100 })),
  ]);
  const ownPortalConfigs = portalConfigs.filter(
    ({ metadata }) => metadata?.[LOOKUP_METADATA_KEY] === PORTAL_LOOKUP_KEY,
  );
  const portalConfig = ownPortalConfigs.find(({ active }) => active) ?? ownPortalConfigs[0];
  return {
    products: products.map(({ id, name, active, metadata }) => ({
      id,
      name,
      active,
      lookupKey: metadata[LOOKUP_METADATA_KEY] ?? null,
    })),
    prices: prices.map((price) => ({
      id: price.id,
      productId: typeof price.product === 'string' ? price.product : price.product.id,
      lookupKey: price.lookup_key,
      currency: price.currency,
      unitAmount: price.unit_amount ?? 0,
      active: price.active,
      recurringInterval: price.recurring?.interval ?? null,
    })),
    portalConfig: portalConfig ? toExistingPortalConfig(portalConfig) : null,
  };
}

async function applyPortalAction(stripe: Stripe, action: PlannedPortalAction): Promise<void> {
  if (action.kind === 'keep') return;
  const { features } = action;
  const params = {
    features: {
      invoice_history: { enabled: features.invoiceHistory },
      subscription_cancel: features.subscriptionCancel,
      subscription_update: { enabled: features.subscriptionUpdate },
      payment_method_update: { enabled: features.paymentMethodUpdate },
      customer_update: { enabled: features.customerUpdate },
    },
    metadata: { [LOOKUP_METADATA_KEY]: PORTAL_LOOKUP_KEY },
  };
  if (action.kind === 'create') await stripe.billingPortal.configurations.create(params);
  else await stripe.billingPortal.configurations.update(action.id, { ...params, active: true });
}

async function applyStripeSetupPlan(stripe: Stripe, plan: StripeSetupPlan): Promise<void> {
  const createdProductIds = new Map<StripeLookupKey, string>();
  for (const { lookupKey, name } of plan.createProducts) {
    const product = await stripe.products.create({ name, metadata: { [LOOKUP_METADATA_KEY]: lookupKey } });
    createdProductIds.set(lookupKey, product.id);
  }
  for (const { id, name } of plan.updateProducts) {
    await stripe.products.update(id, { name, active: true });
  }
  for (const price of plan.createPrices) {
    const product = price.productId ?? createdProductIds.get(price.lookupKey);
    if (!product) throw new Error(`${price.lookupKey}: the plan has a price without a product`);
    await stripe.prices.create({
      product,
      currency: price.currency,
      unit_amount: price.unitAmount,
      lookup_key: price.lookupKey,
      transfer_lookup_key: price.transferLookupKey,
      ...(price.recurringInterval && { recurring: { interval: price.recurringInterval } }),
    });
  }
  for (const id of plan.deactivatePriceIds) {
    await stripe.prices.update(id, { active: false });
  }
  await applyPortalAction(stripe, plan.portal);
}

async function main(): Promise<void> {
  const { values: flags } = parseArgs({
    args: process.argv.slice(2),
    options: { check: { type: 'boolean' }, live: { type: 'boolean' } },
    strict: true,
    allowPositionals: false,
  });
  const envKey = process.env['STRIPE_SECRET_KEY'] ?? process.env['STRIPE_API_KEY'];
  const stripe = new Stripe(flags.live ? assertLiveStripeKey(envKey) : assertTestStripeKey(envKey));
  const catalog = flags.live ? LIVE_CATALOG : TEST_CATALOG;
  const plan = planStripeSetup(await readStripeState(stripe, catalog), STUDENT_PLUS_OFFERS, catalog);

  if (plan.inSync) {
    console.log('stripe-setup: Stripe matches offers.ts.');
    return;
  }
  for (const drift of plan.drifts) console.log(`  - ${drift}`);
  if (flags.check) {
    throw new Error('Stripe differs from offers.ts. Run the script without --check to update it.');
  }
  await applyStripeSetupPlan(stripe, plan);
  console.log('stripe-setup: Stripe updated.');
}

const isDirectRun = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  try {
    await main();
  } catch (error) {
    console.error(`stripe-setup: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
