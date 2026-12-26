import type { Page } from '@playwright/test';

import { expect, findAuthUidByEmail } from './fixtures';

export const TEST_PASSWORD = 'TestParola123!';

interface BenchAccount {
  email: string;
  uid: string;
}

export async function signUpToPlanPicker(page: Page, label: string): Promise<BenchAccount> {
  const email = `bench-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;

  await page.goto('/informatii');
  await page.locator('header').getByRole('button', { name: 'Sign Up' }).click();

  const registerPanel = page.locator('#auth-panel-register');
  await expect(registerPanel).toHaveClass(/active/);

  await registerPanel.getByLabel('Email').fill(email);
  await registerPanel.getByLabel('Parolă').fill(TEST_PASSWORD);
  await registerPanel.getByRole('button', { name: 'Creează cont' }).click();

  await expect(page.getByRole('heading', { name: 'Alege planul tău' })).toBeVisible({ timeout: 15_000 });

  await expect.poll(() => findAuthUidByEmail(email), { timeout: 15_000 }).not.toBeNull();
  const uid = await findAuthUidByEmail(email);
  if (!uid) throw new Error(`The Auth emulator lost the account ${email}`);

  return { email, uid };
}
