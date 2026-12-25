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
export const BENCH_DATABASE_ID = 'admiterepoli';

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

export interface FirestoreDocResponse {
  name?: string;
  fields?: Record<
    string,
    {
      stringValue?: string;
      booleanValue?: boolean;
      timestampValue?: string;
      arrayValue?: { values?: Array<{ stringValue?: string }> };
    }
  >;
}

export async function getEmulatedUserDoc(uid: string): Promise<FirestoreDocResponse | null> {
  const { firestore } = readEmulatorPorts();
  const res = await fetch(
    `http://127.0.0.1:${firestore}/v1/projects/${BENCH_PROJECT_ID}/databases/${BENCH_DATABASE_ID}/documents/users/${uid}`,
    { headers: { Authorization: 'Bearer owner' } },
  );
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Firestore emulator returned ${res.status}`);
  return (await res.json()) as FirestoreDocResponse;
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
