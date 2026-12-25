import { initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import firebaseJson from '../firebase.json' with { type: 'json' };
import { FIXED_TERM_ACCESS_ENDS } from '../functions/src/fixed-term-plans.ts';
import { PAID_SIMULATION_OFFERS } from '../src/data/offers.ts';
import type { BillingId, FixedTermBillingId } from '../src/types/firestore.ts';

type StoredDate = Date | { toDate(): Date };

/** Shape of a `users/{uid}` document read from Firestore during Gumroad migration. */
export interface GumroadUserDoc {
  status?: string;
  billing?: BillingId;
  paidAt?: StoredDate | null;
  accessUntil?: StoredDate | null;
  purchasedSimulations?: string[];
  refundedAt?: StoredDate | null;
  stripeCustomerId?: string;
  stripeSubscriptionId?: string;
  gumroadSaleId?: string | null;
  gumroadProduct?: string | null;
  gumroadSubscriptionId?: string | null;
  pendingCancellationAt?: string | null;
  cancelledByBuyer?: boolean;
  cancelledDueToPaymentFailures?: boolean;
  subscriptionEndedAt?: string;
  subscriptionEndedReason?: string | null;
  [key: string]: unknown;
}

/** Planned Firestore update for a single migrated `users/{uid}` document. */
export interface UserMigrationPlan {
  /** Fields to set on `users/{uid}`. */
  set: {
    billing?: BillingId;
    status?: 'pending_cancellation';
    accessUntil?: Date;
    purchasedSimulations?: string[];
  };
  /** Legacy field names to delete from `users/{uid}`. */
  deleteFields: string[];
}

const LEGACY_FIELDS = [
  'gumroadSaleId',
  'gumroadProduct',
  'gumroadSubscriptionId',
  'pendingCancellationAt',
  'cancelledByBuyer',
  'cancelledDueToPaymentFailures',
  'subscriptionEndedAt',
  'subscriptionEndedReason',
] as const satisfies readonly (keyof GumroadUserDoc)[];

const FIXED_TERM_PRODUCTS: Readonly<Record<string, FixedTermBillingId>> = {
  'student-plus-preadmitere': 'preadmitere',
  'student-plus-admitere': 'admitere',
};

const QUARTERLY_PRODUCT = 'student-plus';

function toDate(value: StoredDate): Date {
  return value instanceof Date ? value : value.toDate();
}

/** Gumroad sends a product either as `<permalink>` or as `<seller>/<permalink>`. */
function withoutSeller(permalink: string): string {
  return permalink.slice(permalink.lastIndexOf('/') + 1);
}

function addMonths(date: Date, months: number): Date {
  const result = new Date(date);
  result.setUTCMonth(date.getUTCMonth() + months);
  const hasOverflowedMonth = result.getUTCDate() !== date.getUTCDate();
  if (hasOverflowedMonth) result.setUTCDate(0);
  return result;
}

function fixedTermEndingAt(accessUntil: Date): FixedTermBillingId {
  return accessUntil > FIXED_TERM_ACCESS_ENDS.preadmitere ? 'admitere' : 'preadmitere';
}

/**
 * A simulation bought after Student Plus replaced the plan's `gumroadProduct`, so the plan is then
 * told apart by the fields that purchase left alone.
 */
function billingBehindSimulation(doc: GumroadUserDoc): BillingId | undefined {
  if (doc.gumroadSubscriptionId) return 'monthly';
  return hasStudentPlus(doc) && doc.accessUntil ? fixedTermEndingAt(toDate(doc.accessUntil)) : undefined;
}

function hasStudentPlus({ status }: GumroadUserDoc): boolean {
  return status === 'paid' || status === 'pending_cancellation';
}

function billingOf(doc: GumroadUserDoc, product: string): BillingId | undefined {
  if (Object.hasOwn(PAID_SIMULATION_OFFERS, product)) return billingBehindSimulation(doc);
  return FIXED_TERM_PRODUCTS[product] ?? (product || hasStudentPlus(doc) ? 'monthly' : undefined);
}

function subscriptionEnd(doc: GumroadUserDoc, product: string): Date {
  if (doc.status === 'pending_cancellation' && doc.pendingCancellationAt) {
    const announcedEnd = new Date(doc.pendingCancellationAt);
    if (!Number.isNaN(announcedEnd.getTime())) return announcedEnd;
  }
  if (!doc.paidAt) throw new Error('a subscription without paidAt has no known access end');
  return addMonths(toDate(doc.paidAt), product === QUARTERLY_PRODUCT ? 3 : 1);
}

function planAccess(doc: GumroadUserDoc): UserMigrationPlan['set'] {
  if (doc.billing) return {};
  const product = withoutSeller(doc.gumroadProduct ?? '');
  const billing = billingOf(doc, product);
  if (hasStudentPlus(doc)) {
    if (billing === 'monthly') {
      return { billing, status: 'pending_cancellation', accessUntil: subscriptionEnd(doc, product) };
    }
    if (!doc.accessUntil) throw new Error('a paid account without accessUntil would never expire');
  }
  return billing ? { billing } : {};
}

/**
 * Maps a single Gumroad-era `users/{uid}` document to its Stripe-era fields and deleted legacy
 * fields, or returns `null` when the document carries no Gumroad data.
 */
export function planGumroadUserMigration(doc: GumroadUserDoc): UserMigrationPlan | null {
  const deleteFields = LEGACY_FIELDS.filter((field) => field in doc);
  if (deleteFields.length === 0) return null;

  const set = planAccess(doc);
  if (doc.purchasedSimulations) {
    set.purchasedSimulations = [...new Set(doc.purchasedSimulations.map(withoutSeller))];
  }
  return { set, deleteFields };
}

const DATABASE_ID = firebaseJson.firestore.database;
const EMULATOR_PROJECT_ID = 'demo-admiterepoli';

function selectProject(realProjectId: string | undefined): string {
  if (realProjectId === undefined) {
    const { host, port } = firebaseJson.emulators.firestore;
    process.env['FIRESTORE_EMULATOR_HOST'] ??= `${host}:${port}`;
    return EMULATOR_PROJECT_ID;
  }
  if (process.env['FIRESTORE_EMULATOR_HOST']) {
    throw new Error('--project needs FIRESTORE_EMULATOR_HOST unset: the writes would go to the emulator.');
  }
  return realProjectId;
}

async function main(): Promise<void> {
  const { values: flags } = parseArgs({
    args: process.argv.slice(2),
    options: { 'dry-run': { type: 'boolean' }, project: { type: 'string' } },
    strict: true,
    allowPositionals: false,
  });
  const projectId = selectProject(flags.project);
  const users = getFirestore(initializeApp({ projectId }), DATABASE_ID).collection('users');
  const { docs } = await users.get();

  let migrated = 0;
  let failed = 0;
  for (const user of docs) {
    try {
      const plan = planGumroadUserMigration(user.data());
      if (!plan) continue;
      console.log(`  - ${user.id}: set ${JSON.stringify(plan.set)}, delete ${plan.deleteFields.join(', ')}`);
      if (!flags['dry-run']) {
        const deletions = plan.deleteFields.map((field) => [field, FieldValue.delete()]);
        await user.ref.update(
          { ...plan.set, ...Object.fromEntries(deletions) },
          { lastUpdateTime: user.updateTime },
        );
      }
      migrated += 1;
    } catch (error) {
      failed += 1;
      console.error(
        `  - ${user.id}: not migrated: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  const outcome = flags['dry-run'] ? 'would be migrated (dry run)' : 'migrated';
  console.log(`migrate-gumroad-users: ${projectId}: ${migrated} of ${docs.length} users ${outcome}.`);
  if (failed > 0) throw new Error(`${failed} users were not migrated; fix them and run the script again.`);
}

const isDirectRun = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  try {
    await main();
  } catch (error) {
    console.error(`migrate-gumroad-users: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
