import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { STUDENT_PLUS_OFFERS } from '../src/data/offers.ts';
import {
  assertLiveStripeKey,
  assertTestStripeKey,
  LIVE_CATALOG,
  planStripeSetup,
  TEST_CATALOG,
  type ExistingPrice,
  type ExistingStripeState,
  type PortalConfigFeatures,
  type StripeSetupPlan,
} from './stripe-setup.ts';

const PORTAL_FEATURES: PortalConfigFeatures = {
  invoiceHistory: true,
  subscriptionCancel: { enabled: true, mode: 'at_period_end' },
  subscriptionUpdate: false,
  paymentMethodUpdate: false,
  customerUpdate: false,
};

const LIVE_ITEMS = [
  {
    lookupKey: 'student_plus_monthly',
    name: 'Student Plus Lunar',
    unitAmount: STUDENT_PLUS_OFFERS.monthly.price * 100,
    recurringInterval: 'month',
  },
  {
    lookupKey: 'student_plus_preadmitere',
    name: 'Student Plus Preadmitere',
    unitAmount: STUDENT_PLUS_OFFERS.preadmitere.price * 100,
    recurringInterval: null,
  },
  {
    lookupKey: 'student_plus_admitere',
    name: 'Student Plus Admitere',
    unitAmount: STUDENT_PLUS_OFFERS.admitere.price * 100,
    recurringInterval: null,
  },
] as const;
const TEST_ITEMS = [
  ...LIVE_ITEMS,
  { lookupKey: 'simulation_test', name: 'Simulare de test', unitAmount: 2500, recurringInterval: null },
] as const;

type Item = (typeof TEST_ITEMS)[number];

const EMPTY: ExistingStripeState = { products: [], prices: [], portalConfig: null };
const IN_SYNC: StripeSetupPlan = {
  createProducts: [],
  updateProducts: [],
  createPrices: [],
  deactivatePriceIds: [],
  portal: { kind: 'keep' },
  inSync: true,
  drifts: [],
};

function stripeWith(items: readonly Item[]): ExistingStripeState {
  return {
    products: items.map(({ lookupKey, name }) => ({
      id: `prod_${lookupKey}`,
      name,
      active: true,
      lookupKey,
    })),
    prices: items.map(({ lookupKey, unitAmount, recurringInterval }) => ({
      id: `price_${lookupKey}`,
      productId: `prod_${lookupKey}`,
      lookupKey,
      currency: 'ron',
      unitAmount,
      active: true,
      recurringInterval,
    })),
    portalConfig: { id: 'bpc_1', active: true, features: PORTAL_FEATURES },
  };
}

const SYNCED = stripeWith(TEST_ITEMS);

function withPrice(lookupKey: Item['lookupKey'], change: Partial<ExistingPrice>): ExistingStripeState {
  const prices = SYNCED.prices.map((price) =>
    price.lookupKey === lookupKey ? { ...price, ...change } : price,
  );
  return { ...SYNCED, prices };
}

function newPriceFor(lookupKey: Item['lookupKey']) {
  const { unitAmount, recurringInterval } =
    TEST_ITEMS.find((item) => item.lookupKey === lookupKey) ?? TEST_ITEMS[0];
  return {
    lookupKey,
    productId: `prod_${lookupKey}`,
    currency: 'ron',
    unitAmount,
    recurringInterval,
    transferLookupKey: true,
  };
}

describe('Stripe key checks', () => {
  it.each(['sk_test_51abc123', 'rk_test_51abc123'])('%s is a test key, not a live one', (key) => {
    expect(assertTestStripeKey(key)).toBe(key);
    expect(() => assertLiveStripeKey(key)).toThrow(/live key/);
  });

  it.each(['sk_live_51abc123', 'rk_live_51abc123'])('%s is a live key, not a test one', (key) => {
    expect(assertLiveStripeKey(key)).toBe(key);
    expect(() => assertTestStripeKey(key)).toThrow(/Refusing a live Stripe key/);
  });

  it.each([undefined, '', '   ', 'pk_test_123', 'pk_live_123', 'not_a_key'])('%s is neither', (key) => {
    expect(() => assertTestStripeKey(key)).toThrow(/must be a Stripe test key/);
    expect(() => assertLiveStripeKey(key)).toThrow(/live key/);
  });
});

describe('stripe-setup command line', () => {
  it.each([
    { key: 'sk_live_fake_key_for_test', args: [], error: /Refusing a live Stripe key/ },
    { key: 'sk_live_fake_key_for_test', args: ['--check'], error: /Refusing a live Stripe key/ },
    { key: 'sk_test_fake_key_for_test', args: ['--live'], error: /--live needs/ },
    { key: undefined, args: ['--live'], error: /--live needs/ },
    { key: 'sk_test_fake_key_for_test', args: ['--chek'], error: /Unknown option '--chek'/ },
  ])('stops before calling Stripe for key $key with $args', ({ key, args, error }) => {
    const result = spawnSync(process.execPath, [resolve('scripts/stripe-setup.ts'), ...args], {
      env: { ...process.env, STRIPE_SECRET_KEY: key, STRIPE_API_KEY: key },
      encoding: 'utf8',
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(error);
  });
});

describe('planStripeSetup', () => {
  it.each([
    { name: 'test', catalog: TEST_CATALOG, items: TEST_ITEMS },
    { name: 'live', catalog: LIVE_CATALOG, items: LIVE_ITEMS },
  ])('creates the whole $name catalog once', ({ catalog, items }) => {
    const plan = planStripeSetup(EMPTY, STUDENT_PLUS_OFFERS, catalog);

    expect(plan).toMatchObject({ inSync: false, updateProducts: [], deactivatePriceIds: [] });
    expect(plan.createProducts).toEqual(items.map(({ lookupKey, name }) => ({ lookupKey, name })));
    expect(plan.createPrices).toEqual(
      items.map(({ lookupKey }) => ({
        ...newPriceFor(lookupKey),
        productId: null,
        transferLookupKey: false,
      })),
    );
    expect(plan.portal).toEqual({ kind: 'create', features: PORTAL_FEATURES });

    expect(planStripeSetup(stripeWith(items), STUDENT_PLUS_OFFERS, catalog)).toEqual(IN_SYNC);
  });

  it.each([
    { billing: 'monthly', lookupKey: 'student_plus_monthly' },
    { billing: 'preadmitere', lookupKey: 'student_plus_preadmitere' },
    { billing: 'admitere', lookupKey: 'student_plus_admitere' },
  ] as const)('replaces only the $billing price when it changes in offers.ts', ({ billing, lookupKey }) => {
    const plan = planStripeSetup(SYNCED, { ...STUDENT_PLUS_OFFERS, [billing]: { price: 999 } });

    expect(plan).toEqual({
      ...IN_SYNC,
      inSync: false,
      drifts: expect.any(Array),
      createPrices: [{ ...newPriceFor(lookupKey), unitAmount: 99_900 }],
      deactivatePriceIds: [`price_${lookupKey}`],
    });
    expect(plan.drifts).not.toEqual([]);
  });

  it.each([
    { name: 'recurring interval', lookupKey: 'student_plus_monthly', change: { recurringInterval: null } },
    { name: 'currency', lookupKey: 'student_plus_preadmitere', change: { currency: 'eur' } },
    { name: 'amount', lookupKey: 'simulation_test', change: { unitAmount: 3000 } },
    { name: 'product', lookupKey: 'student_plus_monthly', change: { productId: 'prod_unrelated' } },
  ] as const)('replaces a price with the wrong $name', ({ lookupKey, change }) => {
    expect(planStripeSetup(withPrice(lookupKey, change))).toMatchObject({
      inSync: false,
      createProducts: [],
      createPrices: [newPriceFor(lookupKey)],
      deactivatePriceIds: [`price_${lookupKey}`],
    });
  });

  it('replaces an archived price', () => {
    expect(planStripeSetup(withPrice('student_plus_admitere', { active: false }))).toMatchObject({
      inSync: false,
      createPrices: [newPriceFor('student_plus_admitere')],
      deactivatePriceIds: [],
    });
  });

  it('archives a duplicate price', () => {
    const [price] = SYNCED.prices;
    const duplicate = { ...price, id: 'price_duplicate' } as ExistingPrice;
    expect(planStripeSetup({ ...SYNCED, prices: [...SYNCED.prices, duplicate] })).toMatchObject({
      inSync: false,
      createPrices: [],
      deactivatePriceIds: ['price_duplicate'],
    });
  });

  it.each([{ active: false }, { name: 'Old Name' }])(
    'repairs a product with %j and keeps its price',
    (change) => {
      const [product, ...otherProducts] = SYNCED.products;
      const drifted = { ...product, ...change } as (typeof SYNCED.products)[number];
      expect(planStripeSetup({ ...SYNCED, products: [drifted, ...otherProducts] })).toMatchObject({
        inSync: false,
        createProducts: [],
        updateProducts: [{ id: 'prod_student_plus_monthly', name: 'Student Plus Lunar' }],
        createPrices: [],
        deactivatePriceIds: [],
      });
    },
  );

  it.each([
    { name: 'inactive', change: { active: false } },
    ...[
      { subscriptionCancel: { enabled: true, mode: 'immediately' as const } },
      { subscriptionCancel: { enabled: false, mode: 'at_period_end' as const } },
      { invoiceHistory: false },
      { subscriptionUpdate: true },
      { paymentMethodUpdate: true },
      { customerUpdate: true },
    ].map((features) => ({
      name: JSON.stringify(features),
      change: { features: { ...PORTAL_FEATURES, ...features } },
    })),
  ])('repairs a Customer Portal configuration that is $name', ({ change }) => {
    const portalConfig = { id: 'bpc_1', active: true, features: PORTAL_FEATURES, ...change };
    expect(planStripeSetup({ ...SYNCED, portalConfig })).toMatchObject({
      inSync: false,
      portal: { kind: 'update', id: 'bpc_1', features: PORTAL_FEATURES },
    });
  });

  it('leaves unrelated and already archived products alone', () => {
    const archived = {
      id: 'prod_archived',
      name: 'Old Archived',
      active: false,
      lookupKey: 'student_plus_monthly',
    };
    const unrelated = { id: 'prod_other', name: 'Other', active: true };
    const unrelatedPrice: ExistingPrice = {
      id: 'price_other',
      productId: 'prod_other',
      lookupKey: 'unrelated_key',
      currency: 'usd',
      unitAmount: 1000,
      active: true,
      recurringInterval: null,
    };

    const plan = planStripeSetup({
      ...SYNCED,
      products: [archived, unrelated, ...SYNCED.products],
      prices: [...SYNCED.prices, unrelatedPrice],
    });
    expect(plan).toEqual(IN_SYNC);
  });
});
