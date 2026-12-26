import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { BrowserContext, Page } from '@playwright/test';

import { TEST_PASSWORD } from './accounts';
import {
  BENCH_DATABASE_ID,
  BENCH_PROJECT_ID,
  expect,
  getEmulatedUserDoc,
  readEmulatorPorts,
  test,
  type FirestoreDocResponse,
} from './fixtures';

type FirestoreValue =
  | { stringValue: string }
  | { nullValue: null }
  | { booleanValue: boolean }
  | { timestampValue: string }
  | { arrayValue: { values: Array<{ stringValue: string }> } };

async function createAuthUser(email: string): Promise<string> {
  const { auth } = readEmulatorPorts();
  const res = await fetch(
    `http://127.0.0.1:${auth}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-api-key`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: TEST_PASSWORD, returnSecureToken: true }),
    },
  );
  if (!res.ok) throw new Error(`Auth emulator signUp failed (${res.status}): ${await res.text()}`);
  const data = (await res.json()) as { localId?: string };
  if (!data.localId) throw new Error('Auth emulator signUp returned no localId');
  return data.localId;
}

async function seedEmulatedUserDoc(uid: string, fields: Record<string, FirestoreValue>): Promise<void> {
  const { firestore } = readEmulatorPorts();
  const res = await fetch(
    `http://127.0.0.1:${firestore}/v1/projects/${BENCH_PROJECT_ID}/databases/${BENCH_DATABASE_ID}/documents/users/${uid}`,
    {
      method: 'PATCH',
      headers: {
        Authorization: 'Bearer owner',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ fields }),
    },
  );
  if (!res.ok) throw new Error(`Firestore emulator seed failed (${res.status}): ${await res.text()}`);
}

async function deleteEmulatedUserDoc(uid: string): Promise<void> {
  const { firestore } = readEmulatorPorts();
  await fetch(
    `http://127.0.0.1:${firestore}/v1/projects/${BENCH_PROJECT_ID}/databases/${BENCH_DATABASE_ID}/documents/users/${uid}`,
    {
      method: 'DELETE',
      headers: { Authorization: 'Bearer owner' },
    },
  );
}

function runMigrationScript(extraArgs: readonly string[] = []): string {
  const { firestore } = readEmulatorPorts();
  return execFileSync('node', ['scripts/migrate-gumroad-users.ts', ...extraArgs], {
    cwd: resolve('.'),
    encoding: 'utf8',
    env: {
      ...process.env,
      FIRESTORE_EMULATOR_HOST: `127.0.0.1:${firestore}`,
      GCLOUD_PROJECT: BENCH_PROJECT_ID,
    },
  });
}

function runScheduledExpiryJob(): void {
  const { firestore } = readEmulatorPorts();
  execFileSync(
    'node',
    [
      '-e',
      "const { expireFixedTermUsers } = require('./lib/trials.js'); expireFixedTermUsers.run({ scheduleTime: new Date().toISOString() }).then(() => process.exit(0), (err) => { console.error(err); process.exit(1); });",
    ],
    {
      cwd: resolve('functions'),
      encoding: 'utf8',
      env: {
        ...process.env,
        FIRESTORE_EMULATOR_HOST: `127.0.0.1:${firestore}`,
        GCLOUD_PROJECT: BENCH_PROJECT_ID,
      },
    },
  );
}

async function signInOnPage(page: Page, email: string): Promise<void> {
  await page.goto('/informatii');
  await page.locator('header').getByRole('button', { name: 'Sign Up' }).click();
  await page.locator('#auth-toggle').getByRole('button', { name: 'Log In' }).click();

  const loginPanel = page.locator('#auth-panel-login');
  await expect(loginPanel).toHaveClass(/active/);
  await loginPanel.getByLabel('Email').fill(email);
  await loginPanel.getByLabel('Parolă').fill(TEST_PASSWORD);
  await loginPanel.getByRole('button', { name: 'Autentifică-te' }).click();

  await expect(page.locator('#auth-modal-overlay')).not.toHaveClass(/open/, { timeout: 15_000 });
}

async function withSignedInPage(
  context: BrowserContext,
  email: string,
  fn: (page: Page) => Promise<void>,
): Promise<void> {
  const page = await context.newPage();
  try {
    await signInOnPage(page, email);
    await fn(page);
  } finally {
    await page.close();
  }
}

function hasNoGumroadFields(doc: FirestoreDocResponse | null): boolean {
  const keys = Object.keys(doc?.fields ?? {});
  return keys.every((key) => !key.toLowerCase().startsWith('gumroad'));
}

test('seeded Gumroad-era users keep their plan and simulations on /profil and /simulari after migration, and running twice is idempotent', async ({
  browser,
}) => {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const admitereEmail = `bench-gumroad-admitere-${suffix}@example.com`;
  const monthlyEmail = `bench-gumroad-monthly-${suffix}@example.com`;
  const simEmail = `bench-gumroad-sim-${suffix}@example.com`;

  const [admitereUid, monthlyUid, simUid] = await Promise.all([
    createAuthUser(admitereEmail),
    createAuthUser(monthlyEmail),
    createAuthUser(simEmail),
  ]);

  const fiveDaysAgo = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString();

  await Promise.all([
    seedEmulatedUserDoc(admitereUid, {
      email: { stringValue: admitereEmail },
      status: { stringValue: 'paid' },
      gumroadSaleId: { stringValue: 'sale-bench-adm' },
      gumroadProduct: { stringValue: 'student-plus-admitere' },
      gumroadSubscriptionId: { nullValue: null },
      accessUntil: { timestampValue: '2027-07-31T20:59:59.000Z' },
      paidAt: { timestampValue: fiveDaysAgo },
    }),
    seedEmulatedUserDoc(monthlyUid, {
      email: { stringValue: monthlyEmail },
      status: { stringValue: 'paid' },
      gumroadSaleId: { stringValue: 'sale-bench-mon' },
      gumroadProduct: { stringValue: 'student-plus-lunar' },
      gumroadSubscriptionId: { stringValue: 'sub-bench-mon' },
      paidAt: { timestampValue: fiveDaysAgo },
    }),
    seedEmulatedUserDoc(simUid, {
      email: { stringValue: simEmail },
      status: { stringValue: 'free' },
      gumroadSaleId: { stringValue: 'sale-bench-sim' },
      gumroadProduct: { stringValue: 'admiterepoli/simulare_09_05' },
      paidAt: { timestampValue: fiveDaysAgo },
      purchasedSimulations: {
        arrayValue: { values: [{ stringValue: 'admiterepoli/simulare_09_05' }] },
      },
    }),
  ]);

  const dryRunOutput = runMigrationScript(['--dry-run']);
  expect(dryRunOutput.length).toBeGreaterThan(0);
  const beforeRealRun = await getEmulatedUserDoc(admitereUid);
  expect(beforeRealRun?.fields?.['gumroadProduct']?.stringValue).toBe('student-plus-admitere');

  runMigrationScript();

  const [admitereAfter1, monthlyAfter1, simAfter1] = await Promise.all([
    getEmulatedUserDoc(admitereUid),
    getEmulatedUserDoc(monthlyUid),
    getEmulatedUserDoc(simUid),
  ]);

  expect(admitereAfter1?.fields?.['billing']?.stringValue).toBe('admitere');
  expect(admitereAfter1?.fields?.['status']?.stringValue).toBe('paid');
  expect(hasNoGumroadFields(admitereAfter1)).toBe(true);

  expect(monthlyAfter1?.fields?.['billing']?.stringValue).toBe('monthly');
  expect(monthlyAfter1?.fields?.['status']?.stringValue).toBe('pending_cancellation');
  expect(monthlyAfter1?.fields?.['accessUntil']?.timestampValue).toBeTruthy();
  expect(hasNoGumroadFields(monthlyAfter1)).toBe(true);

  expect(simAfter1?.fields?.['status']?.stringValue).toBe('free');
  expect(simAfter1?.fields?.['purchasedSimulations']?.arrayValue?.values?.map((v) => v.stringValue)).toEqual([
    'simulare_09_05',
  ]);
  expect(hasNoGumroadFields(simAfter1)).toBe(true);

  runMigrationScript();

  const [admitereAfter2, monthlyAfter2, simAfter2] = await Promise.all([
    getEmulatedUserDoc(admitereUid),
    getEmulatedUserDoc(monthlyUid),
    getEmulatedUserDoc(simUid),
  ]);
  expect(admitereAfter2?.fields).toEqual(admitereAfter1?.fields);
  expect(monthlyAfter2?.fields).toEqual(monthlyAfter1?.fields);
  expect(simAfter2?.fields).toEqual(simAfter1?.fields);

  const admitereCtx = await browser.newContext();
  try {
    await withSignedInPage(admitereCtx, admitereEmail, async (page) => {
      await page.goto('/profil');
      await expect(page.locator('#profile-plan-content')).toContainText('Student Plus · Până la Admitere', {
        timeout: 15_000,
      });
      await expect(page.locator('#profile-plan-content')).toContainText('Activ');

      await page.goto('/simulari');
      await expect(page.locator('#sim3-header .sim-lock-badge')).toHaveCount(0);
      await expect(page.locator('#sim4-header .sim-lock-badge')).toHaveCount(0);
    });
  } finally {
    await admitereCtx.close();
  }

  const monthlyCtx = await browser.newContext();
  try {
    await withSignedInPage(monthlyCtx, monthlyEmail, async (page) => {
      await page.goto('/profil');
      await expect(page.locator('#profile-plan-content')).toContainText('Student Plus · Lunar', {
        timeout: 15_000,
      });
      await expect(page.locator('#profile-plan-content')).toContainText('Expiră curând');
    });
  } finally {
    await monthlyCtx.close();
  }

  const simCtx = await browser.newContext();
  try {
    await withSignedInPage(simCtx, simEmail, async (page) => {
      await page.goto('/profil');
      await expect(page.locator('#profile-plan-content')).toContainText('Standard', { timeout: 15_000 });

      await page.goto('/simulari');
      await expect(page.locator('#sim3-header .sim-lock-badge')).toHaveCount(0);
      await expect(page.locator('#sim4-header .sim-lock-badge')).toHaveCount(1);
    });
  } finally {
    await simCtx.close();
  }
});

test('a migrated monthly user becomes Free after their accessUntil once the scheduled job runs', async ({
  page,
}) => {
  const email = `bench-gumroad-expire-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
  const uid = await createAuthUser(email);
  const twoMonthsAgo = new Date(Date.now() - 62 * 24 * 60 * 60 * 1000).toISOString();

  await seedEmulatedUserDoc(uid, {
    email: { stringValue: email },
    status: { stringValue: 'paid' },
    gumroadSaleId: { stringValue: 'sale-bench-expired-mon' },
    gumroadProduct: { stringValue: 'student-plus-lunar' },
    gumroadSubscriptionId: { stringValue: 'sub-bench-expired-mon' },
    paidAt: { timestampValue: twoMonthsAgo },
  });

  runMigrationScript();

  const migrated = await getEmulatedUserDoc(uid);
  expect(migrated?.fields?.['status']?.stringValue).toBe('pending_cancellation');
  expect(migrated?.fields?.['billing']?.stringValue).toBe('monthly');
  expect(migrated?.fields?.['accessUntil']?.timestampValue).toBeTruthy();

  runScheduledExpiryJob();

  const expired = await getEmulatedUserDoc(uid);
  expect(expired?.fields?.['status']?.stringValue).toBe('free');
  expect(expired?.fields?.['accessExpiredAt']?.timestampValue).toBeTruthy();

  await signInOnPage(page, email);
  await page.goto('/profil');
  await expect(page.locator('#profile-plan-content')).toContainText('Standard', { timeout: 15_000 });
});

test('migration script refuses paid accounts with unknown access end while still migrating valid accounts', async () => {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const brokenEmail = `bench-gumroad-broken-${suffix}@example.com`;
  const quarterlyEmail = `bench-gumroad-quarterly-${suffix}@example.com`;

  const [brokenUid, quarterlyUid] = await Promise.all([
    createAuthUser(brokenEmail),
    createAuthUser(quarterlyEmail),
  ]);

  const paidAt = new Date('2026-04-10T10:00:00.000Z').toISOString();
  await Promise.all([
    seedEmulatedUserDoc(brokenUid, {
      email: { stringValue: brokenEmail },
      status: { stringValue: 'paid' },
      gumroadSaleId: { stringValue: 'sale-broken' },
      gumroadProduct: { stringValue: 'student-plus-lunar' },
      gumroadSubscriptionId: { stringValue: 'sub-broken' },
    }),
    seedEmulatedUserDoc(quarterlyUid, {
      email: { stringValue: quarterlyEmail },
      status: { stringValue: 'paid' },
      gumroadSaleId: { stringValue: 'sale-quarterly' },
      gumroadProduct: { stringValue: 'student-plus' },
      gumroadSubscriptionId: { stringValue: 'sub-quarterly' },
      paidAt: { timestampValue: paidAt },
    }),
  ]);

  try {
    let exitError: unknown;
    try {
      runMigrationScript();
    } catch (error) {
      exitError = error;
    }
    expect(exitError).toBeDefined();

    const [brokenAfter, quarterlyAfter] = await Promise.all([
      getEmulatedUserDoc(brokenUid),
      getEmulatedUserDoc(quarterlyUid),
    ]);

    expect(brokenAfter?.fields?.['gumroadProduct']?.stringValue).toBe('student-plus-lunar');
    expect(brokenAfter?.fields?.['billing']).toBeUndefined();

    expect(quarterlyAfter?.fields?.['billing']?.stringValue).toBe('monthly');
    expect(quarterlyAfter?.fields?.['status']?.stringValue).toBe('pending_cancellation');
    expect(new Date(quarterlyAfter?.fields?.['accessUntil']?.timestampValue ?? '').toISOString()).toBe(
      '2026-07-10T10:00:00.000Z',
    );
    expect(hasNoGumroadFields(quarterlyAfter)).toBe(true);
  } finally {
    await deleteEmulatedUserDoc(brokenUid);
  }
});
