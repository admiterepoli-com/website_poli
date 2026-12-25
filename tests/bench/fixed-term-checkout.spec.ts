import type { Frame, Page } from '@playwright/test';

import { expect, findAuthUidByEmail, getEmulatedUserDoc, test } from './fixtures';

const PREADMITERE_END_ISO = '2027-04-05T20:59:59Z';
const ADMITERE_END_ISO = '2027-07-31T20:59:59Z';

async function signUpAndStartFixedTermCheckout(
  page: Page,
  billing: 'preadmitere' | 'admitere',
): Promise<{ email: string; uid: string }> {
  const email = `bench-${billing}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;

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

  const toggleLabel = billing === 'preadmitere' ? 'Preadmitere' : 'Admitere';
  await page.locator('#plan-toggle').getByRole('button', { name: toggleLabel, exact: true }).click();
  await page.locator('.plan-card[data-plan="student-plus"]').click();
  await page.getByRole('button', { name: 'Începe acum' }).click();

  await page.waitForURL(/^https:\/\/checkout\.stripe\.com\//, { timeout: 30_000 });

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

function withdrawalConsentCheckbox(frame: Frame) {
  return frame.getByRole('checkbox', { name: /Termenii și condițiile/i });
}

async function tickWithdrawalConsent(frame: Frame): Promise<void> {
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

async function submitStripeCheckout(frame: Frame): Promise<void> {
  await frame.getByRole('button', { name: /^Plătiți|^Pay/i }).click();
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
