import type { Page } from '@playwright/test';

import { signUpToPlanPicker, type BenchAccount } from './accounts';
import { expect, getEmulatedUserDoc, test } from './fixtures';
import {
  fillStripeCard,
  findPaymentFormFrame,
  startStudentPlusCheckout,
  submitStripeCheckout,
  tickWithdrawalConsent,
  withdrawalConsentCheckbox,
} from './stripe';

const PREADMITERE_END_ISO = '2027-04-05T20:59:59Z';
const ADMITERE_END_ISO = '2027-07-31T20:59:59Z';

async function signUpAndStartFixedTermCheckout(
  page: Page,
  billing: 'preadmitere' | 'admitere',
): Promise<BenchAccount> {
  const account = await signUpToPlanPicker(page, billing);
  await startStudentPlusCheckout(page, billing);
  return account;
}

async function complete3dsChallenge(page: Page): Promise<void> {
  await expect
    .poll(
      async () => {
        if (!/^https:\/\/checkout\.stripe\.com\//.test(page.url())) return true;
        for (const frame of page.frames()) {
          const authButton = frame
            .locator(
              '#test-source-authorize-3ds, button:has-text("Complete"), button:has-text("Finalizează")',
            )
            .first();
          if (await authButton.isVisible().catch(() => false)) {
            await authButton.click().catch(() => {});
            break;
          }
        }
        return !/^https:\/\/checkout\.stripe\.com\//.test(page.url());
      },
      { timeout: 45_000, intervals: [500, 1000] },
    )
    .toBe(true);
}

test('new account buys Preadmitere with 4242 card and ends on /profil as Paid until 5 April 2027', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const { uid } = await signUpAndStartFixedTermCheckout(page, 'preadmitere');
  const paymentFrame = await findPaymentFormFrame(page);

  await fillStripeCard(paymentFrame, '4242 4242 4242 4242');
  await tickWithdrawalConsent(paymentFrame);
  await submitStripeCheckout(paymentFrame);

  await page.waitForURL(/\/profil/, { timeout: 45_000 });

  const planCard = page.locator('#profile-plan-content');
  await expect(planCard).toContainText('Student Plus · Până la Preadmitere', { timeout: 30_000 });
  await expect(planCard).toContainText('5 aprilie 2027');

  const userDoc = await getEmulatedUserDoc(uid);
  expect(userDoc?.fields?.['status']?.stringValue).toBe('paid');
  expect(userDoc?.fields?.['billing']?.stringValue).toBe('preadmitere');
  expect(userDoc?.fields?.['stripeCustomerId']?.stringValue).toMatch(/^cus_/);
  expect(userDoc?.fields?.['accessUntil']?.timestampValue).toBe(PREADMITERE_END_ISO);
});

test('new account buys Admitere with 3DS card and ends on /profil as Paid until 31 July 2027', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const { uid } = await signUpAndStartFixedTermCheckout(page, 'admitere');
  const paymentFrame = await findPaymentFormFrame(page);

  await fillStripeCard(paymentFrame, '4000 0027 6000 3184');
  await tickWithdrawalConsent(paymentFrame);
  await submitStripeCheckout(paymentFrame);
  await complete3dsChallenge(page);

  await page.waitForURL(/\/profil/, { timeout: 45_000 });

  const planCard = page.locator('#profile-plan-content');
  await expect(planCard).toContainText('Student Plus · Până la Admitere', { timeout: 30_000 });
  await expect(planCard).toContainText('31 iulie 2027');

  const userDoc = await getEmulatedUserDoc(uid);
  expect(userDoc?.fields?.['status']?.stringValue).toBe('paid');
  expect(userDoc?.fields?.['billing']?.stringValue).toBe('admitere');
  expect(userDoc?.fields?.['stripeCustomerId']?.stringValue).toMatch(/^cus_/);
  expect(userDoc?.fields?.['accessUntil']?.timestampValue).toBe(ADMITERE_END_ISO);
});

test('declined card leaves the account Free', async ({ page }) => {
  test.setTimeout(90_000);
  const { uid } = await signUpAndStartFixedTermCheckout(page, 'preadmitere');
  const paymentFrame = await findPaymentFormFrame(page);

  await fillStripeCard(paymentFrame, '4000 0000 0000 0002');
  await tickWithdrawalConsent(paymentFrame);
  await submitStripeCheckout(paymentFrame);

  await expect(paymentFrame.getByRole('alert').filter({ hasText: /\S/ }).first()).toBeVisible({
    timeout: 20_000,
  });
  expect(page.url()).toMatch(/^https:\/\/checkout\.stripe\.com\//);

  const userDoc = await getEmulatedUserDoc(uid);
  expect(userDoc?.fields?.['status']?.stringValue).toBe('free');
});

test('Checkout cannot be paid without ticking the withdrawal consent', async ({ page }) => {
  test.setTimeout(90_000);
  const { uid } = await signUpAndStartFixedTermCheckout(page, 'preadmitere');
  const paymentFrame = await findPaymentFormFrame(page);

  await fillStripeCard(paymentFrame, '4242 4242 4242 4242');
  const consentCheckbox = withdrawalConsentCheckbox(paymentFrame);
  await expect(consentCheckbox).toBeVisible({ timeout: 15_000 });
  await expect(consentCheckbox).not.toBeChecked();

  await submitStripeCheckout(paymentFrame);

  await expect(consentCheckbox).toBeVisible();
  expect(page.url()).toMatch(/^https:\/\/checkout\.stripe\.com\//);

  const userDoc = await getEmulatedUserDoc(uid);
  expect(userDoc?.fields?.['status']?.stringValue).toBe('free');
});
