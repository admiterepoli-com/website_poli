import { expect, test } from './fixtures';

test('only the monthly option is marked as popular', async ({ page }) => {
  await page.goto('/informatii');
  await page.locator('#header-signup-btn').click();
  await page.evaluate(() => {
    document.querySelectorAll('.auth-step').forEach((step) => {
      step.classList.toggle('active', step.id === 'auth-step-plan');
    });
  });

  const badge = page.locator('.plan-badge');
  await expect(badge).toBeVisible();
  for (const billing of ['preadmitere', 'admitere']) {
    await page.locator(`.plan-toggle-btn[data-billing="${billing}"]`).click();
    await expect(badge).toBeHidden();
  }
  await page.locator('.plan-toggle-btn[data-billing="monthly"]').click();
  await expect(badge).toBeVisible();
});
