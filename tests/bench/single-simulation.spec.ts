import type { Frame, Page } from '@playwright/test';

import { benchSiteUrl, runningBenchPorts } from '../../scripts/bench-ports';
import {
  BENCH_PROJECT_ID,
  expect,
  findAuthUidByEmail,
  getEmulatedUserDoc,
  readEmulatorPorts,
  test,
} from './fixtures';

const TEST_PASSWORD = 'TestParola123!';
const TEST_SIMULATION_ID = 'simulation_test';
const TEST_SIMULATION_PATH = '/simulare-test';

async function signUpFreeAccount(page: Page): Promise<{ email: string; uid: string }> {
  const email = `bench-sim-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;

  await page.goto('/informatii');
  await page.locator('header').getByRole('button', { name: 'Sign Up' }).click();

  const registerPanel = page.locator('#auth-panel-register');
  await expect(registerPanel).toHaveClass(/active/);

  await registerPanel.getByLabel('Email').fill(email);
  await registerPanel.getByLabel('Parolă').fill(TEST_PASSWORD);
  await registerPanel.getByRole('button', { name: 'Creează cont' }).click();

  await expect(page.getByRole('heading', { name: 'Alege planul tău' })).toBeVisible({ timeout: 15_000 });

  let uid: string | null = null;
  await expect
    .poll(
      async () => {
        uid = await findAuthUidByEmail(email);
        return uid;
      },
      { timeout: 15_000 },
    )
    .not.toBeNull();

  await page.locator('#auth-close-btn').click();
  return { email, uid: uid as string };
}

async function signInForIdToken(email: string, password: string): Promise<string> {
  const { auth } = readEmulatorPorts();
  const res = await fetch(
    `http://127.0.0.1:${auth}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-api-key`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    },
  );
  if (!res.ok) throw new Error(`Auth emulator sign-in failed (${res.status})`);
  const data = (await res.json()) as { idToken?: string };
  if (!data.idToken) throw new Error('Auth emulator returned no idToken');
  return data.idToken;
}

async function callCreateCheckoutSession(
  idToken: string,
  payload: { simulationId: string; cancelPath: string },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const { functions } = readEmulatorPorts();
  const res = await fetch(
    `http://127.0.0.1:${functions}/${BENCH_PROJECT_ID}/us-central1/createCheckoutSession`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ data: payload }),
    },
  );
  const body = (await res.json()) as Record<string, unknown>;
  return { status: res.status, body };
}

async function findPaymentFormFrame(page: Page): Promise<Frame> {
  let paymentFrame: Frame | null = null;
  await expect
    .poll(
      async () => {
        for (const frame of page.frames()) {
          const cardInput = frame.getByRole('textbox', { name: /Număr card|Card number/i });
          if (await cardInput.isVisible().catch(() => false)) {
            paymentFrame = frame;
            return true;
          }
        }
        return false;
      },
      { timeout: 25_000, intervals: [250, 500, 1000] },
    )
    .toBe(true);
  return paymentFrame as Frame;
}

async function fillStripeCard(frame: Frame, cardNumber: string): Promise<void> {
  const cardInput = frame.getByRole('textbox', { name: /Număr card|Card number/i });
  await expect(cardInput).toBeVisible({ timeout: 20_000 });
  await cardInput.fill(cardNumber);
  await frame.getByRole('textbox', { name: /Expirare|Expiration/i }).fill('12 / 30');
  await frame.getByRole('textbox', { name: /Cod de securitate|CVC|Security code/i }).fill('123');

  const nameInput = frame.getByRole('textbox', { name: /Numele cardului|Name on card|Full name/i });
  if (await nameInput.isVisible()) {
    await nameInput.fill('Elev Test');
  }
}

async function tickWithdrawalConsent(frame: Frame): Promise<void> {
  const consentCheckbox = frame.getByRole('checkbox', { name: /Termenii și condițiile/i });
  await expect(consentCheckbox).toBeVisible({ timeout: 15_000 });
  await expect
    .poll(
      async () => {
        if (await consentCheckbox.isChecked()) return true;
        await consentCheckbox.click().catch(() => {});
        return await consentCheckbox.isChecked();
      },
      { timeout: 15_000, intervals: [250, 500, 1000] },
    )
    .toBe(true);
}

function readPurchasedSimulations(userDoc: Awaited<ReturnType<typeof getEmulatedUserDoc>>): string[] {
  const values = userDoc?.fields?.['purchasedSimulations']?.arrayValue?.values ?? [];
  return values.map((entry) => entry.stringValue).filter((id): id is string => typeof id === 'string');
}

test('Free account buys the test simulation with 4242, returns, and the simulation opens; buying it again is refused', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const { email, uid } = await signUpFreeAccount(page);

  await page.goto(TEST_SIMULATION_PATH);
  const gate = page.locator('#exam-gate');
  await expect(gate).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('#exam-content')).toBeHidden();

  await gate
    .getByRole('button', { name: /Cumpără/i })
    .first()
    .click();
  await page.waitForURL(/^https:\/\/checkout\.stripe\.com\//, { timeout: 30_000 });

  const paymentFrame = await findPaymentFormFrame(page);
  await fillStripeCard(paymentFrame, '4242 4242 4242 4242');
  await tickWithdrawalConsent(paymentFrame);
  await paymentFrame.getByRole('button', { name: /^Plătiți|^Pay/i }).click();

  await page.waitForURL(`${benchSiteUrl(runningBenchPorts())}/**`, { timeout: 45_000 });

  let purchased: string[] = [];
  await expect
    .poll(
      async () => {
        const userDoc = await getEmulatedUserDoc(uid);
        purchased = readPurchasedSimulations(userDoc);
        return purchased;
      },
      { timeout: 30_000, intervals: [500, 1000] },
    )
    .toEqual([TEST_SIMULATION_ID]);

  const userDoc = await getEmulatedUserDoc(uid);
  expect(userDoc?.fields?.['status']?.stringValue).toBe('free');
  expect(userDoc?.fields?.['billing']).toBeUndefined();

  if (!new URL(page.url()).pathname.startsWith(TEST_SIMULATION_PATH)) {
    await page.goto(TEST_SIMULATION_PATH);
  }
  await expect(page.locator('#exam-content')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('#exam-gate')).toBeHidden();

  const idToken = await signInForIdToken(email, TEST_PASSWORD);
  const retry = await callCreateCheckoutSession(idToken, {
    simulationId: TEST_SIMULATION_ID,
    cancelPath: TEST_SIMULATION_PATH,
  });
  expect(retry.status).toBeGreaterThanOrEqual(400);
  const error = retry.body['error'] as { status?: string } | undefined;
  expect(error?.status).toBe('FAILED_PRECONDITION');
});
