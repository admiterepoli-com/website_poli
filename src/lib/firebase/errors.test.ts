import { describe, expect, it } from 'vitest';

import { errorInfo } from './errors';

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
