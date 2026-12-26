import assert from 'node:assert/strict';

import { FieldValue, type Timestamp } from 'firebase-admin/firestore';

import type { UserDoc } from '../../shared/firestore.js';
import type { SimulationPurchaseWrite, StripeWebhookUserWrite } from './stripe-webhook.js';

export const DEFAULT_KNOWN_SIMULATION_IDS = ['simulation_test', 'simulare_09_05', 'simulare-21-07'] as const;

function applySimulationField(
  existing: readonly string[] | undefined,
  value: SimulationPurchaseWrite['purchasedSimulations'],
  knownSimulationIds: readonly string[],
): string[] {
  const current = [...(existing ?? [])];
  if (Array.isArray(value)) return [...value];
  assert.ok(value instanceof FieldValue, 'expected string[] or FieldValue.arrayUnion/arrayRemove');
  for (const id of knownSimulationIds) {
    if (value.isEqual(FieldValue.arrayUnion(id))) {
      return current.includes(id) ? current : [...current, id];
    }
    if (value.isEqual(FieldValue.arrayRemove(id))) {
      return current.filter((item) => item !== id);
    }
  }
  assert.fail('FieldValue did not match FieldValue.arrayUnion or arrayRemove for any known simulation id');
}

export function applyWebhookWrite(
  current: UserDoc<Timestamp> | null,
  write: StripeWebhookUserWrite,
  knownSimulationIds: readonly string[] = DEFAULT_KNOWN_SIMULATION_IDS,
): UserDoc<Timestamp> {
  if ('purchasedSimulations' in write) {
    const { purchasedSimulations, ...rest } = write;
    return {
      ...(current ?? {}),
      ...rest,
      purchasedSimulations: applySimulationField(
        current?.purchasedSimulations,
        purchasedSimulations,
        knownSimulationIds,
      ),
    };
  }
  return { ...(current ?? {}), ...write };
}
