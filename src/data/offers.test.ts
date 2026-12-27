import { describe, expect, it } from 'vitest';

import * as offersModule from './offers';
import {
  BILLING_IDS,
  isBillingId,
  PAID_SIMULATION_OFFERS,
  type PaidSimulationOffer,
  STANDARD_PLAN_PRICE,
  STUDENT_PLUS_LOOKUP_KEYS,
  STUDENT_PLUS_OFFERS,
} from './offers';

describe('isBillingId', () => {
  it('accepts every billing option and nothing else', () => {
    expect(BILLING_IDS.every(isBillingId)).toBe(true);
    expect([undefined, '', 'yearly', 'toString'].some(isBillingId)).toBe(false);
  });
});

describe('STUDENT_PLUS_OFFERS', () => {
  it('has one offer per billing option, in the order of the plan picker toggle', () => {
    expect(Object.keys(STUDENT_PLUS_OFFERS)).toEqual([...BILLING_IDS]);
  });

  it('keeps the monthly subscription without a reference price or discount', () => {
    expect(STUDENT_PLUS_OFFERS.monthly.oldPrice).toBeNull();
    expect(STUDENT_PLUS_OFFERS.monthly.discount).toBeNull();
  });

  it.each(['preadmitere', 'admitere'] as const)(
    'shows a discount on %s that matches its two prices',
    (billing) => {
      const { price, oldPrice, discount } = STUDENT_PLUS_OFFERS[billing];
      expect(oldPrice).not.toBeNull();
      const percent = Math.round((1 - price / (oldPrice ?? price)) * 100);
      expect(discount).toBe(`-${percent}%`);
    },
  );

  it('carries only price, oldPrice, discount, and period on each Student Plus offer', () => {
    for (const billing of BILLING_IDS) {
      expect(Object.keys(STUDENT_PLUS_OFFERS[billing]).sort()).toEqual([
        'discount',
        'oldPrice',
        'period',
        'price',
      ]);
    }
  });

  it('maps every billing option to a unique Stripe lookup key', () => {
    const keys = BILLING_IDS.map((billing) => STUDENT_PLUS_LOOKUP_KEYS[billing]);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) expect(key).toMatch(/^student_plus_[a-z0-9_]+$/);
  });

  it('keeps Standard free', () => {
    expect(STANDARD_PLAN_PRICE).toBe(0);
  });
});

describe('removed legacy exports', () => {
  it('no longer exports STUDENT_PLUS_URL or studentPlusCheckoutUrl', () => {
    expect('STUDENT_PLUS_URL' in offersModule).toBe(false);
    expect('studentPlusCheckoutUrl' in offersModule).toBe(false);
  });
});

describe('PAID_SIMULATION_OFFERS', () => {
  const offers: [string, PaidSimulationOffer][] = Object.entries(PAID_SIMULATION_OFFERS);

  it.each(offers)('%s has instants with an explicit offset that parse as dates', (_, offer) => {
    for (const at of [offer.startsAt]) {
      expect(at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
      expect(Number.isNaN(Date.parse(at))).toBe(false);
    }
  });

  it.each(offers)('%s has a Stripe lookup key, no buyUrl, and stays at price null', (_, offer) => {
    const record = offer as unknown as Record<string, unknown>;
    expect('buyUrl' in record).toBe(false);
    expect(typeof record['lookupKey']).toBe('string');
    expect((record['lookupKey'] as string).length).toBeGreaterThan(0);
    expect(offer.price).toBeNull();
  });
});
