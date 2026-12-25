import type { BillingId } from '../src/types/firestore.ts';

/** Shape of a `users/{uid}` document read from Firestore during Gumroad migration. */
export interface GumroadUserDoc {
  status?: string;
  billing?: BillingId;
  paidAt?: Date | { toDate(): Date } | null;
  accessUntil?: Date | { toDate(): Date } | null;
  purchasedSimulations?: string[];
  refundedAt?: Date | { toDate(): Date } | null;
  stripeCustomerId?: string;
  stripeSubscriptionId?: string;
  gumroadSaleId?: string | null;
  gumroadProduct?: string | null;
  gumroadSubscriptionId?: string | null;
  pendingCancellationAt?: string | null;
  cancelledByBuyer?: boolean;
  cancelledDueToPaymentFailures?: boolean;
  subscriptionEndedAt?: string;
  subscriptionEndedReason?: string | null;
  [key: string]: unknown;
}

/** Planned Firestore update for a single migrated `users/{uid}` document. */
export interface UserMigrationPlan {
  /** Fields to set on `users/{uid}`. */
  set: {
    billing?: BillingId;
    status?: 'pending_cancellation';
    accessUntil?: Date;
    purchasedSimulations?: string[];
  };
  /** Legacy field names to delete from `users/{uid}`. */
  deleteFields: string[];
}

/**
 * Maps a single Gumroad-era `users/{uid}` document to its Stripe-era fields and deleted legacy
 * fields, or returns `null` when the document carries no Gumroad data.
 */
export function planGumroadUserMigration(doc: GumroadUserDoc): UserMigrationPlan | null {
  void doc;
  throw new Error('not implemented');
}
