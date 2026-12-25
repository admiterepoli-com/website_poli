import type { FirebaseOptions } from 'firebase/app';
import { connectAuthEmulator, type Auth } from 'firebase/auth';
import { connectFirestoreEmulator, type Firestore } from 'firebase/firestore';
import { connectFunctionsEmulator, type Functions } from 'firebase/functions';

declare const __BENCH_EMULATORS__: { host: string; auth: number; firestore: number; functions: number };

export const benchFirebaseConfig: FirebaseOptions = {
  apiKey: 'demo-api-key',
  projectId: 'demo-admiterepoli',
};

export function connectToEmulators(auth: Auth, db: Firestore): void {
  const { host, auth: authPort, firestore: firestorePort } = __BENCH_EMULATORS__;
  connectAuthEmulator(auth, `http://${host}:${authPort}`, { disableWarnings: true });
  connectFirestoreEmulator(db, host, firestorePort);
}

export function connectFunctionsToEmulator(functions: Functions): void {
  connectFunctionsEmulator(functions, __BENCH_EMULATORS__.host, __BENCH_EMULATORS__.functions);
}
