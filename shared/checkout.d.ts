import type { BillingId } from './firestore.js';

/** Stripe lookup key of each billing option's price (docs/adr/0003-prices-by-lookup-key.md). */
export interface StudentPlusLookupKeys {
  monthly: 'student_plus_monthly';
  preadmitere: 'student_plus_preadmitere';
  admitere: 'student_plus_admitere';
}

export type CheckoutSessionInput =
  { billing: BillingId; cancelPath?: string } | { simulationId: string; cancelPath?: string };

export interface CheckoutSessionResult {
  url: string;
}

export interface PortalSessionResult {
  url: string;
}
