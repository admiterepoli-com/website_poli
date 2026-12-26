import { readPurchasedSimulations, signUpToPlanPicker } from './accounts';
import { expect, getEmulatedUserDoc, test } from './fixtures';
import {
  callCreateCheckoutSession,
  completeCheckoutWith4242,
  startTestSimulationCheckout,
  TEST_SIMULATION_ID,
  TEST_SIMULATION_PATH,
} from './stripe';

test('Free account buys the test simulation with 4242, returns, and the simulation opens; buying it again is refused', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const { email, uid } = await signUpToPlanPicker(page, 'sim');
  await page.locator('#auth-close-btn').click();

  await page.goto(TEST_SIMULATION_PATH);
  const gate = page.locator('#exam-gate');
  await expect(gate).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('#exam-content')).toBeHidden();

  await startTestSimulationCheckout(page);
  await completeCheckoutWith4242(page, /^http:\/\/127\.0\.0\.1:4321\//);

  let purchased: string[] = [];
  await expect
    .poll(
      async () => {
        const userDoc = await getEmulatedUserDoc(uid);
        purchased = readPurchasedSimulations(userDoc);
        return purchased;
      },
      { timeout: 30_000, intervals: [500, 1000] },
    )
    .toEqual([TEST_SIMULATION_ID]);

  const userDoc = await getEmulatedUserDoc(uid);
  expect(userDoc?.fields?.['status']?.stringValue).toBe('free');
  expect(userDoc?.fields?.['billing']).toBeUndefined();

  if (!new URL(page.url()).pathname.startsWith(TEST_SIMULATION_PATH)) {
    await page.goto(TEST_SIMULATION_PATH);
  }
  await expect(page.locator('#exam-content')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('#exam-gate')).toBeHidden();

  const retry = await callCreateCheckoutSession(
    { email },
    { simulationId: TEST_SIMULATION_ID, cancelPath: TEST_SIMULATION_PATH },
  );
  expect(retry.status).toBeGreaterThanOrEqual(400);
  expect(retry.errorStatus).toBe('FAILED_PRECONDITION');
});
