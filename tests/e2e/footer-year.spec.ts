import { expect, test } from './fixtures';

test('the footer shows the current year', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2031-01-01T00:30:00+02:00'));
  await page.goto('/informatii');
  await expect(page.locator('footer')).toContainText('© 2031 AdmiterePoli.');
});
