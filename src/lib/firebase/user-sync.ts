/**
 * Creates the `users/{uid}` document on the first sign-in.
 */
import type { User } from 'firebase/auth';
import { doc, getDoc, setDoc, serverTimestamp, type FieldValue } from 'firebase/firestore';

import type { BillingId, PlanId, UserDoc } from '../../types/firestore';
import { db } from './app';
import { errorInfo } from './errors';

export async function syncUserToFirestore(
  user: Pick<User, 'uid' | 'email'>,
  plan?: PlanId | null,
  billing?: BillingId | null,
): Promise<void> {
  try {
    const userRef = doc(db, 'users', user.uid);
    const snap = await getDoc(userRef);
    if (!snap.exists()) {
      const newUser: UserDoc<FieldValue> = {
        email: user.email,
        status: 'free',
        selectedPlan: plan || 'standard',
        selectedBilling: billing || 'monthly',
        createdAt: serverTimestamp(),
      };
      await setDoc(userRef, newUser);
      console.log('[Auth] Firestore: document creat pentru', user.uid);
    } else {
      console.log('[Auth] Firestore: document deja existent pentru', user.uid);
    }
  } catch (e) {
    const { code, message } = errorInfo(e);
    console.error('[Auth] Firestore sync error:', code, message, e);
    throw e;
  }
}
