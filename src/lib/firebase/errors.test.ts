import { describe, expect, it } from 'vitest';

import { checkoutErrorMessage, errorInfo, simulationCheckoutErrorMessage } from './errors';

describe('checkout error messages', () => {
  it('says what the buyer already has on failed-precondition', () => {
    const error = { code: 'functions/failed-precondition' };
    expect(checkoutErrorMessage(error)).toBe('Ai deja un plan Student Plus activ.');
    expect(simulationCheckoutErrorMessage(error)).toBe(
      'Ai deja acces la această simulare. Reîncarcă pagina.',
    );
  });

  it.each([{ code: 'functions/internal' }, new Error('network'), null])(
    'asks the buyer to try again on %o',
    (error) => {
      const retryMessage = 'Nu am putut deschide pagina de plată. Încearcă din nou.';
      expect(checkoutErrorMessage(error)).toBe(retryMessage);
      expect(simulationCheckoutErrorMessage(error)).toBe(retryMessage);
    },
  );
});

describe('errorInfo', () => {
  it('reads a string code and the message', () => {
    const e = Object.assign(new Error('nope'), { code: 'auth/popup-closed-by-user' });
    expect(errorInfo(e)).toEqual({ code: 'auth/popup-closed-by-user', message: 'nope' });
  });

  it('treats a non-string code as absent', () => {
    expect(errorInfo({ code: 42, message: 'x' })).toEqual({ code: undefined, message: 'x' });
  });

  it('returns nothing for values that are not objects', () => {
    expect(errorInfo('boom')).toEqual({ code: undefined, message: undefined });
    expect(errorInfo(null)).toEqual({ code: undefined, message: undefined });
  });
});
