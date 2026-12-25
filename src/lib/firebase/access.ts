/**
 * Access rules for the paid simulations, extracted from `legacy/firebase-auth.js`.
 *
 * Pure functions: no Firebase import, no DOM. They decide from the `users/{uid}` document that the
 * caller has already read.
 */
import { PAID_STATUSES, type UserDoc } from '../../types/firestore';

/** Statuses that unlock all premium content, as plain strings so any stored value can be looked up. */
const paidStatuses: readonly string[] = PAID_STATUSES;

/** Whether the account has Student Plus now: Paid, or Pending cancellation. */
export function hasStudentPlus(data: Pick<UserDoc, 'status'>): boolean {
  return data.status === 'paid' || data.status === 'pending_cancellation';
}

/**
 * Whether the account may open the simulation `simId` (a Gumroad product permalink).
 *
 * - A paid status (`paid`, `pending_cancellation`, `trial`) unlocks everything.
 * - Otherwise the simulation must be listed in `purchasedSimulations`.
 *
 * As in the legacy code, `accessUntil` is not consulted here: when a fixed-term plan ends, the Cloud
 * Functions move the account back to `free`, and that status is what closes the access.
 */
export function hasSimulationAccess(data: UserDoc | null | undefined, simId?: string | null): boolean {
  const status: string = data?.status || 'free';
  if (paidStatuses.includes(status)) return true;
  const purchased: unknown = data?.purchasedSimulations;
  return !!simId && Array.isArray(purchased) && purchased.includes(simId);
}
