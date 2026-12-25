import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  planGumroadUserMigration,
  type GumroadUserDoc,
  type UserMigrationPlan,
} from './migrate-gumroad-users.ts';

function fakeTimestamp(iso: string): { toDate(): Date } {
  const date = new Date(iso);
  return { toDate: () => date };
}

function applyPlan(doc: GumroadUserDoc, plan: UserMigrationPlan | null): GumroadUserDoc {
  if (!plan) return doc;
  const deleted = new Set(plan.deleteFields);
  return Object.fromEntries(
    Object.entries({ ...doc, ...plan.set }).filter(([field]) => !deleted.has(field)),
  ) as GumroadUserDoc;
}

function listFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFiles(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

describe('planGumroadUserMigration', () => {
  it('migrates a Fixed-term Preadmitere buyer: sets billing, keeps status and accessUntil, deletes gumroad* fields', () => {
    const accessUntil = fakeTimestamp('2027-04-05T20:59:59Z');
    const paidAt = fakeTimestamp('2026-03-15T10:00:00Z');
    const doc: GumroadUserDoc = {
      email: 'preadmitere@example.com',
      status: 'paid',
      gumroadSaleId: 'sale-pre-1',
      gumroadProduct: 'student-plus-preadmitere',
      gumroadSubscriptionId: null,
      accessUntil,
      paidAt,
    };

    const plan = planGumroadUserMigration(doc);
    expect(plan).not.toBeNull();
    expect(plan?.set.billing).toBe('preadmitere');
    expect(plan?.set.status).toBeUndefined();
    expect(plan?.set.accessUntil).toBeUndefined();
    expect(plan?.deleteFields).toEqual(
      expect.arrayContaining(['gumroadSaleId', 'gumroadProduct', 'gumroadSubscriptionId']),
    );

    const after = applyPlan(doc, plan);
    expect(after.status).toBe('paid');
    expect(after.billing).toBe('preadmitere');
    expect(after.accessUntil).toBe(accessUntil);
    expect(planGumroadUserMigration(after)).toBeNull();
  });

  it('migrates a Fixed-term Admitere buyer with seller-prefixed permalink', () => {
    const accessUntil = new Date('2027-07-31T20:59:59Z');
    const doc: GumroadUserDoc = {
      email: 'admitere@example.com',
      status: 'paid',
      gumroadSaleId: 'sale-adm-1',
      gumroadProduct: 'admiterepoli/student-plus-admitere',
      gumroadSubscriptionId: null,
      accessUntil,
      paidAt: new Date('2026-03-20T12:00:00Z'),
    };

    const plan = planGumroadUserMigration(doc);
    expect(plan).not.toBeNull();
    expect(plan?.set.billing).toBe('admitere');
    expect(plan?.set.status).toBeUndefined();
    expect(plan?.deleteFields).toEqual(
      expect.arrayContaining(['gumroadSaleId', 'gumroadProduct', 'gumroadSubscriptionId']),
    );

    const after = applyPlan(doc, plan);
    expect(after.status).toBe('paid');
    expect(after.accessUntil).toBe(accessUntil);
    expect(planGumroadUserMigration(after)).toBeNull();
  });

  it('migrates an active monthly subscriber to pending_cancellation with accessUntil = paidAt + 1 month', () => {
    const doc: GumroadUserDoc = {
      email: 'lunar@example.com',
      status: 'paid',
      gumroadSaleId: 'sale-mon-1',
      gumroadProduct: 'student-plus-lunar',
      gumroadSubscriptionId: 'sub-gum-1',
      paidAt: fakeTimestamp('2026-04-10T12:30:00Z'),
    };

    const plan = planGumroadUserMigration(doc);
    expect(plan).not.toBeNull();
    expect(plan?.set.billing).toBe('monthly');
    expect(plan?.set.status).toBe('pending_cancellation');
    expect(plan?.set.accessUntil).toBeInstanceOf(Date);
    expect(plan?.set.accessUntil?.toISOString()).toBe('2026-05-10T12:30:00.000Z');
    expect(plan?.deleteFields).toEqual(
      expect.arrayContaining(['gumroadSaleId', 'gumroadProduct', 'gumroadSubscriptionId']),
    );

    const after = applyPlan(doc, plan);
    expect(planGumroadUserMigration(after)).toBeNull();
  });

  it('migrates a monthly subscriber with seller-prefixed product permalink and Date paidAt', () => {
    const doc: GumroadUserDoc = {
      email: 'lunar2@example.com',
      status: 'paid',
      gumroadSaleId: 'sale-mon-2',
      gumroadProduct: 'admiterepoli/student-plus-lunar',
      gumroadSubscriptionId: 'sub-gum-2',
      paidAt: new Date('2026-05-15T08:00:00Z'),
    };

    const plan = planGumroadUserMigration(doc);
    expect(plan).not.toBeNull();
    expect(plan?.set.billing).toBe('monthly');
    expect(plan?.set.status).toBe('pending_cancellation');
    expect(plan?.set.accessUntil?.toISOString()).toBe('2026-06-15T08:00:00.000Z');
    expect(plan?.deleteFields).toEqual(
      expect.arrayContaining(['gumroadSaleId', 'gumroadProduct', 'gumroadSubscriptionId']),
    );
  });

  it('migrates a Pending-cancellation monthly subscriber: keeps pending_cancellation, sets billing and accessUntil', () => {
    const doc: GumroadUserDoc = {
      email: 'pending@example.com',
      status: 'pending_cancellation',
      gumroadSaleId: 'sale-pend-1',
      gumroadProduct: 'student-plus-lunar',
      gumroadSubscriptionId: 'sub-pend-1',
      paidAt: fakeTimestamp('2026-04-05T10:00:00Z'),
      pendingCancellationAt: '2026-05-05T10:00:00Z',
      cancelledByBuyer: true,
      cancelledDueToPaymentFailures: false,
    };

    const plan = planGumroadUserMigration(doc);
    expect(plan).not.toBeNull();
    expect(plan?.set.billing).toBe('monthly');
    expect(plan?.set.accessUntil).toBeInstanceOf(Date);
    expect(plan?.set.accessUntil?.toISOString()).toBe('2026-05-05T10:00:00.000Z');
    expect(plan?.deleteFields).toEqual(
      expect.arrayContaining(['gumroadSaleId', 'gumroadProduct', 'gumroadSubscriptionId']),
    );

    const after = applyPlan(doc, plan);
    expect(after.status).toBe('pending_cancellation');
    expect(planGumroadUserMigration(after)).toBeNull();
  });

  it('migrates a simulation buyer: maps Gumroad permalinks to offers.ts ids and keeps status free', () => {
    const doc: GumroadUserDoc = {
      email: 'sim@example.com',
      status: 'free',
      gumroadSaleId: 'sale-sim-1',
      gumroadProduct: 'admiterepoli/simulare_09_05',
      paidAt: fakeTimestamp('2026-04-01T09:00:00Z'),
      purchasedSimulations: ['admiterepoli/simulare_09_05', 'simulare-21-07', 'simulare_09_05'],
    };

    const plan = planGumroadUserMigration(doc);
    expect(plan).not.toBeNull();
    expect(plan?.set.billing).toBeUndefined();
    expect(plan?.set.status).toBeUndefined();
    expect(plan?.set.accessUntil).toBeUndefined();
    expect(plan?.set.purchasedSimulations).toEqual(['simulare_09_05', 'simulare-21-07']);
    expect(plan?.deleteFields).toEqual(expect.arrayContaining(['gumroadSaleId', 'gumroadProduct']));

    const after = applyPlan(doc, plan);
    expect(after.status).toBe('free');
    expect(after.purchasedSimulations).toEqual(['simulare_09_05', 'simulare-21-07']);
    expect(planGumroadUserMigration(after)).toBeNull();
  });

  it('migrates a Fixed-term buyer who also bought a simulation without losing either', () => {
    const accessUntil = fakeTimestamp('2027-04-05T20:59:59Z');
    const doc: GumroadUserDoc = {
      email: 'both@example.com',
      status: 'paid',
      gumroadSaleId: 'sale-both-1',
      gumroadProduct: 'student-plus-preadmitere',
      gumroadSubscriptionId: null,
      accessUntil,
      paidAt: fakeTimestamp('2026-04-01T09:00:00Z'),
      purchasedSimulations: ['admiterepoli/simulare-21-07'],
    };

    const plan = planGumroadUserMigration(doc);
    expect(plan).not.toBeNull();
    expect(plan?.set.billing).toBe('preadmitere');
    expect(plan?.set.purchasedSimulations).toEqual(['simulare-21-07']);
    expect(plan?.deleteFields).toEqual(
      expect.arrayContaining(['gumroadSaleId', 'gumroadProduct', 'gumroadSubscriptionId']),
    );
  });

  it('migrates a refunded account: keeps status free and refundedAt, grants no access, deletes gumroad* fields', () => {
    const refundedAt = fakeTimestamp('2026-04-12T15:00:00Z');
    const doc: GumroadUserDoc = {
      email: 'refunded@example.com',
      status: 'free',
      gumroadSaleId: 'sale-ref-1',
      gumroadProduct: 'student-plus-lunar',
      gumroadSubscriptionId: 'sub-ref-1',
      paidAt: fakeTimestamp('2026-04-10T10:00:00Z'),
      refundedAt,
    };

    const plan = planGumroadUserMigration(doc);
    expect(plan).not.toBeNull();
    expect(plan?.set.status).toBeUndefined();
    expect(plan?.set.accessUntil).toBeUndefined();
    expect(plan?.deleteFields).toEqual(
      expect.arrayContaining(['gumroadSaleId', 'gumroadProduct', 'gumroadSubscriptionId']),
    );
    expect(plan?.deleteFields).not.toContain('refundedAt');

    const after = applyPlan(doc, plan);
    expect(after.status).toBe('free');
    expect(after.refundedAt).toBe(refundedAt);
    expect(after.accessUntil).toBeUndefined();
    expect(planGumroadUserMigration(after)).toBeNull();
  });

  it('returns null (unchanged) for accounts with no Gumroad data', () => {
    const freeDoc: GumroadUserDoc = {
      email: 'free@example.com',
      status: 'free',
    };
    const stripePaidDoc: GumroadUserDoc = {
      email: 'stripe@example.com',
      status: 'paid',
      billing: 'admitere',
      stripeCustomerId: 'cus_123',
      accessUntil: fakeTimestamp('2027-07-31T20:59:59Z'),
      paidAt: fakeTimestamp('2026-04-01T10:00:00Z'),
      purchasedSimulations: ['simulare_09_05'],
    };

    expect(planGumroadUserMigration(freeDoc)).toBeNull();
    expect(planGumroadUserMigration(stripePaidDoc)).toBeNull();
  });

  it('migrates a 3-month subscriber (student-plus) as monthly with accessUntil = paidAt + 3 months', () => {
    for (const product of ['student-plus', 'admiterepoli/student-plus']) {
      const doc: GumroadUserDoc = {
        email: 'quarterly@example.com',
        status: 'paid',
        gumroadSaleId: 'sale-q-1',
        gumroadProduct: product,
        gumroadSubscriptionId: 'sub-q-1',
        paidAt: fakeTimestamp('2026-03-10T12:00:00Z'),
      };

      const plan = planGumroadUserMigration(doc);
      expect(plan).not.toBeNull();
      expect(plan?.set.billing).toBe('monthly');
      expect(plan?.set.status).toBe('pending_cancellation');
      expect(plan?.set.accessUntil?.toISOString()).toBe('2026-06-10T12:00:00.000Z');
      expect(plan?.deleteFields).toEqual(
        expect.arrayContaining(['gumroadSaleId', 'gumroadProduct', 'gumroadSubscriptionId']),
      );

      const after = applyPlan(doc, plan);
      expect(planGumroadUserMigration(after)).toBeNull();
    }
  });

  it('clamps month-end dates when computing subscription accessUntil', () => {
    const jan31Monthly = planGumroadUserMigration({
      status: 'paid',
      gumroadProduct: 'student-plus-lunar',
      gumroadSubscriptionId: 'sub-jan31',
      paidAt: new Date('2026-01-31T10:00:00Z'),
    });
    expect(jan31Monthly?.set.accessUntil?.toISOString()).toBe('2026-02-28T10:00:00.000Z');

    const nov30Quarterly = planGumroadUserMigration({
      status: 'paid',
      gumroadProduct: 'student-plus',
      gumroadSubscriptionId: 'sub-nov30',
      paidAt: new Date('2025-11-30T10:00:00Z'),
    });
    expect(nov30Quarterly?.set.accessUntil?.toISOString()).toBe('2026-02-28T10:00:00.000Z');
  });

  it('falls back to paidAt when a pending_cancellation subscriber has no valid pendingCancellationAt', () => {
    const missingDate = planGumroadUserMigration({
      status: 'pending_cancellation',
      gumroadProduct: 'student-plus-lunar',
      gumroadSubscriptionId: 'sub-pend-2',
      paidAt: fakeTimestamp('2026-04-05T10:00:00Z'),
      pendingCancellationAt: null,
    });
    expect(missingDate?.set.accessUntil?.toISOString()).toBe('2026-05-05T10:00:00.000Z');

    const invalidDate = planGumroadUserMigration({
      status: 'pending_cancellation',
      gumroadProduct: 'student-plus',
      gumroadSubscriptionId: 'sub-pend-3',
      paidAt: fakeTimestamp('2026-04-05T10:00:00Z'),
      pendingCancellationAt: 'not-a-date',
    });
    expect(invalidDate?.set.accessUntil?.toISOString()).toBe('2026-07-05T10:00:00.000Z');
  });

  it('recovers the underlying plan when a simulation purchase overwrote gumroadProduct', () => {
    const afterMonthly = planGumroadUserMigration({
      status: 'paid',
      gumroadProduct: 'admiterepoli/simulare_09_05',
      gumroadSubscriptionId: 'sub-after-sim',
      paidAt: fakeTimestamp('2026-04-01T09:00:00Z'),
      purchasedSimulations: ['admiterepoli/simulare_09_05'],
    });
    expect(afterMonthly?.set.billing).toBe('monthly');
    expect(afterMonthly?.set.status).toBe('pending_cancellation');
    expect(afterMonthly?.set.accessUntil?.toISOString()).toBe('2026-05-01T09:00:00.000Z');
    expect(afterMonthly?.set.purchasedSimulations).toEqual(['simulare_09_05']);

    const afterPreadmitere = planGumroadUserMigration({
      status: 'paid',
      gumroadProduct: 'simulare_09_05',
      gumroadSubscriptionId: null,
      accessUntil: fakeTimestamp('2027-04-05T20:59:59Z'),
      purchasedSimulations: ['simulare_09_05'],
    });
    expect(afterPreadmitere?.set.billing).toBe('preadmitere');
    expect(afterPreadmitere?.set.status).toBeUndefined();

    const afterAdmitere = planGumroadUserMigration({
      status: 'paid',
      gumroadProduct: 'simulare-21-07',
      gumroadSubscriptionId: null,
      accessUntil: fakeTimestamp('2027-07-31T20:59:59Z'),
      purchasedSimulations: ['simulare-21-07'],
    });
    expect(afterAdmitere?.set.billing).toBe('admitere');
    expect(afterAdmitere?.set.status).toBeUndefined();
  });

  it('keeps an existing Stripe billing plan and only deletes leftover legacy fields', () => {
    const doc: GumroadUserDoc = {
      status: 'paid',
      billing: 'admitere',
      stripeCustomerId: 'cus_123',
      gumroadSaleId: 'old-sale',
      gumroadProduct: 'student-plus-lunar',
      subscriptionEndedAt: '2026-01-01T00:00:00Z',
      subscriptionEndedReason: 'cancelled',
    };

    const plan = planGumroadUserMigration(doc);
    expect(plan).not.toBeNull();
    expect(plan?.set).toEqual({});
    expect(plan?.deleteFields).toEqual(
      expect.arrayContaining([
        'gumroadSaleId',
        'gumroadProduct',
        'subscriptionEndedAt',
        'subscriptionEndedReason',
      ]),
    );
  });

  it('refuses paid accounts whose access end cannot be worked out', () => {
    expect(() =>
      planGumroadUserMigration({
        status: 'paid',
        gumroadProduct: 'student-plus-lunar',
        gumroadSubscriptionId: 'sub-no-paid-at',
      }),
    ).toThrow(/paidAt/);

    expect(() =>
      planGumroadUserMigration({
        status: 'pending_cancellation',
        gumroadProduct: 'student-plus-lunar',
        gumroadSubscriptionId: 'sub-pending-no-dates',
        pendingCancellationAt: 'invalid-date',
      }),
    ).toThrow(/paidAt/);

    expect(() =>
      planGumroadUserMigration({
        status: 'paid',
        gumroadProduct: 'student-plus-preadmitere',
        gumroadSubscriptionId: null,
      }),
    ).toThrow(/accessUntil/);

    expect(() =>
      planGumroadUserMigration({
        status: 'paid',
        gumroadProduct: 'simulare_09_05',
        gumroadSaleId: 'sale-no-end',
      }),
    ).toThrow(/accessUntil/);
  });
});

describe('Gumroad removal across the codebase', () => {
  const root = resolve('.');

  it('removes api_gumroad_doc.txt, the Gumroad webhook, and its index export', () => {
    expect(existsSync(join(root, 'api_gumroad_doc.txt'))).toBe(false);
    expect(existsSync(join(root, 'functions/src/gumroad.ts'))).toBe(false);
    expect(existsSync(join(root, 'functions/src/gumroad.test.ts'))).toBe(false);

    const functionsIndex = readFileSync(join(root, 'functions/src/index.ts'), 'utf8');
    expect(functionsIndex).not.toMatch(/gumroad/i);
  });

  it('removes Gumroad and emailLower fields from shared/firestore.d.ts while keeping refundedAt', () => {
    const firestoreTypes = readFileSync(join(root, 'shared/firestore.d.ts'), 'utf8');
    for (const removedField of [
      'emailLower',
      'gumroadSaleId',
      'gumroadProduct',
      'gumroadSubscriptionId',
      'pendingCancellationAt',
      'cancelledByBuyer',
      'cancelledDueToPaymentFailures',
      'subscriptionEndedAt',
      'subscriptionEndedReason',
    ]) {
      expect(firestoreTypes).not.toMatch(new RegExp(`\\b${removedField}\\b`));
    }
    expect(firestoreTypes).toMatch(/\brefundedAt\?:/);
  });

  it('leaves gumroad references in src/, functions/src/, shared/, and scripts/ only in the migration script and legal pages', () => {
    const allowed = new Set([
      'scripts/migrate-gumroad-users.ts',
      'scripts/migrate-gumroad-users.test.ts',
      'src/pages/termeni-si-conditii.astro',
      'src/pages/politica-confidentialitate.astro',
    ]);
    const dirs = ['src', 'functions/src', 'shared', 'scripts'];
    const unexpected: string[] = [];

    for (const dir of dirs) {
      for (const file of listFiles(join(root, dir))) {
        const rel = relative(root, file).replace(/\\/g, '/');
        if (allowed.has(rel)) continue;
        const content = readFileSync(file, 'utf8');
        if (/gumroad/i.test(content)) {
          unexpected.push(rel);
        }
      }
    }

    expect(unexpected).toEqual([]);
  });
});
