import type { Page } from '@playwright/test';

import {
  BENCH_DATABASE_ID,
  BENCH_PROJECT_ID,
  expect,
  findAuthUidByEmail,
  readEmulatorPorts,
  type FirestoreDocResponse,
} from './fixtures';

export const TEST_PASSWORD = 'TestParola123!';

export interface BenchAccount {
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

  return { email, uid: uid as unknown as string };
}

export async function signInForIdToken(email: string): Promise<string> {
  const { auth } = readEmulatorPorts();
  const res = await fetch(
    `http://127.0.0.1:${auth}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-api-key`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: TEST_PASSWORD, returnSecureToken: true }),
    },
  );
  if (!res.ok) throw new Error(`Auth emulator sign-in failed (${res.status})`);
  const data = (await res.json()) as { idToken?: string };
  if (!data.idToken) throw new Error('Auth emulator returned no idToken');
  return data.idToken;
}

export async function patchEmulatedUserDoc(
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

export function readPurchasedSimulations(userDoc: FirestoreDocResponse | null): string[] {
  const values = userDoc?.fields?.['purchasedSimulations']?.arrayValue?.values ?? [];
  return values.map((entry) => entry.stringValue).filter((id): id is string => typeof id === 'string');
}
