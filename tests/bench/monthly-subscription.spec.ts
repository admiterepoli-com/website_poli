import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import type { Frame, Page } from '@playwright/test';
import Stripe from 'stripe';

import {
  BENCH_DATABASE_ID,
  BENCH_PROJECT_ID,
  expect,
  findAuthUidByEmail,
  getEmulatedUserDoc,
  readEmulatorPorts,
  test,
} from './fixtures';

const DAY_SECONDS = 24 * 60 * 60;

function readTestStripeClient(): Stripe {
  let key = process.env['STRIPE_SECRET_KEY'];
  if (!key) {
    const secretsPath = resolve('functions/.secret.local');
    if (existsSync(secretsPath)) {
      key = parseEnv(readFileSync(secretsPath, 'utf8'))['STRIPE_SECRET_KEY'];
    }
  }
  if (!key || !/^[sr]k_test_/.test(key)) {
    throw new Error('Expected a Stripe test key in STRIPE_SECRET_KEY or functions/.secret.local');
  }
  return new Stripe(key);
}

function formatRoDate(isoTimestamp: string): string {
  return new Date(isoTimestamp).toLocaleDateString('ro-RO', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

async function patchEmulatedUserCustomerId(uid: string, customerId: string): Promise<void> {
  const { firestore } = readEmulatorPorts();
  const res = await fetch(
    `http://127.0.0.1:${firestore}/v1/projects/${BENCH_PROJECT_ID}/databases/${BENCH_DATABASE_ID}/documents/users/${uid}?updateMask.fieldPaths=stripeCustomerId`,
    {
      method: 'PATCH',
      headers: {
        Authorization: 'Bearer owner',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        fields: { stripeCustomerId: { stringValue: customerId } },
      }),
    },
  );
  if (!res.ok) {
    throw new Error(`Failed to patch users/${uid} in Firestore emulator: ${res.status}`);
  }
}

async function advanceTestClock(stripe: Stripe, clockId: string, frozenTime: number): Promise<void> {
  await stripe.testHelpers.testClocks.advance(clockId, { frozen_time: frozenTime });
  await expect
    .poll(
      async () => {
        const clock = await stripe.testHelpers.testClocks.retrieve(clockId);
        return clock.status;
      },
      { timeout: 90_000, intervals: [1000, 2000] },
    )
    .toBe('ready');
}

async function signUpToPlanPicker(page: Page, label: string): Promise<{ email: string; uid: string }> {
  const email = `bench-monthly-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;

  await page.goto('/informatii');
  await page.locator('header').getByRole('button', { name: 'Sign Up' }).click();

  const registerPanel = page.locator('#auth-panel-register');
  await expect(registerPanel).toHaveClass(/active/);

  await registerPanel.getByLabel('Email').fill(email);
  await registerPanel.getByLabel('Parolă').fill('TestParola123!');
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

  return { email, uid: uid as string };
}

async function startMonthlyCheckoutFromPlanPicker(page: Page): Promise<void> {
  await page.locator('#plan-toggle').getByRole('button', { name: 'Lunar', exact: true }).click();
  await page.locator('.plan-card[data-plan="student-plus"]').click();
  await page.getByRole('button', { name: 'Începe acum' }).click();
  await page.waitForURL(/^https:\/\/checkout\.stripe\.com\//, { timeout: 30_000 });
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

async function completeMonthlyCheckoutWith4242(page: Page): Promise<void> {
  const frame = await findPaymentFormFrame(page);
  await frame.getByRole('textbox', { name: /Număr card|Card number/i }).fill('4242 4242 4242 4242');
  await frame.getByRole('textbox', { name: /Expirare|Expiration/i }).fill('12 / 30');
  await frame.getByRole('textbox', { name: /Cod de securitate|CVC|Security code/i }).fill('123');

  const nameInput = frame.getByRole('textbox', { name: /Numele cardului|Name on card|Full name/i });
  if (await nameInput.isVisible()) {
    await nameInput.fill('Elev Test');
  }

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

  await frame
    .getByRole('button', { name: /^Plată și abonare|^Abonați-vă|^Subscribe|^Plătiți|^Pay/i })
    .click();
  await page.waitForURL(/\/profil/, { timeout: 45_000 });
}

async function subscribeOnTestClock(
  page: Page,
  stripe: Stripe,
  label: string,
): Promise<{
  uid: string;
  clockId: string;
  customerId: string;
  subscriptionId: string;
  accessUntilIso: string;
}> {
  const nowSec = Math.floor(Date.now() / 1000);
  const clock = await stripe.testHelpers.testClocks.create({
    frozen_time: nowSec,
    name: `bench-monthly-${label}`,
  });

  try {
    const { email, uid } = await signUpToPlanPicker(page, label);
    const customer = await stripe.customers.create({
      email,
      test_clock: clock.id,
      metadata: { uid },
    });
    await patchEmulatedUserCustomerId(uid, customer.id);

    await startMonthlyCheckoutFromPlanPicker(page);
    await completeMonthlyCheckoutWith4242(page);

    let accessUntilIso = '';
    let subscriptionId = '';
    await expect
      .poll(
        async () => {
          const doc = await getEmulatedUserDoc(uid);
          const status = doc?.fields?.['status']?.stringValue;
          const subId = doc?.fields?.['stripeSubscriptionId']?.stringValue ?? '';
          const until = doc?.fields?.['accessUntil']?.timestampValue ?? '';
          if (status === 'paid' && subId.startsWith('sub_') && until) {
            subscriptionId = subId;
            accessUntilIso = until;
            return true;
          }
          return false;
        },
        { timeout: 30_000, intervals: [500, 1000] },
      )
      .toBe(true);

    return { uid, clockId: clock.id, customerId: customer.id, subscriptionId, accessUntilIso };
  } catch (error) {
    await stripe.testHelpers.testClocks.del(clock.id).catch(() => {});
    throw error;
  }
}

test('new account subscribes to Lunar with 4242 and ends on /profil as Paid with the next renewal date shown', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const { uid } = await signUpToPlanPicker(page, 'signup');
  await startMonthlyCheckoutFromPlanPicker(page);
  await completeMonthlyCheckoutWith4242(page);

  const planCard = page.locator('#profile-plan-content');
  await expect(planCard).toContainText('Student Plus · Lunar', { timeout: 30_000 });

  const userDoc = await getEmulatedUserDoc(uid);
  expect(userDoc?.fields?.['status']?.stringValue).toBe('paid');
  expect(userDoc?.fields?.['billing']?.stringValue).toBe('monthly');
  expect(userDoc?.fields?.['stripeCustomerId']?.stringValue).toMatch(/^cus_/);
  expect(userDoc?.fields?.['stripeSubscriptionId']?.stringValue).toMatch(/^sub_/);

  const accessUntilIso = userDoc?.fields?.['accessUntil']?.timestampValue;
  expect(accessUntilIso).toBeTruthy();
  await expect(planCard).toContainText(formatRoDate(accessUntilIso as string));

  const manageControl = planCard
    .getByRole('button', { name: /Gestionează/i })
    .or(planCard.getByRole('link', { name: /Gestionează/i }))
    .first();
  await expect(manageControl).toBeVisible();
});

test('advancing a Stripe test clock past one month renews the subscription and moves accessUntil forward', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const stripe = readTestStripeClient();
  const { uid, clockId, accessUntilIso } = await subscribeOnTestClock(page, stripe, 'renew');

  try {
    const initialUntilMs = Date.parse(accessUntilIso);
    const afterOneMonthSec = Math.floor(initialUntilMs / 1000) + DAY_SECONDS;
    await advanceTestClock(stripe, clockId, afterOneMonthSec);

    let renewedUntilIso = '';
    await expect
      .poll(
        async () => {
          const doc = await getEmulatedUserDoc(uid);
          const status = doc?.fields?.['status']?.stringValue;
          const until = doc?.fields?.['accessUntil']?.timestampValue ?? '';
          if (status === 'paid' && until && Date.parse(until) > initialUntilMs) {
            renewedUntilIso = until;
            return true;
          }
          return false;
        },
        { timeout: 45_000, intervals: [1000, 2000] },
      )
      .toBe(true);

    await page.reload();
    const planCard = page.locator('#profile-plan-content');
    await expect(planCard).toContainText('Student Plus · Lunar', { timeout: 15_000 });
    await expect(planCard).toContainText(formatRoDate(renewedUntilIso));
  } finally {
    await stripe.testHelpers.testClocks.del(clockId).catch(() => {});
  }
});

test('cancelling in the Customer Portal gives Pending cancellation with the right date, then Free after period end', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const stripe = readTestStripeClient();
  const { uid, clockId, accessUntilIso } = await subscribeOnTestClock(page, stripe, 'cancel');

  try {
    const planCard = page.locator('#profile-plan-content');
    await expect(planCard).toContainText('Student Plus · Lunar', { timeout: 30_000 });

    const manageControl = planCard
      .getByRole('button', { name: /Gestionează/i })
      .or(planCard.getByRole('link', { name: /Gestionează/i }))
      .first();
    await manageControl.click();

    await page.waitForURL(/^https:\/\/billing\.stripe\.com\//, { timeout: 30_000 });

    const subscriptionLink = page.getByRole('link', { name: /Student Plus Lunar/ }).first();
    await expect(subscriptionLink).toBeVisible({ timeout: 20_000 });
    await subscriptionLink.click();

    const cancelControl = page
      .getByRole('link', {
        name: /Anulare plan|Anulează abonamentul|Anulează planul|Cancel subscription|Cancel plan/i,
      })
      .or(
        page.getByRole('button', {
          name: /Anulare plan|Anulează abonamentul|Anulează planul|Cancel subscription|Cancel plan/i,
        }),
      )
      .first();
    await expect(cancelControl).toBeVisible({ timeout: 20_000 });
    await cancelControl.click();

    const confirmCancelButton = page
      .getByRole('button', {
        name: /Cancel subscription|Cancel plan|Confirm|Anulare plan|Anulează abonamentul|Anulează planul|Confirmă/i,
      })
      .last();
    await expect(confirmCancelButton).toBeVisible({ timeout: 15_000 });
    await confirmCancelButton.click();

    await expect
      .poll(
        async () => {
          const doc = await getEmulatedUserDoc(uid);
          return doc?.fields?.['status']?.stringValue;
        },
        { timeout: 45_000, intervals: [1000, 2000] },
      )
      .toBe('pending_cancellation');

    await page.goto('/profil');
    await expect(planCard).toContainText('Expiră curând', { timeout: 20_000 });
    await expect(planCard).toContainText(formatRoDate(accessUntilIso));

    const pastPeriodEndSec = Math.floor(Date.parse(accessUntilIso) / 1000) + DAY_SECONDS;
    await advanceTestClock(stripe, clockId, pastPeriodEndSec);

    await expect
      .poll(
        async () => {
          const doc = await getEmulatedUserDoc(uid);
          return doc?.fields?.['status']?.stringValue;
        },
        { timeout: 45_000, intervals: [1000, 2000] },
      )
      .toBe('free');

    await page.reload();
    await expect(planCard).toContainText('Standard', { timeout: 15_000 });
  } finally {
    await stripe.testHelpers.testClocks.del(clockId).catch(() => {});
  }
});

test('a renewal whose card fails gives Free once Stripe retries end on a test clock', async ({ page }) => {
  test.setTimeout(240_000);
  const stripe = readTestStripeClient();
  const { uid, clockId, customerId, subscriptionId, accessUntilIso } = await subscribeOnTestClock(
    page,
    stripe,
    'failed-renewal',
  );

  try {
    const failingPm = await stripe.paymentMethods.attach('pm_card_chargeCustomerFail', {
      customer: customerId,
    });
    await stripe.customers.update(customerId, {
      invoice_settings: { default_payment_method: failingPm.id },
    });
    await stripe.subscriptions.update(subscriptionId, {
      default_payment_method: failingPm.id,
    });

    let targetSec = Math.floor(Date.parse(accessUntilIso) / 1000) + DAY_SECONDS;
    for (let step = 0; step < 5; step++) {
      await advanceTestClock(stripe, clockId, targetSec);
      const doc = await getEmulatedUserDoc(uid);
      if (doc?.fields?.['status']?.stringValue === 'free') break;
      targetSec += 10 * DAY_SECONDS;
    }

    await expect
      .poll(
        async () => {
          const doc = await getEmulatedUserDoc(uid);
          return doc?.fields?.['status']?.stringValue;
        },
        { timeout: 45_000, intervals: [1000, 2000] },
      )
      .toBe('free');
  } finally {
    await stripe.testHelpers.testClocks.del(clockId).catch(() => {});
  }
});
