import { expect, test } from './fixtures';

const NAV_HINT_KEY = 'nav_user_initials';

test('a remembered user sees the avatar without waiting for Firebase', async ({ page }) => {
  await page.addInitScript((key) => localStorage.setItem(key, 'RD'), NAV_HINT_KEY);
  await page.route(/\/_astro\/.*\.js/, (route) => route.abort());
  await page.goto('/informatii');
  await expect(page.locator('#nav-auth-wrapper')).toHaveText('RD');
  await expect(page.locator('#nav-auth-wrapper')).toBeVisible();
  await expect(page.locator('#header-signup-btn')).toBeHidden();
});

test('Sign Up comes back when the remembered user has no session anymore', async ({ page }) => {
  await page.goto('/informatii');
  await page.evaluate((key) => localStorage.setItem(key, 'RD'), NAV_HINT_KEY);
  await page.reload();
  await expect(page.locator('#header-signup-btn')).toBeVisible();
  await expect(page.locator('#nav-auth-wrapper')).toBeHidden();
  expect(await page.evaluate((key) => localStorage.getItem(key), NAV_HINT_KEY)).toBeNull();
});

test('a visitor who never signed in sees Sign Up from the start', async ({ page }) => {
  await page.route(/\/_astro\/.*\.js/, (route) => route.abort());
  await page.goto('/informatii');
  await expect(page.locator('#header-signup-btn')).toBeVisible();
  await expect(page.locator('#nav-auth-wrapper')).toHaveCount(0);
});
