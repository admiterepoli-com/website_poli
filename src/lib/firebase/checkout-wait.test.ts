import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { UserDoc } from '../../types/firestore';
import { CHECKOUT_WAIT_TIMEOUT_MS, waitForCheckoutCompletion } from './checkout-wait';

describe('waitForCheckoutCompletion', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('uses a 20 second default timeout', () => {
    expect(CHECKOUT_WAIT_TIMEOUT_MS).toBe(20_000);
  });

  it('calls onPaid immediately and unsubscribes when the first snapshot is already Paid', () => {
    const unsubscribe = vi.fn();
    const onPaid = vi.fn();
    const onTimeout = vi.fn();

    waitForCheckoutCompletion({
      subscribe: (onData) => {
        onData({ status: 'paid', billing: 'preadmitere' });
        return unsubscribe;
      },
      onPaid,
      onTimeout,
    });

    expect(onPaid).toHaveBeenCalledTimes(1);
    expect(onPaid).toHaveBeenCalledWith({ status: 'paid', billing: 'preadmitere' });
    expect(unsubscribe).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(CHECKOUT_WAIT_TIMEOUT_MS + 1000);
    expect(onTimeout).not.toHaveBeenCalled();
  });

  it('waits through Free snapshots and calls onPaid as soon as the account becomes Paid', () => {
    let listener: ((data: UserDoc) => void) | undefined;
    const emit = (data: UserDoc): void => {
      listener?.(data);
    };
    const unsubscribe = vi.fn();
    const onPaid = vi.fn();
    const onTimeout = vi.fn();

    waitForCheckoutCompletion({
      subscribe: (onData) => {
        listener = onData;
        return unsubscribe;
      },
      onPaid,
      onTimeout,
    });

    emit({ status: 'free' });
    expect(onPaid).not.toHaveBeenCalled();
    expect(unsubscribe).not.toHaveBeenCalled();

    vi.advanceTimersByTime(3_000);
    emit({ status: 'paid', billing: 'admitere' });

    expect(onPaid).toHaveBeenCalledTimes(1);
    expect(onPaid).toHaveBeenCalledWith({ status: 'paid', billing: 'admitere' });
    expect(unsubscribe).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(CHECKOUT_WAIT_TIMEOUT_MS);
    expect(onTimeout).not.toHaveBeenCalled();
  });

  it('treats pending_cancellation as Paid', () => {
    const unsubscribe = vi.fn();
    const onPaid = vi.fn();
    const onTimeout = vi.fn();

    waitForCheckoutCompletion({
      subscribe: (onData) => {
        onData({ status: 'pending_cancellation', billing: 'monthly' });
        return unsubscribe;
      },
      onPaid,
      onTimeout,
    });

    expect(onPaid).toHaveBeenCalledTimes(1);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(onTimeout).not.toHaveBeenCalled();
  });

  it('calls onTimeout after 20 seconds when the account remains Free, and ignores later updates', () => {
    let listener: ((data: UserDoc) => void) | undefined;
    const emit = (data: UserDoc): void => {
      listener?.(data);
    };
    const unsubscribe = vi.fn();
    const onPaid = vi.fn();
    const onTimeout = vi.fn();

    waitForCheckoutCompletion({
      subscribe: (onData) => {
        listener = onData;
        return unsubscribe;
      },
      onPaid,
      onTimeout,
    });

    emit({ status: 'free', email: 'elev@example.com' });

    vi.advanceTimersByTime(19_999);
    expect(onTimeout).not.toHaveBeenCalled();
    expect(unsubscribe).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(onTimeout).toHaveBeenCalledTimes(1);
    expect(onTimeout).toHaveBeenCalledWith({ status: 'free', email: 'elev@example.com' });
    expect(unsubscribe).toHaveBeenCalledTimes(1);

    emit({ status: 'paid', billing: 'preadmitere' });
    expect(onPaid).not.toHaveBeenCalled();
  });

  it('calls onTimeout with an empty document if no snapshot arrives within 20 seconds', () => {
    const unsubscribe = vi.fn();
    const onPaid = vi.fn();
    const onTimeout = vi.fn();

    waitForCheckoutCompletion({
      subscribe: () => unsubscribe,
      onPaid,
      onTimeout,
    });

    vi.advanceTimersByTime(CHECKOUT_WAIT_TIMEOUT_MS);
    expect(onTimeout).toHaveBeenCalledTimes(1);
    expect(onTimeout).toHaveBeenCalledWith({});
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(onPaid).not.toHaveBeenCalled();
  });

  it('stops watching and cancels the timer when the returned cancel function is called', () => {
    const unsubscribe = vi.fn();
    const onPaid = vi.fn();
    const onTimeout = vi.fn();

    const cancel = waitForCheckoutCompletion({
      subscribe: () => unsubscribe,
      onPaid,
      onTimeout,
    });

    cancel();
    expect(unsubscribe).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(CHECKOUT_WAIT_TIMEOUT_MS + 1000);
    expect(onTimeout).not.toHaveBeenCalled();
    expect(onPaid).not.toHaveBeenCalled();
  });

  it('supports a custom isPurchased predicate for a Free account buying a single simulation', () => {
    let listener: ((data: UserDoc) => void) | undefined;
    const unsubscribe = vi.fn();
    const onPaid = vi.fn();
    const onTimeout = vi.fn();

    waitForCheckoutCompletion({
      subscribe: (onData) => {
        listener = onData;
        return unsubscribe;
      },
      isPurchased: (data) => data.purchasedSimulations?.includes('simulation_test') ?? false,
      onPaid,
      onTimeout,
    });

    listener?.({ status: 'free', purchasedSimulations: ['simulare_09_05'] });
    expect(onPaid).not.toHaveBeenCalled();
    expect(unsubscribe).not.toHaveBeenCalled();

    const purchasedDoc: UserDoc = {
      status: 'free',
      purchasedSimulations: ['simulare_09_05', 'simulation_test'],
    };
    listener?.(purchasedDoc);

    expect(onPaid).toHaveBeenCalledTimes(1);
    expect(onPaid).toHaveBeenCalledWith(purchasedDoc);
    expect(unsubscribe).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(CHECKOUT_WAIT_TIMEOUT_MS);
    expect(onTimeout).not.toHaveBeenCalled();
  });
});
