import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { BASE_COMMIT } from './visual.config.ts';

export const REFERENCE = resolve('.visual', `reference-${BASE_COMMIT}`);

/** Rebuilds the site as it was at BASE_COMMIT into REFERENCE, once. */
export function prepareReference(): void {
  if (existsSync(join(REFERENCE, 'index.html'))) return;
  mkdirSync(REFERENCE, { recursive: true });
  for (const dir of ['legacy', 'public']) {
    const tar = execFileSync('git', ['archive', BASE_COMMIT, dir], { maxBuffer: 1024 ** 3 });
    execFileSync('tar', ['-x', '--strip-components=1', '-C', REFERENCE], { input: tar });
  }
}
