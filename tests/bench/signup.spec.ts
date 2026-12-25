import { expect, findAuthUidByEmail, getEmulatedUserDoc, test } from './fixtures';

test('signing up through the auth modal creates users/{uid} in the emulated Firestore', async ({ page }) => {
  const email = `bench-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;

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

  let userDoc: Awaited<ReturnType<typeof getEmulatedUserDoc>> = null;
  await expect
    .poll(
      async () => {
        if (!uid) return null;
        userDoc = await getEmulatedUserDoc(uid);
        return userDoc;
      },
      { timeout: 15_000 },
    )
    .not.toBeNull();

  expect(userDoc?.fields?.['email']?.stringValue).toBe(email);
  expect(userDoc?.fields?.['emailLower']?.stringValue).toBe(email.toLowerCase());
  expect(userDoc?.fields?.['status']?.stringValue).toBe('free');
  expect(userDoc?.fields?.['selectedPlan']?.stringValue).toBe('standard');
  expect(userDoc?.fields?.['selectedBilling']?.stringValue).toBe('monthly');
});
