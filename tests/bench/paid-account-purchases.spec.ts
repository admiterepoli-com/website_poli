import { readPurchasedSimulations } from './accounts';
import { expect, getEmulatedUserDoc, test } from './fixtures';
import {
  callCreateCheckoutSession,
  completeCheckoutWith4242,
  signUpAndBuyStudentPlus,
  TEST_SIMULATION_ID,
  TEST_SIMULATION_PATH,
  type Billing,
} from './stripe';

test('a Paid account is refused a second Student Plus checkout for every Billing option', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const account = await signUpAndBuyStudentPlus(page, 'preadmitere', 'second-plan');
  const paidDoc = await getEmulatedUserDoc(account.uid);

  const billings: readonly Billing[] = ['monthly', 'preadmitere', 'admitere'];
  for (const billing of billings) {
    const refused = await callCreateCheckoutSession(account, { billing, cancelPath: '/profil' });
    expect(refused, billing).toEqual({ status: 400, url: undefined, errorStatus: 'FAILED_PRECONDITION' });
  }

  expect((await getEmulatedUserDoc(account.uid))?.fields).toEqual(paidDoc?.fields);
});

test('a Paid account buys the test simulation and keeps its plan unchanged', async ({ page }) => {
  test.setTimeout(150_000);
  const account = await signUpAndBuyStudentPlus(page, 'admitere', 'paid-simulation');
  const paidDoc = await getEmulatedUserDoc(account.uid);

  // A Paid account sees no buy button on the page, because the simulation is already open to it.
  await page.goto(TEST_SIMULATION_PATH);
  await expect(page.locator('#exam-content')).toBeVisible({ timeout: 15_000 });

  const { url } = await callCreateCheckoutSession(account, {
    simulationId: TEST_SIMULATION_ID,
    cancelPath: TEST_SIMULATION_PATH,
  });
  if (!url) throw new Error('createCheckoutSession returned no Checkout URL');
  await page.goto(url);
  await completeCheckoutWith4242(page, /\/simulare-test/);

  await expect
    .poll(async () => readPurchasedSimulations(await getEmulatedUserDoc(account.uid)), {
      timeout: 30_000,
      intervals: [500, 1000],
    })
    .toEqual([TEST_SIMULATION_ID]);
  await expect(page.locator('#exam-content')).toBeVisible({ timeout: 15_000 });

  const { purchasedSimulations, ...planFields } = (await getEmulatedUserDoc(account.uid))?.fields ?? {};
  expect(purchasedSimulations).toBeDefined();
  expect(planFields).toEqual(paidDoc?.fields);
});
