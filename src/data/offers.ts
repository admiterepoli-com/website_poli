/**
 * THE single source of every commercial value a person edits by hand (#144): Student Plus prices
 * and Gumroad products, and for each paid simulation its price, Stripe lookup key and start time.
 * Change a price, URL or date here. A simulation price also changes in `shared/checkout.d.ts` and
 * `functions/src/paid-simulations.ts`; the type check fails until they agree.
 *
 * Read by the plan picker (`lib/firebase/modal`, `lib/firebase/plans`), the landing pricing
 * card, the profile page, the exam gate, the archive lock on
 * `simulari.html`, the video catalog and the simulation data files.
 *
 * Unlike the rest of `src/data/` (one file per page), this file is shared on purpose. Keep it free
 * of DOM and Firebase imports, and never import a simulation data file here: this module ships in
 * the client bundle of every page, and those files hold the answers.
 */
import type { SimulationSales, StudentPlusLookupKeys } from '../../shared/checkout';
import type { BillingId, PaidSimulationId } from '../types/firestore';

/** The billing options, in the order of the plan picker toggle and of its `data-<billing>` attributes. */
export const BILLING_IDS = ['monthly', 'preadmitere', 'admitere'] as const satisfies readonly BillingId[];

/** What Student Plus costs for one billing option, and where it is bought. */
export interface StudentPlusOffer {
  /** Price in RON, VAT included. */
  price: number;
  /** Struck-through reference price in RON; `null` for the monthly subscription. */
  oldPrice: number | null;
  /** Discount badge next to the old price; `null` for the monthly subscription. */
  discount: string | null;
  /** Text after the price. */
  period: string;
  /** Gumroad product page. */
  gumroadUrl: string;
}

/**
 * Single source for the Student Plus prices and Gumroad products ("plans for year 2026").
 * The plan picker markup in `lib/firebase/modal` is rendered from these values.
 */
export const STUDENT_PLUS_OFFERS = {
  monthly: {
    price: 92,
    oldPrice: null,
    discount: null,
    period: '/lună',
    gumroadUrl: 'https://admiterepoli.gumroad.com/l/student-plus-lunar',
  },
  preadmitere: {
    price: 345,
    oldPrice: 460,
    discount: '-25%',
    period: 'până la Preadmitere',
    gumroadUrl: 'https://admiterepoli.gumroad.com/l/student-plus-preadmitere',
  },
  admitere: {
    price: 480,
    oldPrice: 736,
    discount: '-35%',
    period: 'până la Admitere',
    gumroadUrl: 'https://admiterepoli.gumroad.com/l/student-plus-admitere',
  },
} as const satisfies Record<BillingId, StudentPlusOffer>;

/** Stripe lookup key of each billing option's price (docs/adr/0003-prices-by-lookup-key.md). */
export const STUDENT_PLUS_LOOKUP_KEYS = {
  monthly: 'student_plus_monthly',
  preadmitere: 'student_plus_preadmitere',
  admitere: 'student_plus_admitere',
} as const satisfies StudentPlusLookupKeys;

/** The Standard plan is free for every billing option. */
export const STANDARD_PLAN_PRICE = 0;

/** Gumroad page linked by every "Vezi Student Plus" / "Upgrade acum" button: the monthly plan. */
export const STUDENT_PLUS_URL: string = STUDENT_PLUS_OFFERS.monthly.gumroadUrl;

/** Commercial data of one paid simulation. Instants are ISO strings with the Bucharest offset. */
export interface PaidSimulationOffer {
  /** Name used in the gates and the archive lock card, e.g. `Simularea #4`. */
  label: string;
  /** Price of the separate purchase in RON; `null` = only through Student Plus. */
  price: number | null;
  /** Stripe lookup key of that price (docs/adr/0003-prices-by-lookup-key.md). */
  lookupKey: string;
  /** When the simulation opens (`window.examGateStart`, archive countdown). */
  startsAt: string;
  /** `startsAt` as the gates show it. */
  startsAtLabel: string;
}

/**
 * The paid simulations, keyed by their `purchasedSimulations` entry. Adding an id to
 * `PaidSimulationId` makes this record fail to type-check until it has an entry.
 */
export const PAID_SIMULATION_OFFERS = {
  simulare_09_05: {
    label: 'Simularea #3',
    price: null,
    lookupKey: 'simulation_2026_05_09',
    // Decided in #137: the start is 10:00 (moved on the day).
    startsAt: '2026-05-09T10:00:00+03:00',
    startsAtLabel: '9 Mai 2026, ora 10:00',
  },
  'simulare-21-07': {
    label: 'Simularea #4',
    price: null,
    lookupKey: 'simulation_2026_07_21',
    startsAt: '2026-07-21T17:00:00+03:00',
    startsAtLabel: '21 Iulie 2026, ora 17:00',
  },
} as const satisfies Record<PaidSimulationId, PaidSimulationOffer> & Pick<SimulationSales, PaidSimulationId>;

/**
 * Gumroad checkout link for Student Plus, prefilled with the account email and returning to the
 * profile page. `returnUrl` is passed unencoded.
 */
export function studentPlusCheckoutUrl(billing: BillingId, email: string | null, returnUrl: string): string {
  // `String(null)` keeps the legacy output for an account without an email.
  return `${STUDENT_PLUS_OFFERS[billing].gumroadUrl}?wanted=true&email=${encodeURIComponent(String(email))}&redirect_url=${encodeURIComponent(returnUrl)}`;
}
