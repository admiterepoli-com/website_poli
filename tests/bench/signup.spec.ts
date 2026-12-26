import { signUpToPlanPicker } from './accounts';
import { expect, getEmulatedUserDoc, test } from './fixtures';

test('signing up through the auth modal creates users/{uid} in the emulated Firestore', async ({ page }) => {
  const { email, uid } = await signUpToPlanPicker(page, 'signup');

  await expect.poll(() => getEmulatedUserDoc(uid), { timeout: 15_000 }).not.toBeNull();

  const userDoc = await getEmulatedUserDoc(uid);
  expect(userDoc?.fields?.['email']?.stringValue).toBe(email);
  expect(userDoc?.fields?.['emailLower']).toBeUndefined();
  expect(userDoc?.fields?.['status']?.stringValue).toBe('free');
  expect(userDoc?.fields?.['selectedPlan']?.stringValue).toBe('standard');
  expect(userDoc?.fields?.['selectedBilling']?.stringValue).toBe('monthly');
});
