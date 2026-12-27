import type { SimulationId, SimulationSales } from '../../shared/checkout.js';

interface PaidSimulation {
  price: number | null;
  lookupKey: string;
  path: string;
}

export const PAID_SIMULATIONS = {
  simulare_09_05: { price: null, lookupKey: 'simulation_2026_05_09', path: '/simulare-2026-05-09' },
  'simulare-21-07': { price: null, lookupKey: 'simulation_2026_07_21', path: '/simulare-2026-07-21' },
  simulation_test: { price: 25, lookupKey: 'simulation_test', path: '/simulare-test' },
} as const satisfies SimulationSales & Record<SimulationId, PaidSimulation>;

export function isSimulationId(value: unknown): value is SimulationId {
  return typeof value === 'string' && Object.hasOwn(PAID_SIMULATIONS, value);
}
