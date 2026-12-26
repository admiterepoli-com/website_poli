import type { Page } from '@playwright/test';
import type Stripe from 'stripe';

import { formatRoDate } from '../../src/scripts/profile/format';
import { signUpToPlanPicker } from './accounts';
import { expect, patchUserFields, readUserFields, test } from './fixtures';
import { buyFromPlanPicker, completeCheckoutWith4242, readTestStripeClient } from './stripe';

const DAY_SECONDS = 24 * 60 * 60;
const CANCEL_LABEL = /Anulare plan|Anulează abonamentul|Anulează planul|Cancel subscription|Cancel plan/i;

async function advanceTestClock(stripe: Stripe, clockId: string, frozenTime: number): Promise<void> {
  await stripe.testHelpers.testClocks.advance(clockId, { frozen_time: frozenTime });
  await expect
    .poll(async () => (await stripe.testHelpers.testClocks.retrieve(clockId)).status, { timeout: 90_000 })
    .toBe('ready');
}

async function cancelInCustomerPortal(page: Page): Promise<void> {
  await page.waitForURL(/^https:\/\/billing\.stripe\.com\//, { timeout: 30_000 });
  await page
    .getByRole('link', { name: /Student Plus Lunar/ })
    .first()
    .click({ timeout: 20_000 });
  await page
    .getByRole('link', { name: CANCEL_LABEL })
    .or(page.getByRole('button', { name: CANCEL_LABEL }))
    .first()
    .click({ timeout: 20_000 });
  await page
    .getByRole('button', { name: new RegExp(`${CANCEL_LABEL.source}|Confirm`, 'i') })
    .last()
    .click({ timeout: 15_000 });
}

test('a new account subscribes to Lunar, cancels in the Customer Portal, and is Free after the period ends', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const stripe = readTestStripeClient();
  const clock = await stripe.testHelpers.testClocks.create({
    frozen_time: Math.floor(Date.now() / 1000),
    name: 'bench-monthly',
  });

  try {
    const { email, uid } = await signUpToPlanPicker(page, 'monthly');
    const customer = await stripe.customers.create({ email, test_clock: clock.id, metadata: { uid } });
    await patchUserFields(uid, { stripeCustomerId: { stringValue: customer.id } });
    await buyFromPlanPicker(page, 'monthly');
    await completeCheckoutWith4242(page, /\/profil/);

    const planCard = page.locator('#profile-plan-content');
    await expect(planCard).toContainText('Student Plus · Lunar', { timeout: 30_000 });
    const subscriber = await readUserFields(uid);
    expect(subscriber).toMatchObject({
      status: 'paid',
      billing: 'monthly',
      stripeCustomerId: customer.id,
      stripeSubscriptionId: expect.stringMatching(/^sub_/),
    });
    const periodEnd = new Date(String(subscriber['accessUntil']));
    await expect(planCard).toContainText(formatRoDate(periodEnd));

    await planCard
      .getByRole('button', { name: /Gestionează/i })
      .or(planCard.getByRole('link', { name: /Gestionează/i }))
      .first()
      .click();
    await cancelInCustomerPortal(page);
    await expect
      .poll(() => readUserFields(uid), { timeout: 45_000 })
      .toMatchObject({ status: 'pending_cancellation' });
    await page.goto('/profil');
    await expect(planCard).toContainText('Expiră curând', { timeout: 20_000 });
    await expect(planCard).toContainText(formatRoDate(periodEnd));

    await advanceTestClock(stripe, clock.id, periodEnd.getTime() / 1000 + DAY_SECONDS);
    await expect.poll(() => readUserFields(uid), { timeout: 45_000 }).toMatchObject({ status: 'free' });
    await page.reload();
    await expect(planCard).toContainText('Standard', { timeout: 15_000 });
  } finally {
    await stripe.testHelpers.testClocks.del(clock.id);
  }
});
