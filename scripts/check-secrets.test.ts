import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const ROOT = resolve('.');
const LIB_SH = join(ROOT, '.factory/lib.sh');
const GITLEAKS_CONFIG = join(ROOT, '.gitleaks.toml');

const tempDirs: string[] = [];

function createTempRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'check-secrets-test-'));
  tempDirs.push(dir);
  copyFileSync(GITLEAKS_CONFIG, join(dir, '.gitleaks.toml'));
  runGit(dir, ['init', '-q', '-b', 'main']);
  runGit(dir, ['config', 'user.email', 'test@example.com']);
  runGit(dir, ['config', 'user.name', 'Test']);
  commitFiles(dir, { '.gitleaks.toml': undefined }, 'Add gitleaks config');
  return dir;
}

function runGit(cwd: string, args: string[]): void {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  }
}

function commitFiles(cwd: string, files: Record<string, string | undefined>, message: string): void {
  for (const [relativePath, content] of Object.entries(files)) {
    if (content !== undefined) {
      const fullPath = join(cwd, relativePath);
      mkdirSync(dirname(fullPath), { recursive: true });
      writeFileSync(fullPath, content, 'utf8');
    }
    runGit(cwd, ['add', relativePath]);
  }
  runGit(cwd, ['commit', '-q', '-m', message]);
}

function runCheckSecrets(cwd: string): number {
  const result = spawnSync('bash', ['-c', `. "${LIB_SH}" && check_secrets`], {
    cwd,
    encoding: 'utf8',
  });
  return result.status ?? 1;
}

function realisticStripeTestKey(prefix = 'sk_test_', suffix = '51AbCdEfGhIjKlMnOpQrStUvWx'): string {
  return `${prefix}${suffix}`;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('check_secrets and .gitleaks.toml', () => {
  it('allows Stripe lookup keys and fake lower-case test keys', () => {
    const repo = createTempRepo();
    commitFiles(
      repo,
      {
        'src/offers.ts': [
          "export const a = { lookupKey: 'simulation_2026_05_09' };",
          "export const b = { lookup_key: 'student_plus_monthly' };",
          "const lookupKey = 'student_plus_preadmitere';",
          'export const c = lookupKey;',
          '',
        ].join('\n'),
        'functions/src/webhook.test.ts': [
          "const s = new Stripe('sk_test_subscription_webhook_unit');",
          "const rk = 'rk_test_checkout_integration_unit';",
          "const wh = 'whsec_test_subscription_webhook_unit';",
          'export { s, rk, wh };',
          '',
        ].join('\n'),
      },
      'Add lookup keys and fake test keys',
    );

    expect(runCheckSecrets(repo)).toBe(0);
  });

  it('catches a realistic Stripe key in source, tests, or alongside allowlisted values', () => {
    const key = realisticStripeTestKey();
    const cases: Record<string, string> = {
      'src/source.ts': `export const k = '${key}';\n`,
      'src/unit.test.ts': `const s = new Stripe('${key}');\n`,
      'src/lowercase-start.ts': `export const k = '${realisticStripeTestKey('sk_test_', 'abcdefghij1234567890ABCD')}';\n`,
      'src/same-line-lookup.ts': `export const x = { lookupKey: 'simulation_2026_05_09', k: '${key}' };\n`,
      'src/same-line-fake.test.ts': `export const a = 'sk_test_fake_unit', b = '${key}';\n`,
      'src/as-lookup.ts': `export const x = { lookupKey: '${key}' };\n`,
      'src/live-fake.test.ts': `export const k = '${realisticStripeTestKey('sk_live_', 'subscription_webhook_unit')}';\n`,
    };

    for (const [file, content] of Object.entries(cases)) {
      const repo = createTempRepo();
      commitFiles(repo, { [file]: content }, `Plant key in ${file}`);
      expect(runCheckSecrets(repo), file).toBe(1);
    }
  });

  it('scans only commits reachable from HEAD and ignores secrets on other branches', () => {
    const repo = createTempRepo();
    runGit(repo, ['checkout', '-q', '-b', 'other-branch']);
    commitFiles(
      repo,
      { 'src/leaked.ts': `export const k = '${realisticStripeTestKey()}';\n` },
      'Plant key on another branch',
    );
    expect(runCheckSecrets(repo)).toBe(1);

    runGit(repo, ['checkout', '-q', 'main']);
    expect(runCheckSecrets(repo)).toBe(0);
  });
});
