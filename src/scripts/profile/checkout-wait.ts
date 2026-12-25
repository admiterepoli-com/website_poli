import type { UserDoc } from '../../types/firestore';

export const CHECKOUT_WAIT_TIMEOUT_MS = 20_000;

export interface WaitForCheckoutOptions<Timestamp = unknown> {
  subscribe: (onData: (userData: UserDoc<Timestamp>) => void) => () => void;
  onPaid: (userData: UserDoc<Timestamp>) => void;
  onTimeout: (lastUserData: UserDoc<Timestamp>) => void;
  timeoutMs?: number;
}

export function waitForCheckoutCompletion<Timestamp = unknown>(
  options: WaitForCheckoutOptions<Timestamp>,
): () => void {
  void options;
  throw new Error('not implemented');
}
