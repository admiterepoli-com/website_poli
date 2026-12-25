import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { FieldValue, Timestamp } from 'firebase-admin/firestore';

import {
  runExpireUsers,
  type ExpiryFirestore,
  type ExpiryUserDocSnapshot,
  type ExpiryWriteBatch,
  type UserUpdate,
} from './trials.js';

interface FakeUserRecord {
  status?: string;
  billing?: string;
  stripeSubscriptionId?: string;
  accessUntil?: Timestamp;
}

class FakeExpiryFirestore implements ExpiryFirestore {
  readonly queries: Array<{ field: string; op: string; value: Timestamp }> = [];
  readonly committedBatches: Array<Array<{ uid: string; data: UserUpdate }>> = [];
  private readonly users: Map<string, FakeUserRecord>;

  constructor(users: Record<string, FakeUserRecord>) {
    this.users = new Map(Object.entries(users));
  }

  collection(path: 'users') {
    assert.equal(path, 'users');
    return {
      where: (field: 'accessUntil', op: '<=', value: Timestamp) => {
        this.queries.push({ field, op, value });
        return {
          get: async () => {
            const docs: ExpiryUserDocSnapshot[] = [];
            for (const [uid, data] of this.users.entries()) {
              if (data.accessUntil && data.accessUntil.toMillis() <= value.toMillis()) {
                docs.push({
                  id: uid,
                  ref: { uid },
                  get: (key: string) => (data as Record<string, unknown>)[key],
                });
              }
            }
            return { docs };
          },
        };
      },
    };
  }

  batch(): ExpiryWriteBatch {
    const ops: Array<{ uid: string; data: UserUpdate }> = [];
    return {
      update: (ref: unknown, data: UserUpdate) => {
        const uid = (ref as { uid: string }).uid;
        ops.push({ uid, data });
      },
      commit: async () => {
        this.committedBatches.push(ops);
      },
    };
  }

  allUpdatedUids(): string[] {
    return this.committedBatches.flatMap((batch) => batch.map((op) => op.uid));
  }
}

const NOW = Timestamp.fromDate(new Date('2026-06-01T00:10:00Z'));
const PAST = Timestamp.fromDate(new Date('2026-05-31T23:59:59Z'));
const FUTURE = Timestamp.fromDate(new Date('2026-07-31T20:59:59Z'));

describe('runExpireUsers', () => {
  it('expires Fixed-term paid accounts and migrated Gumroad monthly accounts, while skipping Stripe Lunar accounts', async () => {
    const db = new FakeExpiryFirestore({
      'fixed-preadmitere': {
        status: 'paid',
        billing: 'preadmitere',
        accessUntil: PAST,
      },
      'fixed-admitere-with-old-sub': {
        status: 'paid',
        billing: 'admitere',
        stripeSubscriptionId: 'sub_old_cancelled',
        accessUntil: PAST,
      },
      'migrated-monthly-pending': {
        status: 'pending_cancellation',
        billing: 'monthly',
        accessUntil: PAST,
      },
      'stripe-lunar-active': {
        status: 'paid',
        billing: 'monthly',
        stripeSubscriptionId: 'sub_stripe_live_1',
        accessUntil: PAST,
      },
      'stripe-lunar-pending': {
        status: 'pending_cancellation',
        billing: 'monthly',
        stripeSubscriptionId: 'sub_stripe_live_2',
        accessUntil: PAST,
      },
      'already-free': {
        status: 'free',
        billing: 'preadmitere',
        accessUntil: PAST,
      },
      'legacy-trial': {
        status: 'trial',
        accessUntil: PAST,
      },
      'future-fixed-term': {
        status: 'paid',
        billing: 'admitere',
        accessUntil: FUTURE,
      },
      'future-migrated-monthly': {
        status: 'pending_cancellation',
        billing: 'monthly',
        accessUntil: FUTURE,
      },
    });

    const expiredCount = await runExpireUsers(db, NOW);

    assert.equal(db.queries.length, 1);
    assert.deepEqual(db.queries[0], { field: 'accessUntil', op: '<=', value: NOW });
    assert.equal(expiredCount, 3);
    assert.deepEqual(db.allUpdatedUids().sort(), [
      'fixed-admitere-with-old-sub',
      'fixed-preadmitere',
      'migrated-monthly-pending',
    ]);
    assert.equal(db.committedBatches.length, 1);
    for (const op of db.committedBatches[0] ?? []) {
      assert.deepEqual(op.data, {
        status: 'free',
        accessExpiredAt: FieldValue.serverTimestamp(),
      });
    }
  });

  it('commits no batch and returns 0 when no accounts qualify to expire', async () => {
    const db = new FakeExpiryFirestore({
      'stripe-lunar-active': {
        status: 'paid',
        billing: 'monthly',
        stripeSubscriptionId: 'sub_active',
        accessUntil: PAST,
      },
      'future-fixed': {
        status: 'paid',
        billing: 'preadmitere',
        accessUntil: FUTURE,
      },
    });

    const expiredCount = await runExpireUsers(db, NOW);

    assert.equal(expiredCount, 0);
    assert.equal(db.committedBatches.length, 0);
  });

  it('splits writes into batches of at most 500 operations', async () => {
    const users: Record<string, FakeUserRecord> = {};
    for (let i = 0; i < 501; i++) {
      users[`user-${i}`] = {
        status: 'pending_cancellation',
        billing: 'monthly',
        accessUntil: PAST,
      };
    }
    const db = new FakeExpiryFirestore(users);

    const expiredCount = await runExpireUsers(db, NOW);

    assert.equal(expiredCount, 501);
    assert.equal(db.committedBatches.length, 2);
    assert.equal(db.committedBatches[0]?.length, 500);
    assert.equal(db.committedBatches[1]?.length, 1);
  });
});
