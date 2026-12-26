import { signUpToPlanPicker } from './accounts';
import { expect, readUserFields, test } from './fixtures';
import { buyFromPlanPicker, completeCheckoutWith4242, readTestStripeClient } from './stripe';

test('refunding the first Lunar payment makes the account Free and cancels the subscription in Stripe', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const stripe = readTestStripeClient();
  const { uid } = await signUpToPlanPicker(page, 'refund');
  await buyFromPlanPicker(page, 'monthly');
  await completeCheckoutWith4242(page, /\/profil/);
  await expect.poll(() => readUserFields(uid), { timeout: 30_000 }).toMatchObject({ status: 'paid' });
  const { stripeCustomerId, stripeSubscriptionId } = await readUserFields(uid);

  const { data: charges } = await stripe.charges.list({ customer: String(stripeCustomerId) });
  const paidCharge = charges.find(({ status }) => status === 'succeeded');
  if (!paidCharge) throw new Error('Stripe has no succeeded charge for the new subscriber');
  await stripe.refunds.create({ charge: paidCharge.id });

  await expect
    .poll(() => readUserFields(uid), { timeout: 45_000 })
    .toMatchObject({ status: 'free', refundedAt: expect.any(String) });
  const subscription = await stripe.subscriptions.retrieve(String(stripeSubscriptionId));
  expect(subscription.status).toBe('canceled');

  await page.reload();
  await expect(page.locator('#profile-plan-content')).toContainText('Standard', { timeout: 15_000 });
});
