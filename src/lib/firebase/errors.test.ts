import { describe, expect, it } from 'vitest';

import { checkoutErrorMessage, errorInfo } from './errors';

describe('checkoutErrorMessage', () => {
  it('explains that Student Plus is already active on failed-precondition', () => {
    expect(checkoutErrorMessage({ code: 'functions/failed-precondition' })).toBe(
      'Ai deja un plan Student Plus activ.',
    );
  });

  it('returns the generic retry message for any other error', () => {
    expect(checkoutErrorMessage({ code: 'functions/internal' })).toBe(
      'Nu am putut deschide pagina de plată. Încearcă din nou.',
    );
    expect(checkoutErrorMessage(new Error('network'))).toBe(
      'Nu am putut deschide pagina de plată. Încearcă din nou.',
    );
    expect(checkoutErrorMessage(null)).toBe('Nu am putut deschide pagina de plată. Încearcă din nou.');
  });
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
