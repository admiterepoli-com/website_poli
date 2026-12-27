import type { FixedTermBillingId } from '../../shared/firestore.js';

export const FIXED_TERM_ACCESS_ENDS = {
  preadmitere: new Date('2027-04-05T23:59:59+03:00'),
  admitere: new Date('2027-07-31T23:59:59+03:00'),
} as const satisfies Record<FixedTermBillingId, Date>;

export function isFixedTermBilling(value: unknown): value is FixedTermBillingId {
  return typeof value === 'string' && Object.hasOwn(FIXED_TERM_ACCESS_ENDS, value);
}
