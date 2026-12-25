import { hasStudentPlus } from '../../lib/firebase/access';
import type { UserDoc } from '../../types/firestore';

export const CHECKOUT_WAIT_TIMEOUT_MS = 20_000;

export interface WaitForCheckoutOptions<Timestamp = unknown> {
  subscribe: (onData: (userData: UserDoc<Timestamp>) => void) => () => void;
  isPurchased?: (userData: UserDoc<Timestamp>) => boolean;
  onPaid: (userData: UserDoc<Timestamp>) => void;
  onTimeout: (lastUserData: UserDoc<Timestamp>) => void;
  timeoutMs?: number;
}

export function waitForCheckoutCompletion<Timestamp = unknown>({
  subscribe,
  isPurchased = hasStudentPlus,
  onPaid,
  onTimeout,
  timeoutMs = CHECKOUT_WAIT_TIMEOUT_MS,
}: WaitForCheckoutOptions<Timestamp>): () => void {
  let isDone = false;
  let lastUserData: UserDoc<Timestamp> = {};
  let unsubscribe: (() => void) | undefined;

  function stop(): void {
    isDone = true;
    clearTimeout(timer);
    unsubscribe?.();
    unsubscribe = undefined;
  }

  const timer = setTimeout(() => {
    stop();
    onTimeout(lastUserData);
  }, timeoutMs);

  const unsubscribeFromSource = subscribe((userData) => {
    if (isDone) return;
    lastUserData = userData;
    if (!isPurchased(userData)) return;
    stop();
    onPaid(userData);
  });
  if (isDone) unsubscribeFromSource();
  else unsubscribe = unsubscribeFromSource;

  return stop;
}
