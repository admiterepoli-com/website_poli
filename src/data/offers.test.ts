import { describe, expect, it } from 'vitest';

import {
  BILLING_IDS,
  PAID_SIMULATION_OFFERS,
  type PaidSimulationOffer,
  STANDARD_PLAN_PRICE,
  STUDENT_PLUS_OFFERS,
  STUDENT_PLUS_URL,
} from './offers';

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

  it('sells every offer through its own admiterepoli Gumroad product', () => {
    const urls = BILLING_IDS.map((billing) => STUDENT_PLUS_OFFERS[billing].gumroadUrl);
    expect(new Set(urls).size).toBe(urls.length);
    for (const url of urls) expect(url).toMatch(/^https:\/\/admiterepoli\.gumroad\.com\/l\/[a-z0-9-]+$/);
  });

  it('keeps Standard free', () => {
    expect(STANDARD_PLAN_PRICE).toBe(0);
  });
});

describe('STUDENT_PLUS_URL', () => {
  it('is the monthly Gumroad product', () => {
    expect(STUDENT_PLUS_URL).toBe(STUDENT_PLUS_OFFERS.monthly.gumroadUrl);
  });
});

describe('PAID_SIMULATION_OFFERS', () => {
  const offers: [string, PaidSimulationOffer][] = Object.entries(PAID_SIMULATION_OFFERS);

  it.each(offers)('%s has instants with an explicit offset that parse as dates', (_, offer) => {
    for (const at of [offer.startsAt, offer.saleEndsAt]) {
      if (at === undefined) continue;
      expect(at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
      expect(Number.isNaN(Date.parse(at))).toBe(false);
    }
  });

  it.each(offers)('%s closes its sale after it starts', (_, offer) => {
    if (offer.saleEndsAt === undefined) return;
    expect(Date.parse(offer.saleEndsAt)).toBeGreaterThan(Date.parse(offer.startsAt));
    expect(offer.saleEndsAtLabel).toBeDefined();
  });

  it.each(offers)('%s sells separately only with both a Gumroad page and a price', (simId, offer) => {
    expect(offer.buyUrl === null).toBe(offer.price === null);
    if (offer.buyUrl !== null) expect(offer.buyUrl).toBe(`https://admiterepoli.gumroad.com/l/${simId}`);
  });
});
