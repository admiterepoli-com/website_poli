import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import firebase from 'firebase/compat/app';
import 'firebase/compat/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const PROJECT_ID = 'demo-admiterepoli';
const RULES_PATH = resolve('firestore.rules');
const FIREBASE_JSON_PATH = resolve('firebase.json');
const RULES_EMULATOR_CONFIG_PATH = resolve('firebase.rules-test.json');

const { FieldValue, Timestamp } = firebase.firestore;

const ALICE_UID = 'alice';
const BOB_UID = 'bob';

function validNewUser(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    email: 'Alice@Example.com',
    emailLower: 'alice@example.com',
    status: 'free',
    selectedPlan: 'standard',
    selectedBilling: 'monthly',
    createdAt: FieldValue.serverTimestamp(),
    ...overrides,
  };
}

function paidUserSeed(): Record<string, unknown> {
  return {
    email: 'alice@example.com',
    emailLower: 'alice@example.com',
    displayName: 'Alice',
    status: 'paid',
    selectedPlan: 'student-plus',
    selectedBilling: 'preadmitere',
    createdAt: Timestamp.fromDate(new Date('2026-01-01T00:00:00Z')),
    paidAt: Timestamp.fromDate(new Date('2026-01-02T00:00:00Z')),
    accessUntil: Timestamp.fromDate(new Date('2027-04-05T20:59:59Z')),
    accessExpiredAt: Timestamp.fromDate(new Date('2027-04-06T00:00:00Z')),
    billing: 'preadmitere',
    stripeCustomerId: 'cus_test_alice',
    stripeSubscriptionId: 'sub_test_alice',
    purchasedSimulations: ['simulare_09_05'],
    gumroadSaleId: 'sale_legacy_1',
    gumroadProduct: 'student-plus',
    gumroadSubscriptionId: 'gsub_legacy_1',
  };
}

interface FirestoreRuleEntry {
  database?: string;
  rules?: string;
}

interface FirebaseConfigFile {
  firestore?: FirestoreRuleEntry | FirestoreRuleEntry[];
  emulators?: {
    hub?: { port?: number };
    logging?: { port?: number };
    firestore?: { host?: string; port?: number };
  };
}

function readEmulatorHostAndPort(): { host: string; port: number } {
  const config = JSON.parse(readFileSync(RULES_EMULATOR_CONFIG_PATH, 'utf8')) as FirebaseConfigFile;
  return {
    host: config.emulators?.firestore?.host ?? '127.0.0.1',
    port: config.emulators?.firestore?.port ?? 8088,
  };
}

let testEnv: RulesTestEnvironment;

beforeAll(async () => {
  firebase.firestore.setLogLevel('error');
  const { host, port } = readEmulatorHostAndPort();
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      host,
      port,
      rules: readFileSync(RULES_PATH, 'utf8'),
    },
  });
});

beforeEach(async () => {
  await testEnv.clearFirestore();
});

afterAll(async () => {
  await testEnv.cleanup();
});

async function seedDoc(path: string, data: Record<string, unknown>): Promise<void> {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await context.firestore().doc(path).set(data);
  });
}

describe('firebase.json and rules emulator config', () => {
  it('references firestore.rules for the named database admiterepoli in firebase.json', () => {
    const config = JSON.parse(readFileSync(FIREBASE_JSON_PATH, 'utf8')) as FirebaseConfigFile;
    const entries = Array.isArray(config.firestore)
      ? config.firestore
      : config.firestore
        ? [config.firestore]
        : [];

    expect(entries).toContainEqual(
      expect.objectContaining({
        database: 'admiterepoli',
        rules: 'firestore.rules',
      }),
    );
  });

  it('uses dedicated emulator ports that do not collide with the bench ports', () => {
    const config = JSON.parse(readFileSync(RULES_EMULATOR_CONFIG_PATH, 'utf8')) as FirebaseConfigFile;
    const benchPorts = new Set([4321, 8080, 9099, 5001, 4400]);
    const rulesPorts = [
      config.emulators?.firestore?.port,
      config.emulators?.hub?.port,
      config.emulators?.logging?.port,
    ].filter((port): port is number => typeof port === 'number');

    expect(config.emulators?.firestore?.port).toBeTypeOf('number');
    for (const port of rulesPorts) {
      expect(benchPorts.has(port)).toBe(false);
    }
  });
});

describe('users/{uid} — read', () => {
  it('allows the owner to read their own existing document', async () => {
    await seedDoc(`users/${ALICE_UID}`, paidUserSeed());
    const db = testEnv.authenticatedContext(ALICE_UID).firestore();
    await assertSucceeds(db.doc(`users/${ALICE_UID}`).get());
  });

  it('allows the owner to read their own non-existent document before first sign-in creation', async () => {
    const db = testEnv.authenticatedContext(ALICE_UID).firestore();
    await assertSucceeds(db.doc(`users/${ALICE_UID}`).get());
  });

  it('denies another signed-in user from reading someone else’s document', async () => {
    await seedDoc(`users/${ALICE_UID}`, paidUserSeed());
    const db = testEnv.authenticatedContext(BOB_UID).firestore();
    await assertFails(db.doc(`users/${ALICE_UID}`).get());
  });

  it('denies an unauthenticated user from reading a user document', async () => {
    await seedDoc(`users/${ALICE_UID}`, paidUserSeed());
    const db = testEnv.unauthenticatedContext().firestore();
    await assertFails(db.doc(`users/${ALICE_UID}`).get());
  });

  it('denies listing the users collection', async () => {
    await seedDoc(`users/${ALICE_UID}`, paidUserSeed());
    const db = testEnv.authenticatedContext(ALICE_UID).firestore();
    await assertFails(db.collection('users').get());
  });
});

describe('users/{uid} — create', () => {
  it('allows the owner to create their document as syncUserToFirestore does on first sign-in', async () => {
    const db = testEnv.authenticatedContext(ALICE_UID).firestore();
    await assertSucceeds(db.doc(`users/${ALICE_UID}`).set(validNewUser()));
  });

  it('allows the owner to create their document with email set to null', async () => {
    const db = testEnv.authenticatedContext(ALICE_UID).firestore();
    await assertSucceeds(db.doc(`users/${ALICE_UID}`).set(validNewUser({ email: null, emailLower: '' })));
  });

  it.each([
    ['student-plus', 'monthly'],
    ['student-plus', 'preadmitere'],
    ['student-plus', 'admitere'],
    ['standard', 'preadmitere'],
    ['standard', 'admitere'],
  ] as const)(
    'allows the owner to create with selectedPlan=%s and selectedBilling=%s',
    async (plan, billing) => {
      const db = testEnv.authenticatedContext(ALICE_UID).firestore();
      await assertSucceeds(
        db.doc(`users/${ALICE_UID}`).set(validNewUser({ selectedPlan: plan, selectedBilling: billing })),
      );
    },
  );

  it('denies another signed-in user from creating someone else’s document', async () => {
    const db = testEnv.authenticatedContext(BOB_UID).firestore();
    await assertFails(db.doc(`users/${ALICE_UID}`).set(validNewUser()));
  });

  it('denies an unauthenticated user from creating a user document', async () => {
    const db = testEnv.unauthenticatedContext().firestore();
    await assertFails(db.doc(`users/${ALICE_UID}`).set(validNewUser()));
  });

  it.each(['paid', 'pending_cancellation', 'trial', 'trial_pending', ''])(
    'denies creating a document with status=%s',
    async (status) => {
      const db = testEnv.authenticatedContext(ALICE_UID).firestore();
      await assertFails(db.doc(`users/${ALICE_UID}`).set(validNewUser({ status })));
    },
  );

  it.each(['email', 'emailLower', 'status', 'selectedPlan', 'selectedBilling', 'createdAt'] as const)(
    'denies creating a document without %s',
    async (field) => {
      const db = testEnv.authenticatedContext(ALICE_UID).firestore();
      const doc = Object.fromEntries(Object.entries(validNewUser()).filter(([key]) => key !== field));
      await assertFails(db.doc(`users/${ALICE_UID}`).set(doc));
    },
  );

  it('denies creating a document with a forged createdAt timestamp', async () => {
    const db = testEnv.authenticatedContext(ALICE_UID).firestore();
    await assertFails(
      db
        .doc(`users/${ALICE_UID}`)
        .set(validNewUser({ createdAt: Timestamp.fromDate(new Date('2020-01-01T00:00:00Z')) })),
    );
  });

  it.each([
    ['invalid selectedPlan', { selectedPlan: 'premium' }],
    ['invalid selectedBilling', { selectedBilling: 'yearly' }],
    ['non-string email', { email: 123 }],
    ['null emailLower', { emailLower: null }],
    ['non-string emailLower', { emailLower: 123 }],
  ])('denies creating a document with %s', async (_label, override) => {
    const db = testEnv.authenticatedContext(ALICE_UID).firestore();
    await assertFails(db.doc(`users/${ALICE_UID}`).set(validNewUser(override)));
  });

  it.each([
    ['accessUntil', Timestamp.fromDate(new Date('2099-01-01T00:00:00Z'))],
    ['accessExpiredAt', Timestamp.fromDate(new Date('2026-01-01T00:00:00Z'))],
    ['paidAt', Timestamp.fromDate(new Date('2026-01-01T00:00:00Z'))],
    ['billing', 'admitere'],
    ['stripeCustomerId', 'cus_stolen'],
    ['stripeSubscriptionId', 'sub_stolen'],
    ['purchasedSimulations', ['simulare_09_05']],
    ['gumroadSaleId', 'sale_1'],
    ['displayName', 'Alice'],
    ['extraField', 'unexpected'],
  ])('denies creating a document with disallowed key %s', async (key, value) => {
    const db = testEnv.authenticatedContext(ALICE_UID).firestore();
    await assertFails(db.doc(`users/${ALICE_UID}`).set(validNewUser({ [key]: value })));
  });
});

describe('users/{uid} — update', () => {
  beforeEach(async () => {
    await seedDoc(`users/${ALICE_UID}`, {
      email: 'Alice@Example.com',
      emailLower: 'alice@example.com',
      status: 'free',
      selectedPlan: 'standard',
      selectedBilling: 'monthly',
      createdAt: Timestamp.fromDate(new Date('2026-01-01T00:00:00Z')),
    });
  });

  it('allows the owner to update displayName as account.ts does', async () => {
    const db = testEnv.authenticatedContext(ALICE_UID).firestore();
    await assertSucceeds(db.doc(`users/${ALICE_UID}`).update({ displayName: 'Ion Popescu' }));
  });

  it('allows the owner to set displayName to 100 characters, including multi-byte diacritics', async () => {
    const db = testEnv.authenticatedContext(ALICE_UID).firestore();
    await assertSucceeds(db.doc(`users/${ALICE_UID}`).update({ displayName: 'a'.repeat(100) }));
    await assertSucceeds(db.doc(`users/${ALICE_UID}`).update({ displayName: 'ă'.repeat(100) }));
  });

  it('allows a no-op merge update with unchanged plan and billing', async () => {
    const db = testEnv.authenticatedContext(ALICE_UID).firestore();
    await assertSucceeds(
      db
        .doc(`users/${ALICE_UID}`)
        .set({ selectedPlan: 'standard', selectedBilling: 'monthly' }, { merge: true }),
    );
  });

  it('allows a legacy Paid account missing newer client fields to update displayName', async () => {
    await seedDoc(`users/${BOB_UID}`, {
      email: 'legacy@example.com',
      status: 'paid',
    });
    const db = testEnv.authenticatedContext(BOB_UID).firestore();
    await assertSucceeds(db.doc(`users/${BOB_UID}`).update({ displayName: 'Legacy User' }));
  });

  it('allows the owner to update selectedPlan and selectedBilling via merge as plans.ts does', async () => {
    const db = testEnv.authenticatedContext(ALICE_UID).firestore();
    await assertSucceeds(
      db
        .doc(`users/${ALICE_UID}`)
        .set({ selectedPlan: 'student-plus', selectedBilling: 'admitere' }, { merge: true }),
    );
  });

  it('allows the owner to backfill emailLower via merge as user-sync.ts does', async () => {
    await seedDoc(`users/${BOB_UID}`, {
      email: 'Bob@Example.com',
      status: 'free',
      selectedPlan: 'standard',
      selectedBilling: 'monthly',
      createdAt: Timestamp.fromDate(new Date('2026-01-01T00:00:00Z')),
    });
    const db = testEnv.authenticatedContext(BOB_UID).firestore();
    await assertSucceeds(db.doc(`users/${BOB_UID}`).set({ emailLower: 'bob@example.com' }, { merge: true }));
  });

  it('allows the owner to update email to a string or null', async () => {
    const db = testEnv.authenticatedContext(ALICE_UID).firestore();
    await assertSucceeds(db.doc(`users/${ALICE_UID}`).update({ email: 'new@example.com' }));
    await assertSucceeds(db.doc(`users/${ALICE_UID}`).update({ email: null }));
  });

  it('allows a Paid account with server fields to update allowed fields', async () => {
    await seedDoc(`users/${ALICE_UID}`, paidUserSeed());
    const db = testEnv.authenticatedContext(ALICE_UID).firestore();
    await assertSucceeds(db.doc(`users/${ALICE_UID}`).update({ displayName: 'Alice Renamed' }));
    await assertSucceeds(
      db
        .doc(`users/${ALICE_UID}`)
        .set({ selectedPlan: 'student-plus', selectedBilling: 'admitere' }, { merge: true }),
    );
    await assertSucceeds(
      db.doc(`users/${ALICE_UID}`).set({ emailLower: 'alice2@example.com' }, { merge: true }),
    );
  });

  it('denies another signed-in user from updating someone else’s document', async () => {
    const db = testEnv.authenticatedContext(BOB_UID).firestore();
    await assertFails(db.doc(`users/${ALICE_UID}`).update({ displayName: 'Hacked' }));
  });

  it('denies an unauthenticated user from updating a user document', async () => {
    const db = testEnv.unauthenticatedContext().firestore();
    await assertFails(db.doc(`users/${ALICE_UID}`).update({ displayName: 'Hacked' }));
  });

  it.each([
    ['displayName over 100 characters', { displayName: 'a'.repeat(101) }],
    ['displayName over 100 multi-byte characters', { displayName: 'ă'.repeat(101) }],
    ['non-string displayName', { displayName: 123 }],
    ['null displayName', { displayName: null }],
    ['invalid selectedPlan', { selectedPlan: 'pro' }],
    ['invalid selectedBilling', { selectedBilling: 'weekly' }],
    ['non-string email', { email: 42 }],
    ['null emailLower', { emailLower: null }],
    ['non-string emailLower', { emailLower: true }],
  ])('denies updating with %s', async (_label, patch) => {
    const db = testEnv.authenticatedContext(ALICE_UID).firestore();
    await assertFails(db.doc(`users/${ALICE_UID}`).update(patch));
  });

  it.each([
    ['status', 'paid'],
    ['accessUntil', Timestamp.fromDate(new Date('2099-01-01T00:00:00Z'))],
    ['accessExpiredAt', Timestamp.fromDate(new Date('2027-01-01T00:00:00Z'))],
    ['paidAt', Timestamp.fromDate(new Date('2026-01-02T00:00:00Z'))],
    ['billing', 'admitere'],
    ['stripeCustomerId', 'cus_other_user'],
    ['stripeSubscriptionId', 'sub_other_user'],
    ['purchasedSimulations', ['simulare_09_05']],
    ['gumroadSaleId', 'sale_forged'],
    ['gumroadProduct', 'student-plus'],
    ['gumroadSubscriptionId', 'gsub_forged'],
    ['createdAt', Timestamp.fromDate(new Date('2025-01-01T00:00:00Z'))],
    ['madeUpKey', 'anything'],
  ])('denies updating server-only or disallowed field %s', async (key, value) => {
    const db = testEnv.authenticatedContext(ALICE_UID).firestore();
    await assertFails(db.doc(`users/${ALICE_UID}`).update({ [key]: value }));
  });

  it('denies mixing an allowed field with a disallowed field in the same update', async () => {
    const db = testEnv.authenticatedContext(ALICE_UID).firestore();
    await assertFails(db.doc(`users/${ALICE_UID}`).update({ displayName: 'Alice', status: 'paid' }));
  });

  it.each([
    'status',
    'accessUntil',
    'accessExpiredAt',
    'paidAt',
    'billing',
    'stripeCustomerId',
    'stripeSubscriptionId',
    'purchasedSimulations',
    'gumroadSaleId',
    'gumroadProduct',
    'gumroadSubscriptionId',
  ])('denies deleting server-only field %s', async (key) => {
    await seedDoc(`users/${ALICE_UID}`, paidUserSeed());
    const db = testEnv.authenticatedContext(ALICE_UID).firestore();
    await assertFails(db.doc(`users/${ALICE_UID}`).update({ [key]: FieldValue.delete() }));
  });

  it('denies a full-document set overwrite on a Paid account that drops server fields', async () => {
    await seedDoc(`users/${ALICE_UID}`, paidUserSeed());
    const db = testEnv.authenticatedContext(ALICE_UID).firestore();
    await assertFails(db.doc(`users/${ALICE_UID}`).set(validNewUser()));
  });

  it.each(['email', 'emailLower', 'displayName', 'selectedPlan', 'selectedBilling'] as const)(
    'denies deleting allowed field %s',
    async (key) => {
      await seedDoc(`users/${ALICE_UID}`, paidUserSeed());
      const db = testEnv.authenticatedContext(ALICE_UID).firestore();
      await assertFails(db.doc(`users/${ALICE_UID}`).update({ [key]: FieldValue.delete() }));
    },
  );
});

describe('users/{uid} — delete', () => {
  beforeEach(async () => {
    await seedDoc(`users/${ALICE_UID}`, paidUserSeed());
  });

  it('denies the owner from deleting their own document', async () => {
    const db = testEnv.authenticatedContext(ALICE_UID).firestore();
    await assertFails(db.doc(`users/${ALICE_UID}`).delete());
  });

  it('denies another signed-in user from deleting someone else’s document', async () => {
    const db = testEnv.authenticatedContext(BOB_UID).firestore();
    await assertFails(db.doc(`users/${ALICE_UID}`).delete());
  });

  it('denies an unauthenticated user from deleting a user document', async () => {
    const db = testEnv.unauthenticatedContext().firestore();
    await assertFails(db.doc(`users/${ALICE_UID}`).delete());
  });
});

describe('users/{uid}/simulationResults/{id} — read', () => {
  beforeEach(async () => {
    await seedDoc(`users/${ALICE_UID}/simulationResults/simulare-2026-03-21`, {
      simulationId: 'simulare-2026-03-21',
      track: null,
      title: 'Simulare 1',
      scoreTotal: 85,
      scoreInfo: 40,
      scoreMate: 45,
      completedAt: Timestamp.fromDate(new Date('2026-03-21T10:00:00Z')),
      timeElapsed: 5400,
    });
  });

  it('allows the owner to read and list their own simulation results', async () => {
    const db = testEnv.authenticatedContext(ALICE_UID).firestore();
    await assertSucceeds(db.doc(`users/${ALICE_UID}/simulationResults/simulare-2026-03-21`).get());
    await assertSucceeds(db.collection(`users/${ALICE_UID}/simulationResults`).get());
  });

  it('denies another signed-in user from reading or listing someone else’s simulation results', async () => {
    const db = testEnv.authenticatedContext(BOB_UID).firestore();
    await assertFails(db.doc(`users/${ALICE_UID}/simulationResults/simulare-2026-03-21`).get());
    await assertFails(db.collection(`users/${ALICE_UID}/simulationResults`).get());
  });

  it('denies an unauthenticated user from reading simulation results', async () => {
    const db = testEnv.unauthenticatedContext().firestore();
    await assertFails(db.doc(`users/${ALICE_UID}/simulationResults/simulare-2026-03-21`).get());
  });
});

describe('users/{uid}/simulationResults/{id} — write', () => {
  const sampleResult = {
    simulationId: 'simulare-2026-03-21',
    track: null,
    title: 'Simulare 1',
    scoreTotal: 90,
    scoreInfo: 45,
    scoreMate: 45,
    completedAt: FieldValue.serverTimestamp(),
    timeElapsed: 4800,
  };

  it('allows the owner to create, update, and delete their own simulation results', async () => {
    const db = testEnv.authenticatedContext(ALICE_UID).firestore();
    const ref = db.doc(`users/${ALICE_UID}/simulationResults/simulare-2026-03-21`);
    await assertSucceeds(ref.set(sampleResult, { merge: true }));
    await assertSucceeds(ref.update({ scoreTotal: 95 }));
    await assertSucceeds(ref.delete());
  });

  it('denies another signed-in user from writing someone else’s simulation results', async () => {
    const db = testEnv.authenticatedContext(BOB_UID).firestore();
    await assertFails(
      db.doc(`users/${ALICE_UID}/simulationResults/simulare-2026-03-21`).set(sampleResult, { merge: true }),
    );
  });

  it('denies an unauthenticated user from writing simulation results', async () => {
    const db = testEnv.unauthenticatedContext().firestore();
    await assertFails(
      db.doc(`users/${ALICE_UID}/simulationResults/simulare-2026-03-21`).set(sampleResult, { merge: true }),
    );
  });

  it('denies reads and writes on nested subcollections under simulationResults', async () => {
    await seedDoc(`users/${ALICE_UID}/simulationResults/simulare-2026-03-21/extra/doc1`, { x: 1 });
    const db = testEnv.authenticatedContext(ALICE_UID).firestore();
    await assertFails(db.doc(`users/${ALICE_UID}/simulationResults/simulare-2026-03-21/extra/doc1`).get());
    await assertFails(
      db.doc(`users/${ALICE_UID}/simulationResults/simulare-2026-03-21/extra/doc2`).set({ x: 2 }),
    );
  });
});

describe('videos/{id} — read', () => {
  beforeEach(async () => {
    await seedDoc('videos/free-video', { access: 'account', videoId: 'yt_free_1' });
    await seedDoc('videos/plus-video', { access: 'plus', videoId: 'yt_plus_1' });
    await seedDoc('users/free-user', { status: 'free' });
    await seedDoc('users/paid-user', { status: 'paid' });
    await seedDoc('users/cancelling-user', { status: 'pending_cancellation' });
  });

  it('allows a signed-in Free user to read account-level videos but denies plus videos', async () => {
    const db = testEnv.authenticatedContext('free-user').firestore();
    await assertSucceeds(db.doc('videos/free-video').get());
    await assertFails(db.doc('videos/plus-video').get());
  });

  it('allows a signed-in Paid user to read both account and plus videos', async () => {
    const db = testEnv.authenticatedContext('paid-user').firestore();
    await assertSucceeds(db.doc('videos/free-video').get());
    await assertSucceeds(db.doc('videos/plus-video').get());
  });

  it('allows a signed-in Pending-cancellation user to read both account and plus videos', async () => {
    const db = testEnv.authenticatedContext('cancelling-user').firestore();
    await assertSucceeds(db.doc('videos/free-video').get());
    await assertSucceeds(db.doc('videos/plus-video').get());
  });

  it('denies an unauthenticated user from reading any video', async () => {
    const db = testEnv.unauthenticatedContext().firestore();
    await assertFails(db.doc('videos/free-video').get());
    await assertFails(db.doc('videos/plus-video').get());
  });

  it('allows a signed-in user without a user doc to read account videos but denies plus videos', async () => {
    const db = testEnv.authenticatedContext('no-doc-user').firestore();
    await assertSucceeds(db.doc('videos/free-video').get());
    await assertFails(db.doc('videos/plus-video').get());
  });

  it.each(['trial', 'trial_pending'] as const)(
    'denies a user with legacy status %s from reading plus videos',
    async (status) => {
      await seedDoc(`users/legacy-${status}`, { status });
      const db = testEnv.authenticatedContext(`legacy-${status}`).firestore();
      await assertSucceeds(db.doc('videos/free-video').get());
      await assertFails(db.doc('videos/plus-video').get());
    },
  );
});

describe('videos/{id} — write', () => {
  beforeEach(async () => {
    await seedDoc('videos/free-video', { access: 'account', videoId: 'yt_free_1' });
    await seedDoc('users/paid-user', { status: 'paid' });
  });

  it('denies a Paid user from creating, updating, or deleting videos', async () => {
    const db = testEnv.authenticatedContext('paid-user').firestore();
    await assertFails(db.doc('videos/new-video').set({ access: 'account', videoId: 'yt_new' }));
    await assertFails(db.doc('videos/free-video').update({ videoId: 'yt_hacked' }));
    await assertFails(db.doc('videos/free-video').delete());
  });

  it('denies an unauthenticated user from writing videos', async () => {
    const db = testEnv.unauthenticatedContext().firestore();
    await assertFails(db.doc('videos/new-video').set({ access: 'account', videoId: 'yt_new' }));
  });
});

describe('other collections — denied', () => {
  beforeEach(async () => {
    await seedDoc('users/paid-user', { status: 'paid' });
    await seedDoc('other/doc1', { secret: true });
    await seedDoc('users/paid-user/private/doc1', { secret: true });
  });

  it('denies reads and writes on unlisted top-level collections', async () => {
    const paidDb = testEnv.authenticatedContext('paid-user').firestore();
    const unauthDb = testEnv.unauthenticatedContext().firestore();

    await assertFails(paidDb.doc('other/doc1').get());
    await assertFails(paidDb.doc('other/doc2').set({ x: 1 }));
    await assertFails(unauthDb.doc('other/doc1').get());
    await assertFails(unauthDb.doc('other/doc2').set({ x: 1 }));
  });

  it('denies reads and writes on unlisted subcollections under users/{uid}', async () => {
    const paidDb = testEnv.authenticatedContext('paid-user').firestore();
    await assertFails(paidDb.doc('users/paid-user/private/doc1').get());
    await assertFails(paidDb.doc('users/paid-user/private/doc2').set({ x: 1 }));
  });
});
