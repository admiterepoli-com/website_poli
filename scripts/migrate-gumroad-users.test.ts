import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { listFiles } from './list-files.ts';
import {
  planGumroadUserMigration,
  type GumroadUserDoc,
  type UserMigrationPlan,
} from './migrate-gumroad-users.ts';

const GUMROAD_FIELDS = ['gumroadSaleId', 'gumroadProduct', 'gumroadSubscriptionId'];
const PREADMITERE_END = new Date('2027-04-05T20:59:59Z');
const ADMITERE_END = new Date('2027-07-31T20:59:59Z');

function firestoreTimestamp(iso: string): { toDate(): Date } {
  return { toDate: () => new Date(iso) };
}

function gumroadBuyer(gumroadProduct: string, doc: GumroadUserDoc): GumroadUserDoc {
  return { gumroadSaleId: 'sale-1', gumroadProduct, gumroadSubscriptionId: null, ...doc };
}

function subscriber(gumroadProduct: string, doc: GumroadUserDoc): GumroadUserDoc {
  return gumroadBuyer(gumroadProduct, { status: 'paid', gumroadSubscriptionId: 'sub-1', ...doc });
}

function lunarUntil(accessUntil: string): UserMigrationPlan['set'] {
  return { billing: 'monthly', status: 'pending_cancellation', accessUntil: new Date(accessUntil) };
}

describe('planGumroadUserMigration', () => {
  const buyers: Array<{ name: string; doc: GumroadUserDoc; set: UserMigrationPlan['set'] }> = [
    {
      name: 'Preadmitere',
      doc: gumroadBuyer('student-plus-preadmitere', { status: 'paid', accessUntil: PREADMITERE_END }),
      set: { billing: 'preadmitere' },
    },
    {
      name: 'Admitere, with the seller in the product',
      doc: gumroadBuyer('admiterepoli/student-plus-admitere', { status: 'paid', accessUntil: ADMITERE_END }),
      set: { billing: 'admitere' },
    },
    {
      name: 'Lunar',
      doc: subscriber('student-plus-lunar', { paidAt: firestoreTimestamp('2026-04-10T12:30:00Z') }),
      set: lunarUntil('2026-05-10T12:30:00Z'),
    },
    {
      name: 'Lunar, with the seller in the product and a plain Date',
      doc: subscriber('admiterepoli/student-plus-lunar', { paidAt: new Date('2026-05-15T08:00:00Z') }),
      set: lunarUntil('2026-06-15T08:00:00Z'),
    },
    {
      name: 'Lunar paid on a day the next month lacks',
      doc: subscriber('student-plus-lunar', { paidAt: new Date('2026-01-31T10:00:00Z') }),
      set: lunarUntil('2026-02-28T10:00:00Z'),
    },
    {
      name: 'the 3-month plan',
      doc: subscriber('student-plus', { paidAt: new Date('2026-03-10T12:00:00Z') }),
      set: lunarUntil('2026-06-10T12:00:00Z'),
    },
    {
      name: 'the 3-month plan, with the seller, ending on a day that month lacks',
      doc: subscriber('admiterepoli/student-plus', { paidAt: new Date('2025-11-30T10:00:00Z') }),
      set: lunarUntil('2026-02-28T10:00:00Z'),
    },
    {
      name: 'a cancelled Lunar with an announced end',
      doc: subscriber('student-plus-lunar', {
        status: 'pending_cancellation',
        paidAt: new Date('2026-04-05T10:00:00Z'),
        pendingCancellationAt: '2026-04-20T10:00:00Z',
      }),
      set: lunarUntil('2026-04-20T10:00:00Z'),
    },
    ...[null, 'not-a-date'].map((pendingCancellationAt) => ({
      name: `a cancelled Lunar with the announced end ${pendingCancellationAt}`,
      doc: subscriber('student-plus-lunar', {
        status: 'pending_cancellation',
        paidAt: new Date('2026-04-05T10:00:00Z'),
        pendingCancellationAt,
      }),
      set: lunarUntil('2026-05-05T10:00:00Z'),
    })),
    {
      name: 'simulations, each once and without the seller',
      doc: gumroadBuyer('admiterepoli/simulare_09_05', {
        status: 'free',
        purchasedSimulations: ['admiterepoli/simulare_09_05', 'simulare-21-07', 'simulare_09_05'],
      }),
      set: { purchasedSimulations: ['simulare_09_05', 'simulare-21-07'] },
    },
    {
      name: 'a plan and a simulation',
      doc: gumroadBuyer('student-plus-preadmitere', {
        status: 'paid',
        accessUntil: PREADMITERE_END,
        purchasedSimulations: ['admiterepoli/simulare-21-07'],
      }),
      set: { billing: 'preadmitere', purchasedSimulations: ['simulare-21-07'] },
    },
    {
      name: 'Lunar, then a simulation that replaced the product',
      doc: subscriber('admiterepoli/simulare_09_05', { paidAt: new Date('2026-04-01T09:00:00Z') }),
      set: lunarUntil('2026-05-01T09:00:00Z'),
    },
    {
      name: 'Preadmitere, then a simulation that replaced the product',
      doc: gumroadBuyer('simulare_09_05', { status: 'paid', accessUntil: PREADMITERE_END }),
      set: { billing: 'preadmitere' },
    },
    {
      name: 'Admitere, then a simulation that replaced the product',
      doc: gumroadBuyer('simulare-21-07', { status: 'paid', accessUntil: ADMITERE_END }),
      set: { billing: 'admitere' },
    },
    {
      name: 'a refunded Lunar, without giving access back',
      doc: subscriber('student-plus-lunar', {
        status: 'free',
        paidAt: new Date('2026-04-10T10:00:00Z'),
        refundedAt: new Date('2026-04-12T15:00:00Z'),
      }),
      set: { billing: 'monthly' },
    },
    {
      name: 'an account that already has a Stripe plan',
      doc: subscriber('student-plus-lunar', { billing: 'admitere' }),
      set: {},
    },
  ];

  it.each(buyers)('migrates $name', ({ doc, set }) => {
    const plan = planGumroadUserMigration(doc);
    expect(plan?.set).toEqual(set);
    expect(plan?.deleteFields).toEqual(expect.arrayContaining(GUMROAD_FIELDS));
    expect(plan?.deleteFields).not.toContain('refundedAt');
  });

  it('deletes every field only Gumroad used, after which there is nothing left to migrate', () => {
    const kept: GumroadUserDoc = { email: 'elev@example.com', status: 'free', refundedAt: ADMITERE_END };
    const doc = subscriber('student-plus-lunar', {
      pendingCancellationAt: null,
      cancelledByBuyer: true,
      cancelledDueToPaymentFailures: false,
      subscriptionEndedAt: '2026-01-01T00:00:00Z',
      subscriptionEndedReason: 'cancelled',
      ...kept,
    });

    const deleteFields = planGumroadUserMigration(doc)?.deleteFields ?? [];

    expect(
      Object.keys(doc)
        .filter((field) => !deleteFields.includes(field))
        .sort(),
    ).toEqual(Object.keys(kept).sort());
    expect(planGumroadUserMigration(kept)).toBeNull();
  });

  it('leaves a Stripe buyer alone', () => {
    const doc: GumroadUserDoc = {
      status: 'paid',
      billing: 'admitere',
      stripeCustomerId: 'cus_123',
      accessUntil: ADMITERE_END,
      purchasedSimulations: ['simulare_09_05'],
    };
    expect(planGumroadUserMigration(doc)).toBeNull();
  });

  it.each([
    { name: 'Lunar without paidAt', doc: subscriber('student-plus-lunar', {}), missing: /paidAt/ },
    {
      name: 'a cancelled Lunar without dates',
      doc: subscriber('student-plus-lunar', {
        status: 'pending_cancellation',
        pendingCancellationAt: 'invalid',
      }),
      missing: /paidAt/,
    },
    {
      name: 'Preadmitere without accessUntil',
      doc: gumroadBuyer('student-plus-preadmitere', { status: 'paid' }),
      missing: /accessUntil/,
    },
    {
      name: 'a plan behind a simulation without accessUntil',
      doc: gumroadBuyer('simulare_09_05', { status: 'paid' }),
      missing: /accessUntil/,
    },
  ])('refuses $name, whose access end is unknown', ({ doc, missing }) => {
    expect(() => planGumroadUserMigration(doc)).toThrow(missing);
  });
});

describe('Gumroad removal across the codebase', () => {
  it('mentions Gumroad only in the migration script and the legal pages', () => {
    const allowed = [
      'src/pages/politica-confidentialitate.astro',
      'src/pages/termeni-si-conditii.astro',
      'scripts/migrate-gumroad-users.test.ts',
      'scripts/migrate-gumroad-users.ts',
    ];
    const otherMentions = ['src', 'functions/src', 'shared', 'scripts']
      .flatMap((dir) => listFiles(dir).map((file) => join(dir, file)))
      .filter((file) => !allowed.includes(file) && /gumroad/i.test(readFileSync(file, 'utf8')));

    expect(otherMentions).toEqual([]);
    expect(existsSync('api_gumroad_doc.txt')).toBe(false);
  });

  it('drops the fields only Gumroad used from the user document, and keeps refundedAt', () => {
    const firestoreTypes = readFileSync('shared/firestore.d.ts', 'utf8');
    expect(firestoreTypes).not.toMatch(
      /\b(emailLower|pendingCancellationAt|cancelledByBuyer|cancelledDueToPaymentFailures|subscriptionEnded(At|Reason))\b/,
    );
    expect(firestoreTypes).toMatch(/\brefundedAt\?:/);
  });
});
