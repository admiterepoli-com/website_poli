import { afterEach, describe, expect, it, vi } from 'vitest';

const getDocMock = vi.fn();
vi.mock('./app', () => ({ db: {} }));
vi.mock('firebase/firestore', () => ({ doc: vi.fn(), getDoc: getDocMock }));

import { PAID_SIMULATION_OFFERS } from '../../data/offers';
import { takeCheckoutReturn } from './simulation-checkout';

const { decideSimulariLockAction } = await import('./simulari-lock');
const { applyExamGate, decideExamGateBuyAction, stopGateCountdown } = await import('./exam-gate');

describe('buy button of a locked simulation', () => {
  it.each([
    { price: null, lock: 'upgrade', gate: 'student-plus' },
    { price: 0, lock: 'upgrade', gate: 'student-plus' },
    { price: -10, lock: 'upgrade', gate: 'student-plus' },
    { price: 25, lock: 'buy-simulation', gate: 'buy-simulation' },
  ])('at price $price is $lock in the list and $gate on the exam gate', ({ price, lock, gate }) => {
    expect(decideSimulariLockAction(price, false)).toBe(lock);
    expect(decideExamGateBuyAction(price)).toBe(gate);
  });

  it.each([null, 25])('is absent from the list for a user with access, at price %s', (price) => {
    expect(decideSimulariLockAction(price, true)).toBe('none');
  });

  it('is not offered for the real simulations, which have no price, nor for a test one', () => {
    expect(Object.entries(PAID_SIMULATION_OFFERS).map(([id, { price }]) => [id, price])).toEqual([
      ['simulare_09_05', null],
      ['simulare-21-07', null],
    ]);
  });
});

describe('takeCheckoutReturn', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function returnTo(query: string) {
    const replaceState = vi.fn<(state: unknown, title: string, url: URL) => void>();
    vi.stubGlobal('window', { location: { href: `http://127.0.0.1:4321/simulare-test${query}` } });
    vi.stubGlobal('history', { replaceState });
    return { isReturn: takeCheckoutReturn(), newUrls: replaceState.mock.calls.map(([, , url]) => url.href) };
  }

  it.each(['?foo=1', '?checkout=cancel'])('ignores %s and leaves history untouched', (query) => {
    expect(returnTo(query)).toEqual({ isReturn: false, newUrls: [] });
  });

  it('strips only checkout=success, keeping other query parameters and the hash', () => {
    expect(returnTo('?a=1&checkout=success&b=2#top')).toEqual({
      isReturn: true,
      newUrls: ['http://127.0.0.1:4321/simulare-test?a=1&b=2#top'],
    });
  });
});

describe('applyExamGate before start on a priced simulation', () => {
  afterEach(() => {
    stopGateCountdown();
    getDocMock.mockReset();
    vi.unstubAllGlobals();
  });

  function setupBeforeStartDom() {
    const gate = {
      innerHTML: '',
      style: { display: 'none' },
      querySelector: vi.fn(() => null),
    };
    const content = { style: { display: '' } };
    vi.stubGlobal('document', {
      getElementById: (id: string) => (id === 'exam-gate' ? gate : id === 'exam-content' ? content : null),
    });
    vi.stubGlobal('window', {
      location: { href: 'http://127.0.0.1:4321/simulare-test' },
      simulationId: 'simulation_test',
      simulationLabel: 'Simularea de test',
      simulationPrice: 25,
      examGateStart: new Date(Date.now() + 60 * 60 * 1000),
      examGateStartLabel: '21 Iulie 2026, ora 17:00',
    });
    return { gate, content };
  }

  it('shows the approved pre-start text without a buy button when the signed-in user owns the simulation', async () => {
    const { gate, content } = setupBeforeStartDom();
    getDocMock.mockResolvedValue({
      exists: () => true,
      data: () => ({ status: 'free', purchasedSimulations: ['simulation_test'] }),
    });

    await applyExamGate({ uid: 'uid-owner', email: 'elev@example.com' });

    expect(gate.style.display).toBe('');
    expect(content.style.display).toBe('none');
    expect(gate.innerHTML).toContain('Ești înscris la această simulare. O poți începe de la ora de start.');
    expect(gate.innerHTML).not.toContain('data-buy-simulation');
  });

  it('shows the single-simulation buy button before start when the signed-in user does not own it', async () => {
    const { gate } = setupBeforeStartDom();
    getDocMock.mockResolvedValue({
      exists: () => true,
      data: () => ({ status: 'free' }),
    });

    await applyExamGate({ uid: 'uid-free', email: 'elev@example.com' });

    expect(gate.innerHTML).toContain('Cumpără acum accesul pentru a intra imediat după start.');
    expect(gate.innerHTML).toContain('data-buy-simulation');
  });
});
