// Scheduled job that moves accounts to "free" after their access end.
import { FieldValue, Timestamp, type UpdateData } from 'firebase-admin/firestore';
import { onSchedule } from 'firebase-functions/v2/scheduler';

import type { UserDoc } from '../../shared/firestore.js';
import { siteFirestore } from './firebase.js';

/** An update to users/{uid}, as the admin SDK writes it. */
export type UserUpdate = UpdateData<UserDoc<Timestamp>>;

export interface ExpiryUserDocSnapshot {
  readonly id: string;
  readonly ref: unknown;
  get(field: string): unknown;
}

export interface ExpiryWriteBatch {
  update(ref: unknown, data: UserUpdate): unknown;
  commit(): Promise<unknown>;
}

export interface ExpiryFirestore {
  collection(path: 'users'): {
    where(
      field: 'accessUntil',
      op: '<=',
      value: Timestamp,
    ): {
      get(): Promise<{ readonly docs: readonly ExpiryUserDocSnapshot[] }>;
    };
  };
  batch(): ExpiryWriteBatch;
}

/** Firestore batches accept at most 500 operations. */
const BATCH_LIMIT = 500;

function hasStudentPlus(user: ExpiryUserDocSnapshot): boolean {
  const status = user.get('status');
  return status === 'paid' || status === 'pending_cancellation';
}

/** Stripe ends these accounts itself, with `customer.subscription.deleted`. */
function isStripeSubscription(user: ExpiryUserDocSnapshot): boolean {
  return user.get('billing') === 'monthly' && Boolean(user.get('stripeSubscriptionId'));
}

export async function runExpireUsers(db: ExpiryFirestore, now: Timestamp = Timestamp.now()): Promise<number> {
  // Filtering in code keeps the query on one field, so it needs no composite index.
  const { docs } = await db.collection('users').where('accessUntil', '<=', now).get();
  const expired = docs.filter((user) => hasStudentPlus(user) && !isStripeSubscription(user));

  for (let i = 0; i < expired.length; i += BATCH_LIMIT) {
    const batch = db.batch();
    for (const user of expired.slice(i, i + BATCH_LIMIT)) {
      batch.update(user.ref, { status: 'free', accessExpiredAt: FieldValue.serverTimestamp() });
    }
    await batch.commit();
  }
  return expired.length;
}

export const expireFixedTermUsers = onSchedule(
  { schedule: '10 0 * * *', timeZone: 'Europe/Bucharest' },
  async () => {
    const expiredCount = await runExpireUsers(siteFirestore());
    console.log(`[expireFixedTermUsers] ${expiredCount} useri retrogradaţi la free`);
  },
);
