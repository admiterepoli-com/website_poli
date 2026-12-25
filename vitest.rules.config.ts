import { defineConfig } from 'vitest/config';

/**
 * Firestore security rules tests. Run through `npm run test:rules`, which starts a dedicated
 * Firestore emulator on its own port (`firebase.rules-test.json`) so it never collides with
 * `npm run bench`.
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/rules/**/*.test.ts'],
    testTimeout: 15_000,
    hookTimeout: 15_000,
  },
});
