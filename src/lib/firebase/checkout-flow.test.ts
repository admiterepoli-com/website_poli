import { describe, expect, it, vi } from 'vitest';

import { BILLING_IDS } from '../../data/offers';
import { type CheckoutFlowDeps, runCheckoutFlow } from './checkout-flow';

const CHECKOUT_URL = 'https://checkout.stripe.com/c/pay/cs_test_123';

function makeDeps({
  isSignedIn = true,
  createSession = async () => ({ url: CHECKOUT_URL }),
}: { isSignedIn?: boolean; createSession?: CheckoutFlowDeps['createSession'] } = {}) {
  return {
    isSignedIn: () => isSignedIn,
    openSignIn: vi.fn<CheckoutFlowDeps['openSignIn']>(),
    getCancelPath: () => '/profil?tab=plan',
    createSession: vi.fn(createSession),
    redirect: vi.fn<CheckoutFlowDeps['redirect']>(),
    onError: vi.fn<CheckoutFlowDeps['onError']>(),
  };
}

describe('runCheckoutFlow', () => {
  it('opens sign-in and does not start checkout when the visitor is signed out', async () => {
    const deps = makeDeps({ isSignedIn: false });

    expect(await runCheckoutFlow('monthly', deps)).toBe('signed-out');
    expect(deps.openSignIn).toHaveBeenCalledTimes(1);
    expect(deps.createSession).not.toHaveBeenCalled();
    expect(deps.redirect).not.toHaveBeenCalled();
    expect(deps.onError).not.toHaveBeenCalled();
  });

  it.each(BILLING_IDS)('sends the buyer of %s to Checkout, with the way back', async (billing) => {
    const deps = makeDeps();

    expect(await runCheckoutFlow(billing, deps)).toBe('redirected');
    expect(deps.createSession.mock.calls).toEqual([[{ billing, cancelPath: '/profil?tab=plan' }]]);
    expect(deps.redirect.mock.calls).toEqual([[CHECKOUT_URL]]);
    expect(deps.openSignIn).not.toHaveBeenCalled();
    expect(deps.onError).not.toHaveBeenCalled();
  });

  it.each([
    { error: { code: 'functions/failed-precondition' }, message: 'Ai deja un plan Student Plus activ.' },
    {
      error: new Error('network down'),
      message: 'Nu am putut deschide pagina de plată. Încearcă din nou.',
    },
  ])('shows "$message" and stays on the page', async ({ error, message }) => {
    const deps = makeDeps({ createSession: () => Promise.reject(error) });

    expect(await runCheckoutFlow('admitere', deps)).toBe('error');
    expect(deps.onError.mock.calls).toEqual([[message]]);
    expect(deps.redirect).not.toHaveBeenCalled();
    expect(deps.openSignIn).not.toHaveBeenCalled();
  });
});
