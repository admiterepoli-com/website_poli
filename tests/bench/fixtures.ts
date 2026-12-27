import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test as base, expect } from '@playwright/test';

/** Production hosts that bench tests must never reach; local emulators on 127.0.0.1/localhost remain open. */
const BLOCKED = [
  /googletagmanager\.com/,
  /google-analytics\.com/,
  /identitytoolkit\.googleapis\.com/,
  /securetoken\.googleapis\.com/,
  /firestore\.googleapis\.com/,
  /api\.web3forms\.com/,
];

export const BENCH_PROJECT_ID = 'demo-admiterepoli';
const BENCH_DATABASE_ID = 'admiterepoli';

export interface EmulatorPorts {
  auth: number;
  firestore: number;
  functions: number;
}

interface FirebaseJson {
  emulators?: {
    auth?: { port?: number };
    firestore?: { port?: number };
    functions?: { port?: number };
  };
}

export function readEmulatorPorts(): EmulatorPorts {
  const firebase = JSON.parse(readFileSync(resolve('firebase.json'), 'utf8')) as FirebaseJson;
  return {
    auth: firebase.emulators?.auth?.port ?? 9099,
    firestore: firebase.emulators?.firestore?.port ?? 8080,
    functions: firebase.emulators?.functions?.port ?? 5001,
  };
}

interface AuthLookupResponse {
  userInfo?: Array<{ localId?: string; email?: string }>;
}

export async function findAuthUidByEmail(email: string): Promise<string | null> {
  const { auth } = readEmulatorPorts();
  const res = await fetch(
    `http://127.0.0.1:${auth}/identitytoolkit.googleapis.com/v1/projects/${BENCH_PROJECT_ID}/accounts:query`,
    {
      method: 'POST',
      headers: {
        Authorization: 'Bearer owner',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    },
  );
  if (!res.ok) return null;
  const data = (await res.json()) as AuthLookupResponse;
  const match = data.userInfo?.find((u) => u.email?.toLowerCase() === email.toLowerCase());
  return match?.localId ?? null;
}

export type FirestoreValue =
  | { stringValue: string }
  | { nullValue: null }
  | { timestampValue: string }
  | { arrayValue: { values?: FirestoreValue[] } };

type UserFieldValue = string | null | UserFieldValue[];

function plainValue(value: FirestoreValue): UserFieldValue {
  if ('arrayValue' in value) return (value.arrayValue.values ?? []).map(plainValue);
  const [plain] = Object.values(value);
  return plain ?? null;
}

function userDocUrl(uid: string): string {
  const { firestore } = readEmulatorPorts();
  return `http://127.0.0.1:${firestore}/v1/projects/${BENCH_PROJECT_ID}/databases/${BENCH_DATABASE_ID}/documents/users/${uid}`;
}

async function requestUserDoc(url: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(url, {
    ...init,
    headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
  });
  if (!res.ok && res.status !== 404) {
    throw new Error(`Firestore emulator returned ${res.status}: ${await res.text()}`);
  }
  return res;
}

export async function readUserFields(uid: string): Promise<Record<string, UserFieldValue>> {
  const res = await requestUserDoc(userDocUrl(uid));
  if (res.status === 404) return {};
  const { fields = {} } = (await res.json()) as { fields?: Record<string, FirestoreValue> };
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, plainValue(value)]));
}

export async function patchUserFields(uid: string, fields: Record<string, FirestoreValue>): Promise<void> {
  const mask = Object.keys(fields)
    .map((key) => `updateMask.fieldPaths=${encodeURIComponent(key)}`)
    .join('&');
  await requestUserDoc(`${userDocUrl(uid)}?${mask}`, { method: 'PATCH', body: JSON.stringify({ fields }) });
}

export async function deleteUserDoc(uid: string): Promise<void> {
  await requestUserDoc(userDocUrl(uid), { method: 'DELETE' });
}

export const test = base.extend({
  page: async ({ page }, use) => {
    await page.route(
      (url) => BLOCKED.some((pattern) => pattern.test(url.hostname)),
      (route) => route.abort(),
    );
    await use(page);
  },
});

export { expect };
