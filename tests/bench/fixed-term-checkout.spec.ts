import type { Page } from '@playwright/test';

import { signUpToPlanPicker } from './accounts';
import { expect, readUserFields, test } from './fixtures';
import {
  buyFromPlanPicker,
  CHECKOUT_URL,
  fillStripeCard,
  findPaymentFormFrame,
  submitStripeCheckout,
  tickWithdrawalConsent,
} from './stripe';

async function complete3dsChallenge(page: Page): Promise<void> {
  await expect
    .poll(
      async () => {
        if (!CHECKOUT_URL.test(page.url())) return true;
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
        return !CHECKOUT_URL.test(page.url());
      },
      { timeout: 45_000, intervals: [500, 1000] },
    )
    .toBe(true);
}

test('a new account buys Admitere with a 3DS card and is Paid until 31 July 2027', async ({ page }) => {
  test.setTimeout(90_000);
  const { uid } = await signUpToPlanPicker(page, 'admitere');
  await buyFromPlanPicker(page, 'admitere');
  const paymentFrame = await findPaymentFormFrame(page);

  await fillStripeCard(paymentFrame, '4000 0027 6000 3184');
  await tickWithdrawalConsent(paymentFrame);
  await submitStripeCheckout(paymentFrame);
  await complete3dsChallenge(page);
  await page.waitForURL(/\/profil/, { timeout: 45_000 });

  const planCard = page.locator('#profile-plan-content');
  await expect(planCard).toContainText('Student Plus · Până la Admitere', { timeout: 30_000 });
  await expect(planCard).toContainText('31 iulie 2027');
  expect(await readUserFields(uid)).toMatchObject({
    status: 'paid',
    billing: 'admitere',
    stripeCustomerId: expect.stringMatching(/^cus_/),
    accessUntil: '2027-07-31T20:59:59Z',
  });
});

test('a declined card shows an error in Checkout and leaves the account Free', async ({ page }) => {
  test.setTimeout(90_000);
  const { uid } = await signUpToPlanPicker(page, 'declined');
  await buyFromPlanPicker(page, 'preadmitere');
  const paymentFrame = await findPaymentFormFrame(page);

  await fillStripeCard(paymentFrame, '4000 0000 0000 0002');
  await tickWithdrawalConsent(paymentFrame);
  await submitStripeCheckout(paymentFrame);

  await expect(paymentFrame.getByRole('alert').filter({ hasText: /\S/ }).first()).toBeVisible({
    timeout: 20_000,
  });
  expect(page.url()).toMatch(CHECKOUT_URL);
  expect(await readUserFields(uid)).toMatchObject({ status: 'free' });
});
