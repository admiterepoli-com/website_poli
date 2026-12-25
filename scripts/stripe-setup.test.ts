import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { STUDENT_PLUS_OFFERS } from '../src/data/offers.ts';
import {
  assertLiveStripeKey,
  assertTestStripeKey,
  LIVE_CATALOG,
  planStripeSetup,
  type ExistingPortalConfig,
  type ExistingPrice,
  type ExistingProduct,
  type ExistingStripeState,
  type PortalConfigFeatures,
  type SetupOffers,
  type StripeLookupKey,
  type StripeSetupPlan,
} from './stripe-setup.ts';

const SCRIPT_PATH = resolve('scripts/stripe-setup.ts');

const EXPECTED_PORTAL_FEATURES: PortalConfigFeatures = {
  invoiceHistory: true,
  subscriptionCancel: { enabled: true, mode: 'at_period_end' },
  subscriptionUpdate: false,
  paymentMethodUpdate: false,
  customerUpdate: false,
};

const ALL_LOOKUP_KEYS: readonly StripeLookupKey[] = [
  'student_plus_monthly',
  'student_plus_preadmitere',
  'student_plus_admitere',
  'simulation_test',
];

const LIVE_LOOKUP_KEYS: readonly StripeLookupKey[] = [
  'student_plus_monthly',
  'student_plus_preadmitere',
  'student_plus_admitere',
];

const EXPECTED_PRODUCT_NAMES: Record<StripeLookupKey, string> = {
  student_plus_monthly: 'Student Plus Lunar',
  student_plus_preadmitere: 'Student Plus Preadmitere',
  student_plus_admitere: 'Student Plus Admitere',
  simulation_test: 'Simulare de test',
};

function emptyState(): ExistingStripeState {
  return { products: [], prices: [], portalConfig: null };
}

function applyPlan(state: ExistingStripeState, plan: StripeSetupPlan): ExistingStripeState {
  let seq = state.products.length + state.prices.length + 1;
  const products: ExistingProduct[] = state.products.map((p) => ({ ...p }));
  const productByKey = new Map<string, string>();
  for (const p of products) {
    if (p.lookupKey) productByKey.set(p.lookupKey, p.id);
  }
  for (const pr of state.prices) {
    if (pr.lookupKey) productByKey.set(pr.lookupKey, pr.productId);
  }

  for (const create of plan.createProducts) {
    const id = `prod_sim_${seq++}`;
    products.push({ id, name: create.name, active: true, lookupKey: create.lookupKey });
    productByKey.set(create.lookupKey, id);
  }

  const productUpdates = new Map(plan.updateProducts.map((u) => [u.id, u.name]));
  for (const product of products) {
    const updatedName = productUpdates.get(product.id);
    if (updatedName !== undefined) {
      product.name = updatedName;
      product.active = true;
    }
  }

  const deactivateSet = new Set(plan.deactivatePriceIds);
  const transferredKeys = new Set<string>(
    plan.createPrices.filter((p) => p.transferLookupKey).map((p) => p.lookupKey),
  );

  const prices: ExistingPrice[] = state.prices.map((pr) => ({
    ...pr,
    active: deactivateSet.has(pr.id) ? false : pr.active,
    lookupKey: pr.lookupKey && transferredKeys.has(pr.lookupKey) ? null : pr.lookupKey,
  }));

  for (const create of plan.createPrices) {
    const productId = create.productId ?? productByKey.get(create.lookupKey) ?? `prod_missing_${seq++}`;
    prices.push({
      id: `price_sim_${seq++}`,
      productId,
      lookupKey: create.lookupKey,
      currency: create.currency,
      unitAmount: create.unitAmount,
      active: true,
      recurringInterval: create.recurringInterval,
    });
  }

  let portalConfig: ExistingPortalConfig | null = state.portalConfig
    ? {
        ...state.portalConfig,
        features: {
          ...state.portalConfig.features,
          subscriptionCancel: { ...state.portalConfig.features.subscriptionCancel },
        },
      }
    : null;

  if (plan.portal.kind === 'create') {
    portalConfig = {
      id: `bpc_sim_${seq}`,
      active: true,
      features: plan.portal.features,
    };
  } else if (plan.portal.kind === 'update') {
    portalConfig = {
      id: plan.portal.id,
      active: true,
      features: plan.portal.features,
    };
  }

  return { products, prices, portalConfig };
}

function activePricesByLookupKey(state: ExistingStripeState): Map<string, ExistingPrice[]> {
  const byKey = new Map<string, ExistingPrice[]>();
  for (const price of state.prices) {
    if (!price.active || !price.lookupKey) continue;
    const list = byKey.get(price.lookupKey) ?? [];
    list.push(price);
    byKey.set(price.lookupKey, list);
  }
  return byKey;
}

describe('assertTestStripeKey', () => {
  it.each(['sk_test_51abc123', 'rk_test_51abc123'])('accepts test key %s', (key) => {
    expect(assertTestStripeKey(key)).toBe(key);
  });

  it.each(['sk_live_51abc123', 'rk_live_51abc123'])('rejects live key %s', (key) => {
    expect(() => assertTestStripeKey(key)).toThrow(/live|test/i);
  });

  it.each([undefined, '', '   ', 'pk_test_123', 'not_a_key'])('rejects missing or invalid key %s', (key) => {
    expect(() => assertTestStripeKey(key)).toThrow(/key|test|stripe/i);
  });
});

describe('assertLiveStripeKey', () => {
  it.each(['sk_live_51abc123', 'rk_live_51abc123'])('accepts live key %s', (key) => {
    expect(assertLiveStripeKey(key)).toBe(key);
  });

  it.each(['sk_test_51abc123', 'rk_test_51abc123'])('rejects test key %s', (key) => {
    expect(() => assertLiveStripeKey(key)).toThrow(/live/i);
  });

  it.each([undefined, '', '   ', 'pk_live_123', 'not_a_key'])('rejects missing or invalid key %s', (key) => {
    expect(() => assertLiveStripeKey(key)).toThrow(/live|key|stripe/i);
  });
});

describe('stripe-setup CLI live-key guard', () => {
  it.each([
    ['sk_live_fake_key_for_test', []],
    ['rk_live_fake_key_for_test', []],
    ['sk_live_fake_key_for_test', ['--check']],
    ['rk_live_fake_key_for_test', ['--check']],
  ])('exits non-zero without touching Stripe when given %s (%j) without --live', (apiKey, args) => {
    const result = spawnSync(process.execPath, [SCRIPT_PATH, ...args], {
      env: { ...process.env, STRIPE_SECRET_KEY: apiKey, STRIPE_API_KEY: apiKey },
      encoding: 'utf8',
    });

    expect(result.status).not.toBe(0);
    const output = `${result.stdout}\n${result.stderr}`;
    expect(output).not.toMatch(/not implemented/i);
    expect(output).toMatch(/live|test/i);
  });

  it.each([
    ['sk_test_fake_key_for_test', ['--live']],
    ['rk_test_fake_key_for_test', ['--live']],
    ['sk_test_fake_key_for_test', ['--live', '--check']],
    ['rk_test_fake_key_for_test', ['--live', '--check']],
  ])('exits non-zero without touching Stripe when given test key %s with %j', (apiKey, args) => {
    const result = spawnSync(process.execPath, [SCRIPT_PATH, ...args], {
      env: { ...process.env, STRIPE_SECRET_KEY: apiKey, STRIPE_API_KEY: apiKey },
      encoding: 'utf8',
    });

    expect(result.status).not.toBe(0);
    const output = `${result.stdout}\n${result.stderr}`;
    expect(output).not.toMatch(/not implemented/i);
    expect(output).toMatch(/--live|live/i);
  });

  it('exits non-zero without touching Stripe when --live is passed with no key', () => {
    const env = { ...process.env };
    delete env['STRIPE_SECRET_KEY'];
    delete env['STRIPE_API_KEY'];

    const result = spawnSync(process.execPath, [SCRIPT_PATH, '--live'], {
      env,
      encoding: 'utf8',
    });

    expect(result.status).not.toBe(0);
    const output = `${result.stdout}\n${result.stderr}`;
    expect(output).not.toMatch(/not implemented/i);
    expect(output).toMatch(/--live|live/i);
  });

  it.each([
    ['sk_test_fake_key_for_test', ['--chek']],
    ['sk_live_fake_key_for_test', ['--live', '--chek']],
    ['sk_test_fake_key_for_test', ['--dry-run']],
  ])('exits non-zero without touching Stripe on unknown CLI flag (%s, %j)', (apiKey, args) => {
    const result = spawnSync(process.execPath, [SCRIPT_PATH, ...args], {
      env: { ...process.env, STRIPE_SECRET_KEY: apiKey, STRIPE_API_KEY: apiKey },
      encoding: 'utf8',
    });

    expect(result.status).not.toBe(0);
    const output = `${result.stdout}\n${result.stderr}`;
    expect(output).toMatch(/unknown|option|flag/i);
  });
});

describe('planStripeSetup', () => {
  it('plans all billing option products, prices, simulation_test and portal config from scratch', () => {
    const plan = planStripeSetup(emptyState(), STUDENT_PLUS_OFFERS);

    expect(plan.inSync).toBe(false);
    expect(plan.drifts.length).toBeGreaterThan(0);
    expect(plan.deactivatePriceIds).toEqual([]);

    expect(plan.createProducts.map((p) => p.lookupKey).sort()).toEqual([...ALL_LOOKUP_KEYS].sort());
    expect(Object.fromEntries(plan.createProducts.map((p) => [p.lookupKey, p.name]))).toEqual(
      EXPECTED_PRODUCT_NAMES,
    );

    const pricesByKey = new Map(plan.createPrices.map((p) => [p.lookupKey, p]));
    expect(pricesByKey.size).toBe(4);

    expect(pricesByKey.get('student_plus_monthly')).toMatchObject({
      lookupKey: 'student_plus_monthly',
      currency: 'ron',
      unitAmount: STUDENT_PLUS_OFFERS.monthly.price * 100,
      recurringInterval: 'month',
    });
    expect(pricesByKey.get('student_plus_preadmitere')).toMatchObject({
      lookupKey: 'student_plus_preadmitere',
      currency: 'ron',
      unitAmount: STUDENT_PLUS_OFFERS.preadmitere.price * 100,
      recurringInterval: null,
    });
    expect(pricesByKey.get('student_plus_admitere')).toMatchObject({
      lookupKey: 'student_plus_admitere',
      currency: 'ron',
      unitAmount: STUDENT_PLUS_OFFERS.admitere.price * 100,
      recurringInterval: null,
    });
    expect(pricesByKey.get('simulation_test')).toMatchObject({
      lookupKey: 'simulation_test',
      currency: 'ron',
      unitAmount: 2500,
      recurringInterval: null,
    });

    expect(plan.portal).toEqual({ kind: 'create', features: EXPECTED_PORTAL_FEATURES });
  });

  it('is idempotent: running twice leaves one active price per lookup key and reports inSync', () => {
    const firstPlan = planStripeSetup(emptyState(), STUDENT_PLUS_OFFERS);
    const afterFirst = applyPlan(emptyState(), firstPlan);

    const activeByKey = activePricesByLookupKey(afterFirst);
    for (const key of ALL_LOOKUP_KEYS) {
      expect(activeByKey.get(key)).toHaveLength(1);
    }

    const secondPlan = planStripeSetup(afterFirst, STUDENT_PLUS_OFFERS);
    expect(secondPlan.inSync).toBe(true);
    expect(secondPlan.drifts).toEqual([]);
    expect(secondPlan.createProducts).toEqual([]);
    expect(secondPlan.createPrices).toEqual([]);
    expect(secondPlan.deactivatePriceIds).toEqual([]);
    expect(secondPlan.portal).toEqual({ kind: 'keep' });

    const afterSecond = applyPlan(afterFirst, secondPlan);
    const activeAfterSecond = activePricesByLookupKey(afterSecond);
    for (const key of ALL_LOOKUP_KEYS) {
      expect(activeAfterSecond.get(key)).toHaveLength(1);
    }
  });

  it.each([
    ['monthly', 'student_plus_monthly', 99],
    ['preadmitere', 'student_plus_preadmitere', 360],
    ['admitere', 'student_plus_admitere', 500],
  ] as const)(
    'detects drift and replaces only the changed price when %s changes in offers',
    (billing, lookupKey, newPrice) => {
      const synced = applyPlan(emptyState(), planStripeSetup(emptyState(), STUDENT_PLUS_OFFERS));
      const oldPrice = synced.prices.find((p) => p.lookupKey === lookupKey);
      expect(oldPrice).toBeDefined();

      const updatedOffers: SetupOffers = {
        ...STUDENT_PLUS_OFFERS,
        [billing]: { price: newPrice },
      };

      const updatePlan = planStripeSetup(synced, updatedOffers);
      expect(updatePlan.inSync).toBe(false);
      expect(updatePlan.drifts.length).toBeGreaterThan(0);
      expect(updatePlan.createProducts).toEqual([]);
      expect(updatePlan.createPrices).toHaveLength(1);
      expect(updatePlan.createPrices[0]).toMatchObject({
        lookupKey,
        productId: oldPrice?.productId,
        currency: 'ron',
        unitAmount: newPrice * 100,
        transferLookupKey: true,
      });
      expect(updatePlan.deactivatePriceIds).toEqual([oldPrice?.id]);
      expect(updatePlan.portal).toEqual({ kind: 'keep' });

      const afterUpdate = applyPlan(synced, updatePlan);
      const activeByKey = activePricesByLookupKey(afterUpdate);
      for (const key of ALL_LOOKUP_KEYS) {
        expect(activeByKey.get(key)).toHaveLength(1);
      }
      expect(activeByKey.get(lookupKey)?.[0]?.unitAmount).toBe(newPrice * 100);

      const recheck = planStripeSetup(afterUpdate, updatedOffers);
      expect(recheck.inSync).toBe(true);
    },
  );

  it('replaces a price with wrong currency or recurring interval', () => {
    const synced = applyPlan(emptyState(), planStripeSetup(emptyState(), STUDENT_PLUS_OFFERS));
    const drifted: ExistingStripeState = {
      ...synced,
      prices: synced.prices.map((p) => {
        if (p.lookupKey === 'student_plus_monthly') return { ...p, recurringInterval: null };
        if (p.lookupKey === 'student_plus_preadmitere') return { ...p, currency: 'eur' };
        if (p.lookupKey === 'simulation_test') return { ...p, unitAmount: 3000 };
        return p;
      }),
    };

    const plan = planStripeSetup(drifted, STUDENT_PLUS_OFFERS);
    expect(plan.inSync).toBe(false);
    expect(plan.createPrices.map((p) => p.lookupKey).sort()).toEqual([
      'simulation_test',
      'student_plus_monthly',
      'student_plus_preadmitere',
    ]);
    expect(plan.deactivatePriceIds).toHaveLength(3);
  });

  it('deactivates duplicate active prices so only one active price remains per lookup key', () => {
    const synced = applyPlan(emptyState(), planStripeSetup(emptyState(), STUDENT_PLUS_OFFERS));
    const monthly = synced.prices.find((p) => p.lookupKey === 'student_plus_monthly');
    expect(monthly).toBeDefined();

    const withDuplicate: ExistingStripeState = {
      ...synced,
      prices: [
        ...synced.prices,
        {
          id: 'price_duplicate_extra',
          productId: monthly?.productId ?? 'prod_missing',
          lookupKey: 'student_plus_monthly',
          currency: 'ron',
          unitAmount: STUDENT_PLUS_OFFERS.monthly.price * 100,
          active: true,
          recurringInterval: 'month',
        },
      ],
    };

    const plan = planStripeSetup(withDuplicate, STUDENT_PLUS_OFFERS);
    expect(plan.inSync).toBe(false);
    expect(plan.deactivatePriceIds).toHaveLength(1);

    const cleaned = applyPlan(withDuplicate, plan);
    expect(activePricesByLookupKey(cleaned).get('student_plus_monthly')).toHaveLength(1);
  });

  it('creates a new active price when the existing price for a lookup key is inactive', () => {
    const synced = applyPlan(emptyState(), planStripeSetup(emptyState(), STUDENT_PLUS_OFFERS));
    const withInactive: ExistingStripeState = {
      ...synced,
      prices: synced.prices.map((p) =>
        p.lookupKey === 'student_plus_admitere' ? { ...p, active: false } : p,
      ),
    };

    const plan = planStripeSetup(withInactive, STUDENT_PLUS_OFFERS);
    expect(plan.inSync).toBe(false);
    expect(plan.createPrices).toHaveLength(1);
    expect(plan.createPrices[0]).toMatchObject({
      lookupKey: 'student_plus_admitere',
      currency: 'ron',
      unitAmount: STUDENT_PLUS_OFFERS.admitere.price * 100,
      recurringInterval: null,
      transferLookupKey: true,
    });
  });

  it.each([
    ['cancel mode is immediately', { subscriptionCancel: { enabled: true, mode: 'immediately' as const } }],
    ['cancel is disabled', { subscriptionCancel: { enabled: false, mode: 'at_period_end' as const } }],
    ['invoice history is disabled', { invoiceHistory: false }],
    ['subscription update is enabled', { subscriptionUpdate: true }],
    ['payment method update is enabled', { paymentMethodUpdate: true }],
    ['customer update is enabled', { customerUpdate: true }],
  ])('plans a portal update when %s', (_label, override) => {
    const synced = applyPlan(emptyState(), planStripeSetup(emptyState(), STUDENT_PLUS_OFFERS));
    expect(synced.portalConfig).not.toBeNull();
    const portalId = synced.portalConfig?.id ?? '';

    const drifted: ExistingStripeState = {
      ...synced,
      portalConfig: {
        id: portalId,
        active: true,
        features: { ...EXPECTED_PORTAL_FEATURES, ...override },
      },
    };

    const plan = planStripeSetup(drifted, STUDENT_PLUS_OFFERS);
    expect(plan.inSync).toBe(false);
    expect(plan.portal).toEqual({
      kind: 'update',
      id: portalId,
      features: EXPECTED_PORTAL_FEATURES,
    });
  });

  it('leaves unrelated Stripe products and prices untouched', () => {
    const synced = applyPlan(emptyState(), planStripeSetup(emptyState(), STUDENT_PLUS_OFFERS));
    const withUnrelated: ExistingStripeState = {
      ...synced,
      products: [...synced.products, { id: 'prod_other', name: 'Other', active: true }],
      prices: [
        ...synced.prices,
        {
          id: 'price_other',
          productId: 'prod_other',
          lookupKey: 'unrelated_key',
          currency: 'usd',
          unitAmount: 1000,
          active: true,
          recurringInterval: null,
        },
      ],
    };

    const plan = planStripeSetup(withUnrelated, STUDENT_PLUS_OFFERS);
    expect(plan.inSync).toBe(true);
    expect(plan.deactivatePriceIds).not.toContain('price_other');
  });

  it('plans only the real catalog (no simulation_test) when given LIVE_CATALOG', () => {
    const plan = planStripeSetup(emptyState(), STUDENT_PLUS_OFFERS, LIVE_CATALOG);

    expect(plan.inSync).toBe(false);
    expect(plan.drifts.length).toBeGreaterThan(0);
    expect(plan.deactivatePriceIds).toEqual([]);

    expect(plan.createProducts.map((p) => p.lookupKey).sort()).toEqual([...LIVE_LOOKUP_KEYS].sort());
    expect(plan.createProducts.map((p) => p.lookupKey)).not.toContain('simulation_test');
    expect(Object.fromEntries(plan.createProducts.map((p) => [p.lookupKey, p.name]))).toEqual({
      student_plus_monthly: EXPECTED_PRODUCT_NAMES.student_plus_monthly,
      student_plus_preadmitere: EXPECTED_PRODUCT_NAMES.student_plus_preadmitere,
      student_plus_admitere: EXPECTED_PRODUCT_NAMES.student_plus_admitere,
    });

    const pricesByKey = new Map(plan.createPrices.map((p) => [p.lookupKey, p]));
    expect(pricesByKey.size).toBe(3);
    expect(pricesByKey.has('simulation_test')).toBe(false);
    expect(pricesByKey.get('student_plus_monthly')).toMatchObject({
      lookupKey: 'student_plus_monthly',
      currency: 'ron',
      unitAmount: STUDENT_PLUS_OFFERS.monthly.price * 100,
      recurringInterval: 'month',
    });
    expect(pricesByKey.get('student_plus_preadmitere')).toMatchObject({
      lookupKey: 'student_plus_preadmitere',
      currency: 'ron',
      unitAmount: STUDENT_PLUS_OFFERS.preadmitere.price * 100,
      recurringInterval: null,
    });
    expect(pricesByKey.get('student_plus_admitere')).toMatchObject({
      lookupKey: 'student_plus_admitere',
      currency: 'ron',
      unitAmount: STUDENT_PLUS_OFFERS.admitere.price * 100,
      recurringInterval: null,
    });

    expect(plan.portal).toEqual({ kind: 'create', features: EXPECTED_PORTAL_FEATURES });
  });

  it('is idempotent with LIVE_CATALOG and stays inSync without simulation_test', () => {
    const firstPlan = planStripeSetup(emptyState(), STUDENT_PLUS_OFFERS, LIVE_CATALOG);
    const afterFirst = applyPlan(emptyState(), firstPlan);

    const activeByKey = activePricesByLookupKey(afterFirst);
    for (const key of LIVE_LOOKUP_KEYS) {
      expect(activeByKey.get(key)).toHaveLength(1);
    }
    expect(activeByKey.has('simulation_test')).toBe(false);

    const secondPlan = planStripeSetup(afterFirst, STUDENT_PLUS_OFFERS, LIVE_CATALOG);
    expect(secondPlan.inSync).toBe(true);
    expect(secondPlan.drifts).toEqual([]);
    expect(secondPlan.createProducts).toEqual([]);
    expect(secondPlan.createPrices).toEqual([]);
    expect(secondPlan.deactivatePriceIds).toEqual([]);
    expect(secondPlan.portal).toEqual({ kind: 'keep' });
  });

  it('reactivates an archived product and renames a drifted product without recreating its price', () => {
    const synced = applyPlan(emptyState(), planStripeSetup(emptyState(), STUDENT_PLUS_OFFERS));
    const monthlyProduct = synced.products.find((p) => p.lookupKey === 'student_plus_monthly');
    const admitereProduct = synced.products.find((p) => p.lookupKey === 'student_plus_admitere');
    expect(monthlyProduct).toBeDefined();
    expect(admitereProduct).toBeDefined();

    const drifted: ExistingStripeState = {
      ...synced,
      products: synced.products.map((p) => {
        if (p.id === monthlyProduct?.id) return { ...p, active: false };
        if (p.id === admitereProduct?.id) return { ...p, name: 'Old Name' };
        return p;
      }),
    };

    const plan = planStripeSetup(drifted, STUDENT_PLUS_OFFERS);
    expect(plan.inSync).toBe(false);
    expect(plan.createProducts).toEqual([]);
    expect(plan.createPrices).toEqual([]);
    expect(plan.deactivatePriceIds).toEqual([]);
    expect(plan.updateProducts).toEqual([
      { id: monthlyProduct?.id, name: EXPECTED_PRODUCT_NAMES.student_plus_monthly },
      { id: admitereProduct?.id, name: EXPECTED_PRODUCT_NAMES.student_plus_admitere },
    ]);

    const fixed = applyPlan(drifted, plan);
    expect(planStripeSetup(fixed, STUDENT_PLUS_OFFERS).inSync).toBe(true);
  });

  it('prefers an active product over an archived product with the same lookup key', () => {
    const synced = applyPlan(emptyState(), planStripeSetup(emptyState(), STUDENT_PLUS_OFFERS));
    const withArchivedFirst: ExistingStripeState = {
      ...synced,
      products: [
        {
          id: 'prod_archived_old',
          name: 'Old Archived',
          active: false,
          lookupKey: 'student_plus_monthly',
        },
        ...synced.products,
      ],
    };

    const plan = planStripeSetup(withArchivedFirst, STUDENT_PLUS_OFFERS);
    expect(plan.inSync).toBe(true);
    expect(plan.updateProducts).toEqual([]);
    expect(plan.createPrices).toEqual([]);
  });

  it('replaces an active price attached to the wrong product and transfers its lookup key', () => {
    const synced = applyPlan(emptyState(), planStripeSetup(emptyState(), STUDENT_PLUS_OFFERS));
    const monthlyProduct = synced.products.find((p) => p.lookupKey === 'student_plus_monthly');
    const monthlyPrice = synced.prices.find((p) => p.lookupKey === 'student_plus_monthly');
    expect(monthlyProduct).toBeDefined();
    expect(monthlyPrice).toBeDefined();

    const drifted: ExistingStripeState = {
      ...synced,
      prices: synced.prices.map((p) =>
        p.id === monthlyPrice?.id ? { ...p, productId: 'prod_unrelated' } : p,
      ),
    };

    const plan = planStripeSetup(drifted, STUDENT_PLUS_OFFERS);
    expect(plan.inSync).toBe(false);
    expect(plan.createPrices).toEqual([
      {
        lookupKey: 'student_plus_monthly',
        productId: monthlyProduct?.id ?? null,
        currency: 'ron',
        unitAmount: STUDENT_PLUS_OFFERS.monthly.price * 100,
        recurringInterval: 'month',
        transferLookupKey: true,
      },
    ]);
    expect(plan.deactivatePriceIds).toEqual([monthlyPrice?.id]);
  });

  it('plans a portal update when the existing portal configuration is inactive', () => {
    const synced = applyPlan(emptyState(), planStripeSetup(emptyState(), STUDENT_PLUS_OFFERS));
    expect(synced.portalConfig).not.toBeNull();
    const portalId = synced.portalConfig?.id ?? '';

    const inactivePortal: ExistingStripeState = {
      ...synced,
      portalConfig: {
        id: portalId,
        active: false,
        features: EXPECTED_PORTAL_FEATURES,
      },
    };

    const plan = planStripeSetup(inactivePortal, STUDENT_PLUS_OFFERS);
    expect(plan.inSync).toBe(false);
    expect(plan.portal).toEqual({
      kind: 'update',
      id: portalId,
      features: EXPECTED_PORTAL_FEATURES,
    });
  });
});
