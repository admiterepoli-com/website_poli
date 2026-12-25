import type { BillingId, PaidSimulationId } from './firestore.js';

/** Stripe lookup key of each billing option's price (docs/adr/0003-prices-by-lookup-key.md). */
export interface StudentPlusLookupKeys {
  monthly: 'student_plus_monthly';
  preadmitere: 'student_plus_preadmitere';
  admitere: 'student_plus_admitere';
}

/** The simulation sold only on the test bench. */
export type TestSimulationId = 'simulation_test';

export type SimulationId = PaidSimulationId | TestSimulationId;

/**
 * Price in RON (`null` = only through Student Plus) and Stripe lookup key of each simulation. The
 * site and the functions both check their values against this type, so a change must reach both.
 */
export interface SimulationSales {
  simulare_09_05: { price: null; lookupKey: 'simulation_2026_05_09' };
  'simulare-21-07': { price: null; lookupKey: 'simulation_2026_07_21' };
  simulation_test: { price: 25; lookupKey: 'simulation_test' };
}

export type CheckoutSessionInput =
  { billing: BillingId; cancelPath?: string } | { simulationId: SimulationId; cancelPath?: string };

export interface CheckoutSessionResult {
  url: string;
}

export interface PortalSessionResult {
  url: string;
}
