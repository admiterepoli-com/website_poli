import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const ROOT = resolve('.');
const PROJECT_FILES = ['setup', '.factory/lib.sh', '.nvmrc', 'package.json', 'package-lock.json'];

const tempDirs: string[] = [];

function createProject(nodeVersion: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'setup-node-version-test-'));
  tempDirs.push(dir);
  for (const file of PROJECT_FILES) cpSync(join(ROOT, file), join(dir, file));
  mkdirSync(join(dir, 'functions'));
  mkdirSync(join(dir, 'bin'));
  addCommand(dir, 'node', `echo ${nodeVersion}`);
  addCommand(dir, 'npm', `touch "${join(dir, 'npm-ran')}"`);
  addCommand(dir, 'stripe', 'exit 0');
  return dir;
}

function addCommand(projectDir: string, name: string, script: string): void {
  const path = join(projectDir, 'bin', name);
  writeFileSync(path, `#!/bin/sh\n${script}\n`);
  chmodSync(path, 0o755);
}

function runSetup(nodeVersion: string): { status: number | null; stderr: string; installed: boolean } {
  const dir = createProject(nodeVersion);
  const { status, stderr } = spawnSync(join(dir, 'setup'), {
    cwd: dir,
    encoding: 'utf8',
    env: { HOME: dir, PATH: [join(dir, 'bin'), process.env['PATH']].join(delimiter) },
  });
  return { status, stderr, installed: existsSync(join(dir, 'npm-ran')) };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('./setup Node version', () => {
  it.each(['v22.24.0', 'v24.2.0', 'v24.11.1', 'v25.0.0'])(
    'stops on %s before installing anything and says to run nvm install',
    (version) => {
      const { status, stderr, installed } = runSetup(version);

      expect(status).toBe(1);
      expect(stderr).toContain(`you have ${version.slice(1)}`);
      expect(stderr).toContain('nvm install');
      expect(installed).toBe(false);
    },
  );

  it.each(['v24.12.0', 'v24.24.0'])('installs the dependencies on %s', (version) => {
    const { status, installed } = runSetup(version);

    expect(status).toBe(0);
    expect(installed).toBe(true);
  });
});
