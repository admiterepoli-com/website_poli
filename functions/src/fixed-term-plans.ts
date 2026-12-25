import type { StudentPlusLookupKeys } from '../../shared/checkout.js';
import type { FixedTermBillingId } from '../../shared/firestore.js';

/** Last moment of access of each Fixed-term plan, 23:59:59 Bucharest time. */
export const FIXED_TERM_ACCESS_ENDS = {
  preadmitere: new Date('2027-04-05T23:59:59+03:00'),
  admitere: new Date('2027-07-31T23:59:59+03:00'),
} as const satisfies Record<FixedTermBillingId, Date>;

export const FIXED_TERM_LOOKUP_KEYS = {
  preadmitere: 'student_plus_preadmitere',
  admitere: 'student_plus_admitere',
} as const satisfies Pick<StudentPlusLookupKeys, FixedTermBillingId>;

export function isFixedTermBilling(value: unknown): value is FixedTermBillingId {
  return typeof value === 'string' && Object.hasOwn(FIXED_TERM_ACCESS_ENDS, value);
}
