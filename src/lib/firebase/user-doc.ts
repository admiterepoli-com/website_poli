import { doc, onSnapshot, type Timestamp } from 'firebase/firestore';

import type { UserDoc } from '../../types/firestore';
import { db } from './app';
import { errorInfo } from './errors';

export function watchUserDoc(uid: string, onData: (userData: UserDoc<Timestamp>) => void): () => void {
  return onSnapshot(
    doc(db, 'users', uid),
    (snap) => onData((snap.data() as UserDoc<Timestamp> | undefined) ?? {}),
    (e) => console.error('[Checkout] Nu se poate urmări plata:', errorInfo(e).message),
  );
}
