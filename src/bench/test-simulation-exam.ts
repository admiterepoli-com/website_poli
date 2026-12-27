import { defineSimulation } from '../data/simulations/_schema';
import freeExam from '../data/simulations/2026-03-21';
import { TEST_SIMULATION } from './test-simulation';

export default defineSimulation({
  ...freeExam,
  access: {
    kind: 'paid',
    simulationId: 'simulation_test',
    label: TEST_SIMULATION.label,
    price: TEST_SIMULATION.price,
  },
  resultsEndpoint: '',
});
