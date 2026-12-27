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

type Fields = Record<string, unknown>;

interface FirestoreEntry {
  database: string;
  rules: string;
}

interface FirebaseConfigFile {
  firestore: FirestoreEntry | FirestoreEntry[];
  emulators: Record<'hub' | 'logging' | 'firestore', { host: string; port: number }>;
}

function readConfig(path: string): FirebaseConfigFile {
  return JSON.parse(readFileSync(resolve(path), 'utf8')) as FirebaseConfigFile;
}

const { FieldValue, Timestamp } = firebase.firestore;
const RULES_EMULATORS = readConfig('firebase.rules-test.json').emulators;
const at = (iso: string) => Timestamp.fromDate(new Date(iso));

const ALICE = 'users/alice';
const NEW_USER: Fields = {
  email: 'Alice@Example.com',
  status: 'free',
  selectedPlan: 'standard',
  selectedBilling: 'monthly',
  createdAt: FieldValue.serverTimestamp(),
};
const FREE_USER: Fields = { ...NEW_USER, createdAt: at('2026-01-01T00:00:00Z') };
const SERVER_FIELDS: Fields = {
  paidAt: at('2026-01-02T00:00:00Z'),
  accessUntil: at('2027-04-05T20:59:59Z'),
  accessExpiredAt: at('2027-04-06T00:00:00Z'),
  billing: 'preadmitere',
  stripeCustomerId: 'cus_test_alice',
  stripeSubscriptionId: 'sub_test_alice',
  purchasedSimulations: ['simulare_09_05'],
};
const PAID_USER: Fields = {
  ...FREE_USER,
  ...SERVER_FIELDS,
  displayName: 'Alice',
  status: 'paid',
  selectedPlan: 'student-plus',
  selectedBilling: 'preadmitere',
};

let testEnv: RulesTestEnvironment;

beforeAll(async () => {
  firebase.firestore.setLogLevel('error');
  const { host, port } = RULES_EMULATORS.firestore;
  testEnv = await initializeTestEnvironment({
    projectId: 'demo-admiterepoli',
    firestore: { host, port, rules: readFileSync(resolve('firestore.rules'), 'utf8') },
  });
});

beforeEach(async () => {
  await testEnv.clearFirestore();
});

afterAll(async () => {
  await testEnv.cleanup();
});

const signedInAs = (uid: string) => testEnv.authenticatedContext(uid).firestore();
const signedOut = () => testEnv.unauthenticatedContext().firestore();
const aliceDoc = () => signedInAs('alice').doc(ALICE);

const STRANGERS = [
  { stranger: 'another signed-in user', open: () => signedInAs('bob') },
  { stranger: 'a signed-out visitor', open: signedOut },
];

async function seed(docs: Record<string, Fields>): Promise<void> {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    for (const [path, data] of Object.entries(docs)) await context.firestore().doc(path).set(data);
  });
}

describe('firebase.json and rules emulator config', () => {
  it('applies firestore.rules to the named database admiterepoli', () => {
    expect([readConfig('firebase.json').firestore].flat()).toContainEqual(
      expect.objectContaining({ database: 'admiterepoli', rules: 'firestore.rules' }),
    );
  });

  it('keeps the rules emulators off the bench ports', () => {
    const { firestore, hub, logging } = RULES_EMULATORS;
    for (const { port } of [firestore, hub, logging]) {
      expect(port).toBeTypeOf('number');
      expect([4321, 8080, 9099, 5001, 4400]).not.toContain(port);
    }
  });
});

describe('users/{uid} — owner', () => {
  it('reads their document, before and after it exists', async () => {
    await assertSucceeds(aliceDoc().get());
    await seed({ [ALICE]: PAID_USER });
    await assertSucceeds(aliceDoc().get());
  });

  it('cannot list the users collection', async () => {
    await assertFails(signedInAs('alice').collection('users').get());
  });

  it('cannot delete their document', async () => {
    await seed({ [ALICE]: PAID_USER });
    await assertFails(aliceDoc().delete());
  });
});

describe.each(STRANGERS)('users/{uid} — $stranger', ({ open }) => {
  it('cannot create the document', async () => {
    await assertFails(open().doc(ALICE).set(NEW_USER));
  });

  it('cannot read, update or delete it', async () => {
    await seed({ [ALICE]: PAID_USER });
    await assertFails(open().doc(ALICE).get());
    await assertFails(open().doc(ALICE).update({ displayName: 'Hacked' }));
    await assertFails(open().doc(ALICE).delete());
  });
});

describe('users/{uid} — create', () => {
  it.each<Fields>([
    {},
    { email: null },
    { selectedPlan: 'student-plus', selectedBilling: 'monthly' },
    { selectedPlan: 'student-plus', selectedBilling: 'preadmitere' },
    { selectedPlan: 'student-plus', selectedBilling: 'admitere' },
    { selectedPlan: 'standard', selectedBilling: 'preadmitere' },
    { selectedPlan: 'standard', selectedBilling: 'admitere' },
  ])('allows the first sign-in document with %j', async (change) => {
    await assertSucceeds(aliceDoc().set({ ...NEW_USER, ...change }));
  });

  it.each(Object.keys(NEW_USER))('denies a document without %s', async (field) => {
    const incomplete = Object.fromEntries(Object.entries(NEW_USER).filter(([key]) => key !== field));
    await assertFails(aliceDoc().set(incomplete));
  });

  it.each<Fields>([
    ...['paid', 'pending_cancellation', 'trial', 'trial_pending', ''].map((status) => ({ status })),
    ...Object.entries(SERVER_FIELDS).map(([key, value]) => ({ [key]: value })),
    { createdAt: at('2020-01-01T00:00:00Z') },
    { selectedPlan: 'premium' },
    { selectedBilling: 'yearly' },
    { email: 123 },
    { emailLower: 'alice@example.com' },
    { displayName: 'Alice' },
    { extraField: 'unexpected' },
  ])('denies a document with %j', async (change) => {
    await assertFails(aliceDoc().set({ ...NEW_USER, ...change }));
  });
});

describe('users/{uid} — update', () => {
  it.each<Fields>([
    { displayName: 'Ion Popescu' },
    { displayName: 'a'.repeat(100) },
    { displayName: 'ă'.repeat(100) },
    { selectedPlan: 'standard', selectedBilling: 'monthly' },
    { selectedPlan: 'student-plus', selectedBilling: 'admitere' },
    { email: 'new@example.com' },
    { email: null },
  ])('allows a Free and a Paid owner to save %j', async (patch) => {
    await seed({ [ALICE]: FREE_USER });
    await assertSucceeds(aliceDoc().set(patch, { merge: true }));
    await seed({ [ALICE]: PAID_USER });
    await assertSucceeds(aliceDoc().set(patch, { merge: true }));
  });

  it('allows a legacy Paid account without the newer fields to save a displayName', async () => {
    await seed({ [ALICE]: { email: 'legacy@example.com', status: 'paid' } });
    await assertSucceeds(aliceDoc().update({ displayName: 'Legacy User' }));
  });

  it.each<Fields>([
    { displayName: 'a'.repeat(101) },
    { displayName: 'ă'.repeat(101) },
    { displayName: 123 },
    { displayName: null },
    { selectedPlan: 'pro' },
    { selectedBilling: 'weekly' },
    { email: 42 },
    { status: 'paid' },
    { displayName: 'Alice', status: 'paid' },
    ...Object.entries(SERVER_FIELDS).map(([key, value]) => ({ [key]: value })),
    { createdAt: at('2025-01-01T00:00:00Z') },
    { emailLower: 'forged@example.com' },
    { madeUpKey: 'anything' },
  ])('denies the owner saving %j', async (patch) => {
    await seed({ [ALICE]: FREE_USER });
    await assertFails(aliceDoc().update(patch));
  });

  it.each(Object.keys(PAID_USER).filter((key) => key !== 'createdAt'))(
    'denies a Paid owner deleting %s',
    async (key) => {
      await seed({ [ALICE]: PAID_USER });
      await assertFails(aliceDoc().update({ [key]: FieldValue.delete() }));
    },
  );

  it('denies a Paid owner replacing the document with one without server fields', async () => {
    await seed({ [ALICE]: PAID_USER });
    await assertFails(aliceDoc().set(NEW_USER));
  });
});

describe('users/{uid}/simulationResults/{id}', () => {
  const RESULTS = `${ALICE}/simulationResults`;
  const RESULT = `${RESULTS}/simulare-2026-03-21`;
  const RESULT_FIELDS: Fields = {
    simulationId: 'simulare-2026-03-21',
    track: null,
    title: 'Simulare 1',
    scoreTotal: 90,
    scoreInfo: 45,
    scoreMate: 45,
    completedAt: at('2026-03-21T10:00:00Z'),
    timeElapsed: 4800,
  };

  it('allows the owner to save, read, list, update and delete a result', async () => {
    const db = signedInAs('alice');
    await assertSucceeds(
      db.doc(RESULT).set({ ...RESULT_FIELDS, completedAt: FieldValue.serverTimestamp() }, { merge: true }),
    );
    await assertSucceeds(db.doc(RESULT).get());
    await assertSucceeds(db.collection(RESULTS).get());
    await assertSucceeds(db.doc(RESULT).update({ scoreTotal: 95 }));
    await assertSucceeds(db.doc(RESULT).delete());
  });

  it.each(STRANGERS)('denies $stranger every read and write', async ({ open }) => {
    await seed({ [RESULT]: RESULT_FIELDS });
    await assertFails(open().doc(RESULT).get());
    await assertFails(open().collection(RESULTS).get());
    await assertFails(open().doc(RESULT).set(RESULT_FIELDS, { merge: true }));
  });

  it('denies the owner anything nested below a result', async () => {
    await seed({ [`${RESULT}/extra/doc1`]: { x: 1 } });
    await assertFails(signedInAs('alice').doc(`${RESULT}/extra/doc1`).get());
    await assertFails(signedInAs('alice').doc(`${RESULT}/extra/doc2`).set({ x: 2 }));
  });
});

describe('videos/{id}', () => {
  beforeEach(async () => {
    await seed({
      'videos/free-video': { access: 'account', videoId: 'yt_free_1' },
      'videos/plus-video': { access: 'plus', videoId: 'yt_plus_1' },
    });
  });

  it.each([
    { status: 'paid', assertPlus: assertSucceeds },
    { status: 'pending_cancellation', assertPlus: assertSucceeds },
    { status: 'free', assertPlus: assertFails },
    { status: 'trial', assertPlus: assertFails },
    { status: 'trial_pending', assertPlus: assertFails },
    { status: undefined, assertPlus: assertFails },
  ])('$status: account videos always, plus videos only with Student Plus', async ({ status, assertPlus }) => {
    if (status) await seed({ [ALICE]: { status } });
    await assertSucceeds(signedInAs('alice').doc('videos/free-video').get());
    await assertPlus(signedInAs('alice').doc('videos/plus-video').get());
  });

  it('denies a signed-out visitor every video', async () => {
    await assertFails(signedOut().doc('videos/free-video').get());
    await assertFails(signedOut().doc('videos/plus-video').get());
  });

  it('denies writes, even to a Paid user', async () => {
    await seed({ [ALICE]: { status: 'paid' } });
    for (const db of [signedInAs('alice'), signedOut()]) {
      await assertFails(db.doc('videos/new-video').set({ access: 'account', videoId: 'yt_new' }));
      await assertFails(db.doc('videos/free-video').update({ videoId: 'yt_hacked' }));
      await assertFails(db.doc('videos/free-video').delete());
    }
  });
});

describe('paths the rules do not list', () => {
  it.each(['other', `${ALICE}/private`])('denies reads and writes in %s', async (collection) => {
    await seed({ [ALICE]: { status: 'paid' }, [`${collection}/doc1`]: { secret: true } });
    for (const db of [signedInAs('alice'), signedOut()]) {
      await assertFails(db.doc(`${collection}/doc1`).get());
      await assertFails(db.doc(`${collection}/doc2`).set({ x: 1 }));
    }
  });
});
