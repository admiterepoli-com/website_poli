import type { Page } from '@playwright/test';

import {
  BENCH_DATABASE_ID,
  BENCH_PROJECT_ID,
  expect,
  findAuthUidByEmail,
  readEmulatorPorts,
  test,
} from './fixtures';

async function patchEmulatedUserDoc(
  uid: string,
  fields: Record<string, { stringValue?: string; timestampValue?: string }>,
): Promise<void> {
  const { firestore } = readEmulatorPorts();
  const mask = Object.keys(fields)
    .map((key) => `updateMask.fieldPaths=${encodeURIComponent(key)}`)
    .join('&');
  const res = await fetch(
    `http://127.0.0.1:${firestore}/v1/projects/${BENCH_PROJECT_ID}/databases/${BENCH_DATABASE_ID}/documents/users/${uid}?${mask}`,
    {
      method: 'PATCH',
      headers: {
        Authorization: 'Bearer owner',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ fields }),
    },
  );
  if (!res.ok) throw new Error(`Firestore emulator PATCH returned ${res.status}`);
}

async function signUpFreeAccount(page: Page, label: string): Promise<{ email: string; uid: string }> {
  const email = `bench-buylinks-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;

  await page.goto('/informatii');
  await page.locator('header').getByRole('button', { name: 'Sign Up' }).click();

  const registerPanel = page.locator('#auth-panel-register');
  await expect(registerPanel).toHaveClass(/active/);

  await registerPanel.getByLabel('Email').fill(email);
  await registerPanel.getByLabel('Parolă').fill('TestParola123!');
  await registerPanel.getByRole('button', { name: 'Creează cont' }).click();

  await expect(page.getByRole('heading', { name: 'Alege planul tău' })).toBeVisible({ timeout: 15_000 });

  let uid: string | null = null;
  await expect
    .poll(
      async () => {
        uid = await findAuthUidByEmail(email);
        return uid;
      },
      { timeout: 15_000 },
    )
    .not.toBeNull();

  // Keep the default Standard plan so the account remains Free.
  await page.getByRole('button', { name: 'Începe acum' }).click();
  await expect(page.locator('#auth-modal-overlay')).not.toHaveClass(/open/, { timeout: 10_000 });

  return { email, uid: uid as string };
}

test('signed-out clicks on video lock, exam gate, and landing pricing open sign-in and do not reach Checkout', async ({
  page,
}) => {
  const popups: string[] = [];
  page.on('popup', (popup) => popups.push(popup.url()));

  await page.goto('/exercitii-video');
  const videoUpgradeBtn = page
    .locator('.ev-lock.is-plus')
    .getByRole('button', { name: 'Upgrade acum' })
    .first();
  await expect(videoUpgradeBtn).toBeVisible();
  await videoUpgradeBtn.click();

  await expect(page.locator('#auth-modal-overlay')).toHaveClass(/open/);
  await expect(page.locator('#auth-step-auth')).toHaveClass(/active/);
  expect(page.url()).not.toMatch(/checkout\.stripe\.com|gumroad\.com/);
  expect(popups).toEqual([]);

  await page.goto('/simulare-2026-07-21');
  const gateBuyBtn = page.locator('#exam-gate .exam-gate-btn', { hasText: /^Cumpără acces$/ });
  await expect(gateBuyBtn).toBeVisible({ timeout: 15_000 });
  await gateBuyBtn.click();

  await expect(page.locator('#auth-modal-overlay')).toHaveClass(/open/);
  await expect(page.locator('#auth-step-auth')).toHaveClass(/active/);
  expect(page.url()).not.toMatch(/checkout\.stripe\.com|gumroad\.com/);
  expect(popups).toEqual([]);

  await page.goto('/');
  const landingPlusBtn = page.locator('#oferim-btn-plus');
  await expect(landingPlusBtn).toBeVisible();
  await landingPlusBtn.click();

  await expect(page.locator('#auth-modal-overlay')).toHaveClass(/open/);
  await expect(page.locator('#auth-step-auth')).toHaveClass(/active/);
  expect(page.url()).not.toMatch(/checkout\.stripe\.com|gumroad\.com/);
  expect(popups).toEqual([]);
});

test('Free account reaches Stripe Checkout for Lunar from the video catalog lock', async ({ page }) => {
  test.setTimeout(90_000);
  await signUpFreeAccount(page, 'video-lock');

  await page.goto('/exercitii-video');
  await expect(page.locator('.ev-group.is-free .ev-group-status').first()).toHaveText('Acces inclus', {
    timeout: 15_000,
  });

  const upgradeBtn = page.locator('.ev-lock.is-plus').getByRole('button', { name: 'Upgrade acum' }).first();
  await expect(upgradeBtn).toBeVisible();
  await upgradeBtn.click();

  await page.waitForURL(/^https:\/\/checkout\.stripe\.com\//, { timeout: 30_000 });
  await expect(page.locator('body')).toContainText(/92[,.]00/, { timeout: 25_000 });
});

test('Free account reaches Stripe Checkout from the profile page for each Billing option', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signUpFreeAccount(page, 'profile-options');

  const cases: Array<{ label: string; expectedPrice: RegExp }> = [
    { label: 'Lunar', expectedPrice: /92[,.]00/ },
    { label: 'Preadmitere', expectedPrice: /345[,.]00/ },
    { label: 'Admitere', expectedPrice: /480[,.]00/ },
  ];

  for (const { label, expectedPrice } of cases) {
    await page.goto('/profil');
    const plusCol = page.locator('.profile-plan-col', { hasText: 'Student Plus' });
    await expect(plusCol).toBeVisible({ timeout: 15_000 });
    await plusCol.click();

    await page.locator('#profile-billing-toggle').getByRole('button', { name: label, exact: true }).click();
    await page.locator('#btn-upgrade-plan').click();

    await page.waitForURL(/^https:\/\/checkout\.stripe\.com\//, { timeout: 30_000 });
    await expect(page.locator('body')).toContainText(expectedPrice, { timeout: 25_000 });
  }
});

test('Free account reaches Stripe Checkout for Lunar from the exam gate', async ({ page }) => {
  test.setTimeout(90_000);
  await signUpFreeAccount(page, 'exam-gate');

  await page.goto('/simulare-2026-07-21');
  const gateBuyBtn = page.locator('#exam-gate .exam-gate-btn', { hasText: 'Cumpără acces Student Plus' });
  await expect(gateBuyBtn).toBeVisible({ timeout: 15_000 });
  await gateBuyBtn.click();

  await page.waitForURL(/^https:\/\/checkout\.stripe\.com\//, { timeout: 30_000 });
  await expect(page.locator('body')).toContainText(/92[,.]00/, { timeout: 25_000 });
});

test('signed-out click on /simulari archive lock opens sign-in and does not reach Checkout', async ({
  page,
}) => {
  const popups: string[] = [];
  page.on('popup', (popup) => popups.push(popup.url()));

  await page.goto('/simulari');
  await page.locator('#sim4-header').click();
  const buyBtn = page.locator('#dropdown-arhiva-sim-4').getByRole('button', { name: 'Cumpără acces' });
  await expect(buyBtn).toBeVisible({ timeout: 15_000 });
  await buyBtn.click();

  await expect(page.locator('#auth-modal-overlay')).toHaveClass(/open/);
  await expect(page.locator('#auth-step-auth')).toHaveClass(/active/);
  expect(page.url()).not.toMatch(/checkout\.stripe\.com|gumroad\.com/);
  expect(popups).toEqual([]);
});

test('Free account reaches Stripe Checkout for Lunar from /simulari archive lock', async ({ page }) => {
  test.setTimeout(90_000);
  await signUpFreeAccount(page, 'simulari-lock');

  await page.goto('/simulari');
  await page.locator('#sim4-header').click();
  const buyBtn = page.locator('#dropdown-arhiva-sim-4').getByRole('button', { name: 'Cumpără acces' });
  await expect(buyBtn).toBeVisible({ timeout: 15_000 });
  await buyBtn.click();

  await expect(page.locator('#auth-modal-overlay')).toHaveClass(/open/);
  await expect(page.locator('#auth-step-plan')).toHaveClass(/active/);
  await page.getByRole('button', { name: 'Începe acum' }).click();

  await page.waitForURL(/^https:\/\/checkout\.stripe\.com\//, { timeout: 30_000 });
  await expect(page.locator('body')).toContainText(/92[,.]00/, { timeout: 25_000 });
});

test('failed checkout on /profil places the error right under the upgrade button, above past payments', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const { uid } = await signUpFreeAccount(page, 'profile-error-order');
  await patchEmulatedUserDoc(uid, {
    stripeCustomerId: { stringValue: 'cus_test_returning_free' },
    paidAt: { timestampValue: '2026-01-15T10:00:00Z' },
  });

  await page.route('**/createCheckoutSession', (route) => route.abort());

  await page.goto('/profil');
  await expect(page.locator('.profile-cancel-section')).toBeVisible({ timeout: 15_000 });
  await page.locator('.profile-plan-col', { hasText: 'Student Plus' }).click();
  await page.locator('#btn-upgrade-plan').click();

  const errorBox = page.locator('#profile-plan-content .checkout-error[role="alert"]');
  await expect(errorBox).toBeVisible({ timeout: 10_000 });
  await expect(errorBox).toHaveText('Nu am putut deschide pagina de plată. Încearcă din nou.');

  const isDirectlyAfterButton = await page.evaluate(() => {
    const btn = document.getElementById('btn-upgrade-plan');
    return btn?.nextElementSibling?.classList.contains('checkout-error') ?? false;
  });
  expect(isDirectlyAfterButton).toBe(true);
});
