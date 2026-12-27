import type { Page } from '@playwright/test';

import { signUpToPlanPicker } from './accounts';
import { expect, patchUserFields, test } from './fixtures';
import { CHECKOUT_URL } from './stripe';

async function signUpFreeAccount(page: Page, label: string): Promise<string> {
  const { uid } = await signUpToPlanPicker(page, `buylinks-${label}`);
  await page.getByRole('button', { name: 'Începe acum' }).click();
  await expect(page.locator('#auth-modal-overlay')).not.toHaveClass(/open/, { timeout: 10_000 });
  return uid;
}

async function clickVideoLock(page: Page, { isSignedIn }: { isSignedIn: boolean }): Promise<void> {
  await page.goto('/exercitii-video');
  if (isSignedIn) {
    await expect(page.locator('.ev-group.is-free .ev-group-status').first()).toHaveText('Acces inclus', {
      timeout: 15_000,
    });
  }
  await page.locator('.ev-lock.is-plus').getByRole('button', { name: 'Upgrade acum' }).first().click();
}

async function clickExamGate(page: Page, label: RegExp): Promise<void> {
  await page.goto('/simulare-2026-07-21');
  await page.locator('#exam-gate .exam-gate-btn', { hasText: label }).click({ timeout: 15_000 });
}

async function clickArchiveLock(page: Page): Promise<void> {
  await page.goto('/simulari');
  await page.locator('#sim4-header').click();
  await page
    .locator('#dropdown-arhiva-sim-4')
    .getByRole('button', { name: 'Cumpără acces' })
    .click({ timeout: 15_000 });
}

async function clickUpgradeOnProfile(page: Page, billing: string): Promise<void> {
  await page.goto('/profil');
  await page.locator('.profile-plan-col', { hasText: 'Student Plus' }).click({ timeout: 15_000 });
  await page.locator('#profile-billing-toggle').getByRole('button', { name: billing, exact: true }).click();
  await page.locator('#btn-upgrade-plan').click();
}

test('every buy button opens sign-in for a signed-out visitor, not Checkout', async ({ page }) => {
  const popups: string[] = [];
  page.on('popup', (popup) => popups.push(popup.url()));

  const buyButtons: Record<string, () => Promise<void>> = {
    'video lock': () => clickVideoLock(page, { isSignedIn: false }),
    'exam gate': () => clickExamGate(page, /^Cumpără acces$/),
    'archive lock': () => clickArchiveLock(page),
    'landing pricing': async () => {
      await page.goto('/');
      await page.locator('#oferim-btn-plus').click();
    },
  };
  for (const [name, clickBuy] of Object.entries(buyButtons)) {
    await test.step(name, async () => {
      await clickBuy();
      await expect(page.locator('#auth-modal-overlay')).toHaveClass(/open/);
      await expect(page.locator('#auth-step-auth')).toHaveClass(/active/);
      expect(page.url()).not.toMatch(CHECKOUT_URL);
      expect(popups).toEqual([]);
    });
  }
});

test('every buy button takes a Free account to Checkout with the right price', async ({ page }) => {
  test.setTimeout(240_000);
  await signUpFreeAccount(page, 'free');

  const LUNAR_PRICE = /92[,.]00/;
  const buyButtons: Record<string, { clickBuy: () => Promise<void>; price: RegExp }> = {
    'video lock': { clickBuy: () => clickVideoLock(page, { isSignedIn: true }), price: LUNAR_PRICE },
    'exam gate': { clickBuy: () => clickExamGate(page, /Cumpără acces Student Plus/), price: LUNAR_PRICE },
    'archive lock, through the plan picker': {
      clickBuy: async () => {
        await clickArchiveLock(page);
        await expect(page.locator('#auth-step-plan')).toHaveClass(/active/);
        await page.getByRole('button', { name: 'Începe acum' }).click();
      },
      price: LUNAR_PRICE,
    },
    'profile, Lunar': { clickBuy: () => clickUpgradeOnProfile(page, 'Lunar'), price: LUNAR_PRICE },
    'profile, Preadmitere': {
      clickBuy: () => clickUpgradeOnProfile(page, 'Preadmitere'),
      price: /345[,.]00/,
    },
    'profile, Admitere': { clickBuy: () => clickUpgradeOnProfile(page, 'Admitere'), price: /480[,.]00/ },
  };
  for (const [name, { clickBuy, price }] of Object.entries(buyButtons)) {
    await test.step(name, async () => {
      await clickBuy();
      await page.waitForURL(CHECKOUT_URL, { timeout: 30_000 });
      await expect(page.locator('body')).toContainText(price, { timeout: 25_000 });
    });
  }
});

test('a failed checkout on /profil shows the error right under the upgrade button, above past payments', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const uid = await signUpFreeAccount(page, 'profile-error');
  await patchUserFields(uid, {
    stripeCustomerId: { stringValue: 'cus_test_returning_free' },
    paidAt: { timestampValue: '2026-01-15T10:00:00Z' },
  });
  await page.route('**/createCheckoutSession', (route) => route.abort());

  await page.goto('/profil');
  await expect(page.locator('.profile-cancel-section')).toBeVisible({ timeout: 15_000 });
  await page.locator('.profile-plan-col', { hasText: 'Student Plus' }).click();
  await page.locator('#btn-upgrade-plan').click();

  await expect(page.locator('#btn-upgrade-plan + .checkout-error[role="alert"]')).toHaveText(
    'Nu am putut deschide pagina de plată. Încearcă din nou.',
    { timeout: 10_000 },
  );
});
