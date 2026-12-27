import { signUpToPlanPicker } from './accounts';
import { expect, readUserFields, test } from './fixtures';

test('signing up through the auth modal creates users/{uid} in the emulated Firestore', async ({ page }) => {
  const { email, uid } = await signUpToPlanPicker(page, 'signup');

  await expect
    .poll(() => readUserFields(uid), { timeout: 15_000 })
    .toEqual({
      email,
      status: 'free',
      selectedPlan: 'standard',
      selectedBilling: 'monthly',
      createdAt: expect.any(String),
    });
});
