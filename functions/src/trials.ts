// Scheduled jobs that downgrade users to "free".
//
// Ported from the legacy functions/index.js. The schedules, the queries, the
// Firestore writes and the log lines are the same as before; only the types are new.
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

export async function runExpireUsers(db: ExpiryFirestore, now: Timestamp = Timestamp.now()): Promise<number> {
  void db;
  void now;
  throw new Error('not implemented');
}

/** Firestore batches accept at most 500 operations. */
const BATCH_LIMIT = 500;

// Expirare planuri fixe (preadmitere / admitere): zilnic la 00:10 ora României,
// retrogradează la "free" userii plătiţi al căror accessUntil a trecut.
// Interogare doar pe accessUntil (index single-field automat), filtrare status în cod,
// ca să nu fie nevoie de index compus.
export const expireFixedTermUsers = onSchedule(
  { schedule: '10 0 * * *', timeZone: 'Europe/Bucharest' },
  async () => {
    const db = siteFirestore();
    const now = Timestamp.now();
    const snap = await db.collection('users').where('accessUntil', '<=', now).get();

    const expired = snap.docs.filter((d) => d.get('status') === 'paid' && d.get('billing') !== 'monthly');
    if (expired.length === 0) {
      console.log('[expireFixedTermUsers] Niciun plan fix de expirat.');
      return;
    }

    // Batch-urile Firestore au limită de 500 de operaţii.
    for (let i = 0; i < expired.length; i += BATCH_LIMIT) {
      const batch = db.batch();
      expired.slice(i, i + BATCH_LIMIT).forEach((d) => {
        const update: UserUpdate = {
          status: 'free',
          accessExpiredAt: FieldValue.serverTimestamp(),
        };
        batch.update(d.ref, update);
      });
      await batch.commit();
    }
    console.log(`[expireFixedTermUsers] ${expired.length} useri retrogradaţi la free`);
  },
);
