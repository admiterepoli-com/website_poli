import { signUpToPlanPicker } from './accounts';
import { expect, readUserFields, test } from './fixtures';
import { CHECKOUT_URL, completeCheckoutWith4242 } from './stripe';

test('a Free account buys the test simulation, returns, and the simulation opens', async ({ page }) => {
  test.setTimeout(90_000);
  const { uid } = await signUpToPlanPicker(page, 'sim');
  await page.locator('#auth-close-btn').click();

  await page.goto('/simulare-test');
  const gate = page.locator('#exam-gate');
  await expect(gate).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('#exam-content')).toBeHidden();

  await gate
    .getByRole('button', { name: /Cumpără/i })
    .first()
    .click();
  await page.waitForURL(CHECKOUT_URL, { timeout: 30_000 });
  await completeCheckoutWith4242(page, /\/simulare-test/);

  await expect(page.locator('#exam-content')).toBeVisible({ timeout: 30_000 });
  await expect(gate).toBeHidden();

  const user = await readUserFields(uid);
  expect(user).toMatchObject({ status: 'free', purchasedSimulations: ['simulation_test'] });
  expect(user).not.toHaveProperty('billing');
});
