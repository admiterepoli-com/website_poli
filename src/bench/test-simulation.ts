import type { SimulationSales } from '../../shared/checkout';

export const TEST_SIMULATION = {
  label: 'Simularea de test',
  price: 25,
  lookupKey: 'simulation_test',
} as const satisfies SimulationSales['simulation_test'] & { label: string };
