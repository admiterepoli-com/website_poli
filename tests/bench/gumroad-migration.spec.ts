import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';

import { TEST_PASSWORD } from './accounts';
import {
  BENCH_PROJECT_ID,
  deleteUserDoc,
  expect,
  patchUserFields,
  readEmulatorPorts,
  readUserFields,
  test,
  type FirestoreValue,
} from './fixtures';

const DAY_MS = 24 * 60 * 60 * 1000;

interface GumroadBuyer {
  status?: string;
  product: string;
  subscriptionId?: string;
  paidDaysAgo?: number;
  fields?: Record<string, FirestoreValue>;
}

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

async function seedGumroadBuyer({
  status = 'paid',
  product,
  subscriptionId,
  paidDaysAgo,
  fields = {},
}: GumroadBuyer): Promise<{ email: string; uid: string }> {
  const email = `bench-gumroad-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
  const uid = await createAuthUser(email);
  await patchUserFields(uid, {
    email: { stringValue: email },
    status: { stringValue: status },
    gumroadSaleId: { stringValue: `sale-${uid}` },
    gumroadProduct: { stringValue: product },
    gumroadSubscriptionId: subscriptionId ? { stringValue: subscriptionId } : { nullValue: null },
    ...(paidDaysAgo !== undefined && {
      paidAt: { timestampValue: new Date(Date.now() - paidDaysAgo * DAY_MS).toISOString() },
    }),
    ...fields,
  });
  return { email, uid };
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

async function expectPlanOnProfile(page: Page, texts: readonly string[]): Promise<void> {
  await page.goto('/profil');
  for (const text of texts) {
    await expect(page.locator('#profile-plan-content')).toContainText(text, { timeout: 15_000 });
  }
}

async function expectSimulationLocks(page: Page, locks: { sim3: number; sim4: number }): Promise<void> {
  await page.goto('/simulari');
  await expect(page.locator('#sim3-header .sim-lock-badge')).toHaveCount(locks.sim3);
  await expect(page.locator('#sim4-header .sim-lock-badge')).toHaveCount(locks.sim4);
}

test('migrated Gumroad buyers keep their plan and simulations, and a second run changes nothing', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const [admitere, lunar, simulation] = await Promise.all([
    seedGumroadBuyer({
      product: 'student-plus-admitere',
      paidDaysAgo: 5,
      fields: { accessUntil: { timestampValue: '2027-07-31T20:59:59Z' } },
    }),
    seedGumroadBuyer({ product: 'student-plus-lunar', subscriptionId: 'sub-bench', paidDaysAgo: 5 }),
    seedGumroadBuyer({
      status: 'free',
      product: 'admiterepoli/simulare_09_05',
      paidDaysAgo: 5,
      fields: {
        purchasedSimulations: { arrayValue: { values: [{ stringValue: 'admiterepoli/simulare_09_05' }] } },
      },
    }),
  ]);
  const readAll = () => Promise.all([admitere, lunar, simulation].map(({ uid }) => readUserFields(uid)));

  const seeded = await readAll();
  expect(runMigrationScript(['--dry-run'])).toContain(admitere.uid);
  expect(await readAll()).toEqual(seeded);

  runMigrationScript();
  const migrated = await readAll();
  expect(migrated).toMatchObject([
    { billing: 'admitere', status: 'paid' },
    { billing: 'monthly', status: 'pending_cancellation', accessUntil: expect.any(String) },
    { status: 'free', purchasedSimulations: ['simulare_09_05'] },
  ]);
  expect(migrated.flatMap(Object.keys).filter((field) => field.startsWith('gumroad'))).toEqual([]);

  runMigrationScript();
  expect(await readAll()).toEqual(migrated);

  const checks = [
    {
      email: admitere.email,
      check: async (page: Page) => {
        await expectPlanOnProfile(page, ['Student Plus · Până la Admitere', 'Activ']);
        await expectSimulationLocks(page, { sim3: 0, sim4: 0 });
      },
    },
    {
      email: lunar.email,
      check: (page: Page) => expectPlanOnProfile(page, ['Student Plus · Lunar', 'Expiră curând']),
    },
    {
      email: simulation.email,
      check: async (page: Page) => {
        await expectPlanOnProfile(page, ['Standard']);
        await expectSimulationLocks(page, { sim3: 0, sim4: 1 });
      },
    },
  ];
  for (const { email, check } of checks) {
    const context = await browser.newContext();
    const page = await context.newPage();
    await signInOnPage(page, email);
    await check(page);
    await context.close();
  }
});

test('the scheduled job makes a migrated Lunar buyer Free after their access ends', async ({ page }) => {
  const { email, uid } = await seedGumroadBuyer({
    product: 'student-plus-lunar',
    subscriptionId: 'sub-bench-expired',
    paidDaysAgo: 62,
  });

  runMigrationScript();
  expect(await readUserFields(uid)).toMatchObject({ status: 'pending_cancellation', billing: 'monthly' });

  runScheduledExpiryJob();
  expect(await readUserFields(uid)).toMatchObject({ status: 'free', accessExpiredAt: expect.any(String) });

  await signInOnPage(page, email);
  await expectPlanOnProfile(page, ['Standard']);
});

test('the migration skips a buyer whose access end is unknown, migrates the others, and fails', async () => {
  const [broken, valid] = await Promise.all([
    seedGumroadBuyer({ product: 'student-plus-lunar', subscriptionId: 'sub-broken' }),
    seedGumroadBuyer({ product: 'student-plus', subscriptionId: 'sub-valid', paidDaysAgo: 5 }),
  ]);
  const seededBroken = await readUserFields(broken.uid);

  try {
    expect(() => runMigrationScript()).toThrow(/1 users were not migrated/);
    expect(await readUserFields(broken.uid)).toEqual(seededBroken);
    expect(await readUserFields(valid.uid)).toMatchObject({
      billing: 'monthly',
      status: 'pending_cancellation',
    });
  } finally {
    await deleteUserDoc(broken.uid);
  }
});
