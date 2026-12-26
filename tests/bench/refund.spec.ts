import type Stripe from 'stripe';

import { readPurchasedSimulations, signUpToPlanPicker } from './accounts';
import { expect, getEmulatedUserDoc, test } from './fixtures';
import {
  completeCheckoutWith4242,
  readTestStripeClient,
  signUpAndBuyStudentPlus,
  startTestSimulationCheckout,
  TEST_SIMULATION_ID,
  TEST_SIMULATION_PATH,
} from './stripe';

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

test('after buying Admitere, a full refund through the API makes the account Free', async ({ page }) => {
  test.setTimeout(120_000);
  const stripe = readTestStripeClient();
  const { uid, customerId } = await signUpAndBuyStudentPlus(page, 'admitere', 'refund-admitere-full');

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
  const { uid, customerId, subscriptionId } = await signUpAndBuyStudentPlus(
    page,
    'monthly',
    'refund-lunar-full',
  );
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
  const { uid } = await signUpToPlanPicker(page, 'refund-sim-full');
  await page.locator('#auth-close-btn').click();

  await page.goto(TEST_SIMULATION_PATH);
  await expect(page.locator('#exam-gate')).toBeVisible({ timeout: 15_000 });
  await startTestSimulationCheckout(page);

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
  const { uid, customerId } = await signUpAndBuyStudentPlus(page, 'admitere', 'refund-admitere-partial');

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
