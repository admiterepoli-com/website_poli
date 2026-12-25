import { pathToFileURL } from 'node:url';

import { STUDENT_PLUS_OFFERS } from '../src/data/offers.ts';
import type { BillingId } from '../src/types/firestore.ts';

export type StripeLookupKey =
  'student_plus_monthly' | 'student_plus_preadmitere' | 'student_plus_admitere' | 'simulation_test';

export interface ExistingProduct {
  id: string;
  name: string;
  active: boolean;
  lookupKey?: string | null;
}

export interface ExistingPrice {
  id: string;
  productId: string;
  lookupKey: string | null;
  currency: string;
  unitAmount: number;
  active: boolean;
  recurringInterval: 'month' | 'year' | 'week' | 'day' | null;
}

export interface PortalConfigFeatures {
  invoiceHistory: boolean;
  subscriptionCancel: {
    enabled: boolean;
    mode: 'at_period_end' | 'immediately';
  };
  subscriptionUpdate: boolean;
  paymentMethodUpdate: boolean;
  customerUpdate: boolean;
}

export interface ExistingPortalConfig {
  id: string;
  active: boolean;
  features: PortalConfigFeatures;
}

export interface ExistingStripeState {
  products: readonly ExistingProduct[];
  prices: readonly ExistingPrice[];
  portalConfig: ExistingPortalConfig | null;
}

export interface DesiredOfferPrice {
  readonly price: number;
}

export type SetupOffers = Readonly<Record<BillingId, DesiredOfferPrice>>;

export interface PlannedProductCreate {
  lookupKey: StripeLookupKey;
  name: string;
}

export interface PlannedPriceCreate {
  lookupKey: StripeLookupKey;
  productId: string | null;
  currency: 'ron';
  unitAmount: number;
  recurringInterval: 'month' | null;
  transferLookupKey: boolean;
}

export type PlannedPortalAction =
  | { kind: 'keep' }
  | { kind: 'create'; features: PortalConfigFeatures }
  | { kind: 'update'; id: string; features: PortalConfigFeatures };

export interface StripeSetupPlan {
  createProducts: PlannedProductCreate[];
  createPrices: PlannedPriceCreate[];
  deactivatePriceIds: string[];
  portal: PlannedPortalAction;
  inSync: boolean;
  drifts: string[];
}

export function assertTestStripeKey(apiKey: string | undefined): string {
  void apiKey;
  throw new Error('not implemented');
}

export function planStripeSetup(
  existing: ExistingStripeState,
  offers: SetupOffers = STUDENT_PLUS_OFFERS,
): StripeSetupPlan {
  void existing;
  void offers;
  throw new Error('not implemented');
}

const isDirectRun = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  throw new Error('not implemented');
}
