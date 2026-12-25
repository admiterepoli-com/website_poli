import type Stripe from 'stripe';

const BENCH_ID_KEY = 'bench_id';

/** Not a Firebase param: a param without a dotenv value makes `firebase deploy` prompt for it, or fail. */
export const ownBenchId = (): string | undefined => process.env['BENCH_ID'] || undefined;

export function benchMetadata(benchId: string | undefined): Stripe.MetadataParam {
  return benchId ? { [BENCH_ID_KEY]: benchId } : {};
}

function isFromOtherBench(metadata: Stripe.Metadata | null, benchId: string): boolean {
  return metadata?.[BENCH_ID_KEY] !== benchId;
}

/** Every bench receives every event of the shared Stripe test account. */
export function isOtherBenchEvent(event: Stripe.Event, benchId: string | undefined): boolean {
  if (!benchId) return false;
  switch (event.type) {
    case 'checkout.session.completed':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
      return isFromOtherBench(event.data.object.metadata, benchId);
    default:
      return false;
  }
}
