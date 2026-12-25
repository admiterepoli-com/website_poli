/**
 * The "Simulări anterioare" archive on /simulari, newest first. Each entry is
 * one dropdown rendered by `src/components/SimArchiveEntry.astro`; adding a past
 * simulation is one more object at the top of `SIM_ARCHIVE`.
 *
 * The links follow the site's naming: subject `./<slug>`, answer key
 * `./barem-simulare-admiterepoli-<n>`, solution `./rezolvare-simulare-admiterepoli-<n>`.
 *
 * A paid entry (`paid` set) gets the header id `sim<n>-header`. The archive lock
 * (`PAID_SIMULATIONS` in src/lib/firebase/simulari-lock.ts) finds the header and
 * the `dropdown-arhiva-sim-<n>` section by those ids, so a new paid simulation
 * also needs an entry there and in `PAID_SIMULATION_OFFERS` (src/data/offers.ts).
 */
import type { SimulationSlug } from '../lib/exam/types';
import type { PaidSimulationId } from '../types/firestore';

export interface SimArchiveItem {
  /** Simulation number: `#<n>` in the header, and the `-<n>` of the ids and answer-key / solution pages. */
  number: number;
  /** Date shown in the header after the dash, e.g. `9 Mai 2026`. */
  date: string;
  /** Heading inside the dropdown. Copied verbatim from legacy (simulation 1 has a double space). */
  title: string;
  /** Page of the simulation itself. */
  slug: SimulationSlug;
  /** `purchasedSimulations` id of a paid simulation; its dropdown is locked by the archive lock. */
  paid?: PaidSimulationId;
}

export const SIM_ARCHIVE: readonly SimArchiveItem[] = [
  {
    number: 4,
    date: '21–24 Iulie 2026',
    title: 'Simulare 4 2026 — Informatică',
    slug: 'simulare-2026-07-21',
    paid: 'simulare-21-07',
  },
  {
    number: 3,
    date: '9 Mai 2026',
    title: 'Simulare 3 2026',
    slug: 'simulare-2026-05-09',
    paid: 'simulare_09_05',
  },
  { number: 2, date: '26 Martie 2026', title: 'Simulare 2 2026', slug: 'simulare-2026-03-26' },
  { number: 1, date: '21 Martie 2026', title: 'Simulare  1 2026', slug: 'simulare-2026-03-21' },
];
