import { getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

/** The named Firestore database that holds `users`. */
const DATABASE_ID = 'admiterepoli';

export function adminApp(): App {
  return getApps().length === 0 ? initializeApp() : getApp();
}

export function siteFirestore(): Firestore {
  return getFirestore(adminApp(), DATABASE_ID);
}
