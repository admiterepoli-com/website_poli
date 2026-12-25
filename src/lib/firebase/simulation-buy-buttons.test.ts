import { afterEach, describe, expect, it, vi } from 'vitest';

const getDocMock = vi.fn();
vi.mock('./app', () => ({ db: {} }));
vi.mock('firebase/firestore', () => ({ doc: vi.fn(), getDoc: getDocMock }));

import { PAID_SIMULATION_OFFERS } from '../../data/offers';
import { takeCheckoutReturn } from './simulation-checkout';

const { decideSimulariLockAction } = await import('./simulari-lock');
const { applyExamGate, decideExamGateBuyAction, stopGateCountdown } = await import('./exam-gate');

describe('decideSimulariLockAction', () => {
  it('shows no buy button when the user already has access', () => {
    expect(decideSimulariLockAction(null, true)).toBe('none');
    expect(decideSimulariLockAction(25, true)).toBe('none');
  });

  it('shows only the Student Plus upgrade action when the simulation has no price', () => {
    expect(decideSimulariLockAction(null, false)).toBe('upgrade');
    expect(decideSimulariLockAction(0, false)).toBe('upgrade');
    expect(decideSimulariLockAction(-10, false)).toBe('upgrade');
  });

  it('shows the single-simulation buy button when the simulation has a positive price', () => {
    expect(decideSimulariLockAction(25, false)).toBe('buy-simulation');
  });
});

describe('decideExamGateBuyAction', () => {
  it('shows only Student Plus when the simulation has no price', () => {
    expect(decideExamGateBuyAction(null)).toBe('student-plus');
    expect(decideExamGateBuyAction(0)).toBe('student-plus');
    expect(decideExamGateBuyAction(-5)).toBe('student-plus');
  });

  it('shows the single-simulation buy button when the simulation has a positive price', () => {
    expect(decideExamGateBuyAction(25)).toBe('buy-simulation');
  });
});

describe('real paid simulations stay unpriced outside bench mode', () => {
  it('keeps both real simulations at price null so neither lock nor gate shows a buy button', () => {
    expect(PAID_SIMULATION_OFFERS.simulare_09_05.price).toBeNull();
    expect(PAID_SIMULATION_OFFERS['simulare-21-07'].price).toBeNull();
    expect(decideSimulariLockAction(PAID_SIMULATION_OFFERS.simulare_09_05.price, false)).toBe('upgrade');
    expect(decideExamGateBuyAction(PAID_SIMULATION_OFFERS['simulare-21-07'].price)).toBe('student-plus');
  });

  it('does not include simulation_test in default (non-bench) PAID_SIMULATION_OFFERS', () => {
    expect('simulation_test' in PAID_SIMULATION_OFFERS).toBe(false);
  });
});

describe('takeCheckoutReturn', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns false and leaves history untouched when checkout=success is absent', () => {
    const replaceState = vi.fn();
    vi.stubGlobal('window', { location: { href: 'http://127.0.0.1:4321/simulare-test?foo=1' } });
    vi.stubGlobal('history', { replaceState });

    expect(takeCheckoutReturn()).toBe(false);
    expect(replaceState).not.toHaveBeenCalled();

    vi.stubGlobal('window', { location: { href: 'http://127.0.0.1:4321/simulare-test?checkout=cancel' } });
    expect(takeCheckoutReturn()).toBe(false);
    expect(replaceState).not.toHaveBeenCalled();
  });

  it('strips only checkout=success while preserving other query parameters and hash', () => {
    const replaceState = vi.fn();
    vi.stubGlobal('window', {
      location: { href: 'http://127.0.0.1:4321/simulare-test?a=1&checkout=success&b=2#top' },
    });
    vi.stubGlobal('history', { replaceState });

    expect(takeCheckoutReturn()).toBe(true);
    expect(replaceState).toHaveBeenCalledTimes(1);
    const nextUrl = replaceState.mock.calls[0]?.[2] as URL;
    expect(nextUrl.toString()).toBe('http://127.0.0.1:4321/simulare-test?a=1&b=2#top');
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
