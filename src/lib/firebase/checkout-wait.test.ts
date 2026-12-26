import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { UserDoc } from '../../types/firestore';
import { CHECKOUT_WAIT_TIMEOUT_MS, waitForCheckoutCompletion } from './checkout-wait';

type WaitOptions = Parameters<typeof waitForCheckoutCompletion>[0];

function startWaiting({
  firstSnapshot,
  isPurchased,
}: { firstSnapshot?: UserDoc; isPurchased?: NonNullable<WaitOptions['isPurchased']> } = {}) {
  const listeners: Array<(data: UserDoc) => void> = [];
  const unsubscribe = vi.fn();
  const onPaid = vi.fn();
  const onTimeout = vi.fn();
  const cancel = waitForCheckoutCompletion({
    subscribe: (onData) => {
      listeners.push(onData);
      if (firstSnapshot) onData(firstSnapshot);
      return unsubscribe;
    },
    ...(isPurchased && { isPurchased }),
    onPaid,
    onTimeout,
  });
  const emit = (data: UserDoc): void => listeners.forEach((listener) => listener(data));
  return { emit, cancel, unsubscribe, onPaid, onTimeout };
}

describe('waitForCheckoutCompletion', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each<UserDoc>([
    { status: 'paid', billing: 'preadmitere' },
    { status: 'pending_cancellation', billing: 'monthly' },
  ])('finishes at once when the first snapshot is $status', (firstSnapshot) => {
    const { unsubscribe, onPaid, onTimeout } = startWaiting({ firstSnapshot });

    vi.advanceTimersByTime(CHECKOUT_WAIT_TIMEOUT_MS);
    expect(onPaid.mock.calls).toEqual([[firstSnapshot]]);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(onTimeout).not.toHaveBeenCalled();
  });

  const ownsTestSimulation = (data: UserDoc): boolean =>
    data.purchasedSimulations?.includes('simulation_test') ?? false;
  it.each<{ name: string; before: UserDoc; after: UserDoc; isPurchased?: typeof ownsTestSimulation }>([
    { name: 'a plan', before: { status: 'free' }, after: { status: 'paid', billing: 'admitere' } },
    {
      name: 'a simulation',
      before: { status: 'free', purchasedSimulations: ['simulare_09_05'] },
      after: { status: 'free', purchasedSimulations: ['simulare_09_05', 'simulation_test'] },
      isPurchased: ownsTestSimulation,
    },
  ])('waits until $name arrives, then stops', ({ before, after, isPurchased }) => {
    const { emit, unsubscribe, onPaid, onTimeout } = startWaiting(isPurchased && { isPurchased });

    emit(before);
    expect(onPaid).not.toHaveBeenCalled();
    expect(unsubscribe).not.toHaveBeenCalled();

    emit(after);
    vi.advanceTimersByTime(CHECKOUT_WAIT_TIMEOUT_MS);
    expect(onPaid.mock.calls).toEqual([[after]]);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(onTimeout).not.toHaveBeenCalled();
  });

  it('gives up after 20 seconds with the last document, and ignores later updates', () => {
    const { emit, unsubscribe, onPaid, onTimeout } = startWaiting();
    emit({ status: 'free', email: 'elev@example.com' });

    vi.advanceTimersByTime(19_999);
    expect(onTimeout).not.toHaveBeenCalled();
    expect(unsubscribe).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(onTimeout.mock.calls).toEqual([[{ status: 'free', email: 'elev@example.com' }]]);
    expect(unsubscribe).toHaveBeenCalledTimes(1);

    emit({ status: 'paid', billing: 'preadmitere' });
    expect(onPaid).not.toHaveBeenCalled();
  });

  it('gives up with an empty document when no snapshot arrives', () => {
    const { unsubscribe, onTimeout } = startWaiting();

    vi.advanceTimersByTime(CHECKOUT_WAIT_TIMEOUT_MS);
    expect(onTimeout.mock.calls).toEqual([[{}]]);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('stops watching when cancelled', () => {
    const { cancel, unsubscribe, onPaid, onTimeout } = startWaiting();

    cancel();
    vi.advanceTimersByTime(CHECKOUT_WAIT_TIMEOUT_MS);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(onTimeout).not.toHaveBeenCalled();
    expect(onPaid).not.toHaveBeenCalled();
  });
});
