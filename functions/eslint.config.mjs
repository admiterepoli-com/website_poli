import js from '@eslint/js';
import tseslint from 'typescript-eslint';

import { commentsPlugin } from '../scripts/eslint-linked-comment.ts';

export default tseslint.config(
  {
    // lib/ is build output.
    ignores: ['lib/', 'node_modules/'],
  },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    languageOptions: { parserOptions: { tsconfigRootDir: import.meta.dirname } },
    plugins: { comments: commentsPlugin },
    rules: {
      'comments/linked-comment': 'error',
      // TypeScript already reports undefined names.
      'no-undef': 'off',
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/ban-ts-comment': 'error',
    },
  },
);
