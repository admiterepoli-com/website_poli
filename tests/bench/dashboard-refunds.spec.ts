import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import type { Frame, Page } from '@playwright/test';
import Stripe from 'stripe';

import { expect, findAuthUidByEmail, getEmulatedUserDoc, test } from './fixtures';

const TEST_PASSWORD = 'TestParola123!';
const TEST_SIMULATION_ID = 'simulation_test';
const TEST_SIMULATION_PATH = '/simulare-test';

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

async function signUpToPlanPicker(page: Page, label: string): Promise<{ email: string; uid: string }> {
  const email = `bench-refund-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;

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

  return { email, uid: uid as string };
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

async function completeCheckoutWith4242(page: Page, returnUrlPattern: RegExp): Promise<void> {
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
  await page.waitForURL(returnUrlPattern, { timeout: 45_000 });
}

async function buyPlan(
  page: Page,
  billing: 'admitere' | 'monthly',
  label: string,
): Promise<{ uid: string; customerId: string; subscriptionId: string | undefined }> {
  const { uid } = await signUpToPlanPicker(page, label);
  const toggleLabel = billing === 'admitere' ? 'Admitere' : 'Lunar';
  await page.locator('#plan-toggle').getByRole('button', { name: toggleLabel, exact: true }).click();
  await page.locator('.plan-card[data-plan="student-plus"]').click();
  await page.getByRole('button', { name: 'Începe acum' }).click();
  await page.waitForURL(/^https:\/\/checkout\.stripe\.com\//, { timeout: 30_000 });

  await completeCheckoutWith4242(page, /\/profil/);

  let customerId = '';
  let subscriptionId: string | undefined;
  await expect
    .poll(
      async () => {
        const doc = await getEmulatedUserDoc(uid);
        const status = doc?.fields?.['status']?.stringValue;
        const storedBilling = doc?.fields?.['billing']?.stringValue;
        const cus = doc?.fields?.['stripeCustomerId']?.stringValue ?? '';
        const sub = doc?.fields?.['stripeSubscriptionId']?.stringValue;
        if (
          status === 'paid' &&
          storedBilling === billing &&
          cus.startsWith('cus_') &&
          (billing !== 'monthly' || Boolean(sub?.startsWith('sub_')))
        ) {
          customerId = cus;
          subscriptionId = sub;
          return true;
        }
        return false;
      },
      { timeout: 30_000, intervals: [500, 1000] },
    )
    .toBe(true);

  return { uid, customerId, subscriptionId };
}

async function findSucceededCharge(stripe: Stripe, customerId: string): Promise<Stripe.Charge> {
  let found: Stripe.Charge | undefined;
  await expect
    .poll(
      async () => {
        const charges = await stripe.charges.list({ customer: customerId, limit: 5 });
        found = charges.data.find((charge) => charge.status === 'succeeded');
        return Boolean(found);
      },
      { timeout: 20_000, intervals: [500, 1000] },
    )
    .toBe(true);
  return found as Stripe.Charge;
}

function readPurchasedSimulations(userDoc: Awaited<ReturnType<typeof getEmulatedUserDoc>>): string[] {
  const values = userDoc?.fields?.['purchasedSimulations']?.arrayValue?.values ?? [];
  return values.map((entry) => entry.stringValue).filter((id): id is string => typeof id === 'string');
}

test('after buying Admitere, a full refund through the API makes the account Free', async ({ page }) => {
  test.setTimeout(120_000);
  const stripe = readTestStripeClient();
  const { uid, customerId } = await buyPlan(page, 'admitere', 'admitere-full');

  const charge = await findSucceededCharge(stripe, customerId);
  await stripe.refunds.create({ charge: charge.id });

  await expect
    .poll(
      async () => {
        const doc = await getEmulatedUserDoc(uid);
        return {
          status: doc?.fields?.['status']?.stringValue,
          hasRefundedAt: Boolean(doc?.fields?.['refundedAt']?.timestampValue),
        };
      },
      { timeout: 45_000, intervals: [500, 1000] },
    )
    .toEqual({ status: 'free', hasRefundedAt: true });

  await page.reload();
  await expect(page.locator('#profile-plan-content')).toContainText('Standard', { timeout: 15_000 });
});

test('after subscribing to Lunar, a full refund of the first payment makes the account Free and cancels the subscription in Stripe', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const stripe = readTestStripeClient();
  const { uid, customerId, subscriptionId } = await buyPlan(page, 'monthly', 'lunar-full');
  expect(subscriptionId).toMatch(/^sub_/);

  const charge = await findSucceededCharge(stripe, customerId);
  await stripe.refunds.create({ charge: charge.id });

  await expect
    .poll(
      async () => {
        const doc = await getEmulatedUserDoc(uid);
        return {
          status: doc?.fields?.['status']?.stringValue,
          hasRefundedAt: Boolean(doc?.fields?.['refundedAt']?.timestampValue),
        };
      },
      { timeout: 45_000, intervals: [500, 1000] },
    )
    .toEqual({ status: 'free', hasRefundedAt: true });

  await expect
    .poll(
      async () => {
        const sub = await stripe.subscriptions.retrieve(subscriptionId as string);
        return sub.status;
      },
      { timeout: 30_000, intervals: [500, 1000] },
    )
    .toBe('canceled');

  await page.reload();
  await expect(page.locator('#profile-plan-content')).toContainText('Standard', { timeout: 15_000 });
});

test('after buying the test simulation, a full refund removes it', async ({ page }) => {
  test.setTimeout(120_000);
  const stripe = readTestStripeClient();
  const { uid } = await signUpToPlanPicker(page, 'sim-full');
  await page.locator('#auth-close-btn').click();

  await page.goto(TEST_SIMULATION_PATH);
  const gate = page.locator('#exam-gate');
  await expect(gate).toBeVisible({ timeout: 15_000 });
  await gate
    .getByRole('button', { name: /Cumpără/i })
    .first()
    .click();
  await page.waitForURL(/^https:\/\/checkout\.stripe\.com\//, { timeout: 30_000 });

  await completeCheckoutWith4242(page, /^http:\/\/127\.0\.0\.1:4321\//);

  let customerId = '';
  await expect
    .poll(
      async () => {
        const doc = await getEmulatedUserDoc(uid);
        const purchased = readPurchasedSimulations(doc);
        const cus = doc?.fields?.['stripeCustomerId']?.stringValue ?? '';
        if (purchased.includes(TEST_SIMULATION_ID) && cus.startsWith('cus_')) {
          customerId = cus;
          return true;
        }
        return false;
      },
      { timeout: 30_000, intervals: [500, 1000] },
    )
    .toBe(true);

  if (!new URL(page.url()).pathname.startsWith(TEST_SIMULATION_PATH)) {
    await page.goto(TEST_SIMULATION_PATH);
  }
  await expect(page.locator('#exam-content')).toBeVisible({ timeout: 15_000 });

  const charge = await findSucceededCharge(stripe, customerId);
  await stripe.refunds.create({ charge: charge.id });

  await expect
    .poll(
      async () => {
        const doc = await getEmulatedUserDoc(uid);
        return {
          purchased: readPurchasedSimulations(doc),
          hasRefundedAt: Boolean(doc?.fields?.['refundedAt']?.timestampValue),
        };
      },
      { timeout: 45_000, intervals: [500, 1000] },
    )
    .toEqual({ purchased: [], hasRefundedAt: true });

  await page.reload();
  await expect(page.locator('#exam-gate')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('#exam-content')).toBeHidden();
});

test('a partial refund changes nothing', async ({ page }) => {
  test.setTimeout(120_000);
  const stripe = readTestStripeClient();
  const { uid, customerId } = await buyPlan(page, 'admitere', 'admitere-partial');

  const charge = await findSucceededCharge(stripe, customerId);
  const partialAmount = Math.floor(charge.amount / 2);
  const beforeRefundSec = Math.floor(Date.now() / 1000) - 5;
  await stripe.refunds.create({ charge: charge.id, amount: partialAmount });

  await expect
    .poll(
      async () => {
        const events = await stripe.events.list({
          type: 'charge.refunded',
          created: { gte: beforeRefundSec },
          limit: 10,
        });
        return events.data.some((evt) => (evt.data.object as Stripe.Charge).id === charge.id);
      },
      { timeout: 30_000, intervals: [500, 1000] },
    )
    .toBe(true);

  // Give stripe listen + emulated webhook time to finish processing the event.
  await page.waitForTimeout(5_000);

  const doc = await getEmulatedUserDoc(uid);
  expect(doc?.fields?.['status']?.stringValue).toBe('paid');
  expect(doc?.fields?.['billing']?.stringValue).toBe('admitere');
  expect(doc?.fields?.['refundedAt']).toBeUndefined();

  await page.reload();
  await expect(page.locator('#profile-plan-content')).toContainText('Student Plus · Până la Admitere', {
    timeout: 15_000,
  });
});
