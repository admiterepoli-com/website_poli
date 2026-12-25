import type { FirebaseOptions } from 'firebase/app';
import { connectAuthEmulator, type Auth } from 'firebase/auth';
import { connectFirestoreEmulator, type Firestore } from 'firebase/firestore';
import { connectFunctionsEmulator, type Functions } from 'firebase/functions';

import { emulators } from '../../../firebase.json';

export const benchFirebaseConfig: FirebaseOptions = {
  apiKey: 'demo-api-key',
  projectId: 'demo-admiterepoli',
};

export function connectToEmulators(auth: Auth, db: Firestore): void {
  connectAuthEmulator(auth, `http://${emulators.auth.host}:${emulators.auth.port}`, {
    disableWarnings: true,
  });
  connectFirestoreEmulator(db, emulators.firestore.host, emulators.firestore.port);
}

export function connectFunctionsToEmulator(functions: Functions): void {
  connectFunctionsEmulator(functions, emulators.functions.host, emulators.functions.port);
}
