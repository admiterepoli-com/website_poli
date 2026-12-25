import { describe, expect, it, vi } from 'vitest';

import { BILLING_IDS } from '../../data/offers';
import { type CheckoutFlowDeps, runCheckoutFlow } from './checkout-flow';

function makeDeps(overrides: Partial<CheckoutFlowDeps> = {}): {
  deps: CheckoutFlowDeps;
  isSignedIn: ReturnType<typeof vi.fn<CheckoutFlowDeps['isSignedIn']>>;
  openSignIn: ReturnType<typeof vi.fn<CheckoutFlowDeps['openSignIn']>>;
  getCancelPath: ReturnType<typeof vi.fn<CheckoutFlowDeps['getCancelPath']>>;
  createSession: ReturnType<typeof vi.fn<CheckoutFlowDeps['createSession']>>;
  redirect: ReturnType<typeof vi.fn<CheckoutFlowDeps['redirect']>>;
  onError: ReturnType<typeof vi.fn<CheckoutFlowDeps['onError']>>;
} {
  const isSignedIn = vi.fn<CheckoutFlowDeps['isSignedIn']>(() => true);
  const openSignIn = vi.fn<CheckoutFlowDeps['openSignIn']>();
  const getCancelPath = vi.fn<CheckoutFlowDeps['getCancelPath']>(() => '/exercitii-video');
  const createSession = vi.fn<CheckoutFlowDeps['createSession']>(async () => ({
    url: 'https://checkout.stripe.com/c/pay/cs_test_123',
  }));
  const redirect = vi.fn<CheckoutFlowDeps['redirect']>();
  const onError = vi.fn<CheckoutFlowDeps['onError']>();

  const deps: CheckoutFlowDeps = {
    isSignedIn,
    openSignIn,
    getCancelPath,
    createSession,
    redirect,
    onError,
    ...overrides,
  };

  return { deps, isSignedIn, openSignIn, getCancelPath, createSession, redirect, onError };
}

describe('runCheckoutFlow', () => {
  it('opens sign-in and does not start checkout when the visitor is signed out', async () => {
    const { deps, openSignIn, createSession, redirect, onError } = makeDeps({
      isSignedIn: () => false,
    });

    const outcome = await runCheckoutFlow('monthly', deps);

    expect(outcome).toBe('signed-out');
    expect(openSignIn).toHaveBeenCalledTimes(1);
    expect(createSession).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it.each(BILLING_IDS)(
    'creates a checkout session for %s with the current cancelPath and redirects',
    async (billing) => {
      const checkoutUrl = `https://checkout.stripe.com/c/pay/cs_test_${billing}`;
      const createSession = vi.fn<CheckoutFlowDeps['createSession']>(async () => ({ url: checkoutUrl }));
      const { deps, openSignIn, redirect, onError } = makeDeps({
        getCancelPath: () => '/profil?tab=plan',
        createSession,
      });

      const outcome = await runCheckoutFlow(billing, deps);

      expect(outcome).toBe('redirected');
      expect(createSession).toHaveBeenCalledTimes(1);
      expect(createSession).toHaveBeenCalledWith({
        billing,
        cancelPath: '/profil?tab=plan',
      });
      expect(redirect).toHaveBeenCalledTimes(1);
      expect(redirect).toHaveBeenCalledWith(checkoutUrl);
      expect(openSignIn).not.toHaveBeenCalled();
      expect(onError).not.toHaveBeenCalled();
    },
  );

  it('reports the already-active message on failed-precondition without redirecting', async () => {
    const { deps, openSignIn, redirect, onError } = makeDeps({
      createSession: async () => {
        throw { code: 'functions/failed-precondition', message: 'already paid' };
      },
    });

    const outcome = await runCheckoutFlow('preadmitere', deps);

    expect(outcome).toBe('error');
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith('Ai deja un plan Student Plus activ.');
    expect(redirect).not.toHaveBeenCalled();
    expect(openSignIn).not.toHaveBeenCalled();
  });

  it('reports the generic retry message on unexpected errors without redirecting', async () => {
    const { deps, openSignIn, redirect, onError } = makeDeps({
      createSession: async () => {
        throw new Error('network down');
      },
    });

    const outcome = await runCheckoutFlow('admitere', deps);

    expect(outcome).toBe('error');
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith('Nu am putut deschide pagina de plată. Încearcă din nou.');
    expect(redirect).not.toHaveBeenCalled();
    expect(openSignIn).not.toHaveBeenCalled();
  });
});
