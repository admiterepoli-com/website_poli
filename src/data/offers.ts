/**
 * THE single source of every commercial value a person edits by hand (#144): Student Plus prices
 * and Gumroad products, and for each paid simulation its Gumroad page, price, start time and end
 * of sale. Change a price, URL or date here and nowhere else.
 *
 * Read by the plan picker (`lib/firebase/modal`, `lib/firebase/plans`), the landing pricing and
 * simulation cards, the profile page, the exam and barem gates, the archive lock on
 * `simulari.html`, the video catalog and the simulation data files.
 *
 * Unlike the rest of `src/data/` (one file per page), this file is shared on purpose. Keep it free
 * of DOM and Firebase imports, and never import a simulation data file here: this module ships in
 * the client bundle of every page, and those files hold the answers.
 */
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

/** The Standard plan is free for every billing option. */
export const STANDARD_PLAN_PRICE = 0;

/** Gumroad page linked by every "Vezi Student Plus" / "Upgrade acum" button: the monthly plan. */
export const STUDENT_PLUS_URL: string = STUDENT_PLUS_OFFERS.monthly.gumroadUrl;

/** Commercial data of one paid simulation. Instants are ISO strings with the Bucharest offset. */
export interface PaidSimulationOffer {
  /** Name used in the gates and the archive lock card, e.g. `Simularea #4`. */
  label: string;
  /** Gumroad page of the separate purchase; `null` = only through Student Plus. */
  buyUrl: string | null;
  /** Price of the separate purchase in RON; `null` when there is none. */
  price: number | null;
  /** When the simulation opens (`window.examGateStart`, barem `startsAt`, landing countdown). */
  startsAt: string;
  /** `startsAt` as the gates show it. */
  startsAtLabel: string;
  /**
   * When the separate sale stops and the barem becomes public (`isSaleClosed`, barem
   * `data-reveal-after`, landing `PUBLIC_AT`). Absent = the sale never closes.
   */
  saleEndsAt?: string;
  /** `saleEndsAt` as the barem gate shows it. */
  saleEndsAtLabel?: string;
  /** Wording of the landing simulation card (only for the simulation it advertises). */
  landing?: {
    /** Meta line under the description, e.g. `21 – 24 iulie 2026`. */
    window: string;
    /** `startsAt` in the CTA notes: `21 iulie la ora 17:00`. */
    startsAt: string;
    /** `saleEndsAt` in the CTA notes: `vineri, 24 iulie, ora 10:00`. */
    saleEndsAt: string;
  };
}

/**
 * The paid simulations, keyed by Gumroad product permalink (`purchasedSimulations` entry). Adding
 * an id to `PaidSimulationId` makes this record fail to type-check until it has an entry.
 */
export const PAID_SIMULATION_OFFERS = {
  simulare_09_05: {
    label: 'Simularea #3',
    buyUrl: null,
    price: null,
    // Decided in #137: the start is 10:00 (moved on the day).
    startsAt: '2026-05-09T10:00:00+03:00',
    startsAtLabel: '9 Mai 2026, ora 10:00',
  },
  'simulare-21-07': {
    label: 'Simularea #4',
    buyUrl: 'https://admiterepoli.gumroad.com/l/simulare-21-07',
    price: 30,
    startsAt: '2026-07-21T17:00:00+03:00',
    startsAtLabel: '21 Iulie 2026, ora 17:00',
    // UI gating only: the real stop is unpublishing the product on Gumroad.
    saleEndsAt: '2026-07-24T10:00:00+03:00',
    saleEndsAtLabel: '24 iulie, ora 10:00',
    landing: {
      window: '21 – 24 iulie 2026',
      startsAt: '21 iulie la ora 17:00',
      saleEndsAt: 'vineri, 24 iulie, ora 10:00',
    },
  },
} as const satisfies Record<PaidSimulationId, PaidSimulationOffer>;

/**
 * Gumroad checkout link for Student Plus, prefilled with the account email and returning to the
 * profile page. `returnUrl` is passed unencoded.
 */
export function studentPlusCheckoutUrl(billing: BillingId, email: string | null, returnUrl: string): string {
  // `String(null)` keeps the legacy output for an account without an email.
  return `${STUDENT_PLUS_OFFERS[billing].gumroadUrl}?wanted=true&email=${encodeURIComponent(String(email))}&redirect_url=${encodeURIComponent(returnUrl)}`;
}
