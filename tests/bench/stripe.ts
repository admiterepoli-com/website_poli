import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import type { Frame, Page } from '@playwright/test';
import Stripe from 'stripe';

import { signInForIdToken, signUpToPlanPicker, type BenchAccount } from './accounts';
import { BENCH_PROJECT_ID, expect, getEmulatedUserDoc, readEmulatorPorts } from './fixtures';

export const TEST_SIMULATION_ID = 'simulation_test';
export const TEST_SIMULATION_PATH = '/simulare-test';

export type Billing = 'monthly' | 'preadmitere' | 'admitere';

const BILLING_LABELS: Readonly<Record<Billing, string>> = {
  monthly: 'Lunar',
  preadmitere: 'Preadmitere',
  admitere: 'Admitere',
};

const CHECKOUT_URL = /^https:\/\/checkout\.stripe\.com\//;

export function readTestStripeClient(): Stripe {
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

export async function callCreateCheckoutSession(
  { email }: Pick<BenchAccount, 'email'>,
  payload: ({ billing: Billing } | { simulationId: string }) & { cancelPath: string },
): Promise<{ status: number; url: string | undefined; errorStatus: string | undefined }> {
  const { functions } = readEmulatorPorts();
  const res = await fetch(
    `http://127.0.0.1:${functions}/${BENCH_PROJECT_ID}/us-central1/createCheckoutSession`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${await signInForIdToken(email)}`,
      },
      body: JSON.stringify({ data: payload }),
    },
  );
  const body = (await res.json()) as { result?: { url?: string }; error?: { status?: string } };
  return { status: res.status, url: body.result?.url, errorStatus: body.error?.status };
}

export async function startStudentPlusCheckout(page: Page, billing: Billing): Promise<void> {
  await page
    .locator('#plan-toggle')
    .getByRole('button', { name: BILLING_LABELS[billing], exact: true })
    .click();
  await page.locator('.plan-card[data-plan="student-plus"]').click();
  await page.getByRole('button', { name: 'Începe acum' }).click();
  await page.waitForURL(CHECKOUT_URL, { timeout: 30_000 });
}

export async function startTestSimulationCheckout(page: Page): Promise<void> {
  await page
    .locator('#exam-gate')
    .getByRole('button', { name: /Cumpără/i })
    .first()
    .click();
  await page.waitForURL(CHECKOUT_URL, { timeout: 30_000 });
}

export async function findPaymentFormFrame(page: Page): Promise<Frame> {
  const paymentFrames: Frame[] = [];
  await expect
    .poll(
      async () => {
        for (const frame of page.frames()) {
          const cardInput = frame.getByRole('textbox', { name: /Număr card|Card number/i });
          if (await cardInput.isVisible().catch(() => false)) {
            paymentFrames.push(frame);
            return true;
          }
        }
        return false;
      },
      { timeout: 25_000, intervals: [250, 500, 1000] },
    )
    .toBe(true);
  const [paymentFrame] = paymentFrames;
  if (!paymentFrame) throw new Error('Checkout shows no card form');
  return paymentFrame;
}

export async function fillStripeCard(frame: Frame, cardNumber: string): Promise<void> {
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

export function withdrawalConsentCheckbox(frame: Frame) {
  return frame.getByRole('checkbox', { name: /Termenii și condițiile/i });
}

export async function tickWithdrawalConsent(frame: Frame): Promise<void> {
  const consentCheckbox = withdrawalConsentCheckbox(frame);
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

export async function submitStripeCheckout(frame: Frame): Promise<void> {
  await frame
    .getByRole('button', { name: /^Plată și abonare|^Abonați-vă|^Subscribe|^Plătiți|^Pay/i })
    .click();
}

export async function completeCheckoutWith4242(page: Page, returnUrlPattern: RegExp): Promise<void> {
  const frame = await findPaymentFormFrame(page);
  await fillStripeCard(frame, '4242 4242 4242 4242');
  await tickWithdrawalConsent(frame);
  await submitStripeCheckout(frame);
  await page.waitForURL(returnUrlPattern, { timeout: 45_000 });
}

export interface StudentPlusPurchase extends BenchAccount {
  customerId: string;
  subscriptionId: string | undefined;
}

export async function signUpAndBuyStudentPlus(
  page: Page,
  billing: Billing,
  label: string,
): Promise<StudentPlusPurchase> {
  const account = await signUpToPlanPicker(page, label);
  await startStudentPlusCheckout(page, billing);
  await completeCheckoutWith4242(page, /\/profil/);

  let customerId = '';
  let subscriptionId: string | undefined;
  await expect
    .poll(
      async () => {
        const fields = (await getEmulatedUserDoc(account.uid))?.fields;
        customerId = fields?.['stripeCustomerId']?.stringValue ?? '';
        subscriptionId = fields?.['stripeSubscriptionId']?.stringValue;
        return {
          status: fields?.['status']?.stringValue,
          billing: fields?.['billing']?.stringValue,
          hasCustomer: customerId.startsWith('cus_'),
          hasSubscription: Boolean(subscriptionId?.startsWith('sub_')),
        };
      },
      { timeout: 30_000, intervals: [500, 1000] },
    )
    .toEqual({ status: 'paid', billing, hasCustomer: true, hasSubscription: billing === 'monthly' });

  return { ...account, customerId, subscriptionId };
}
