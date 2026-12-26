import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { listFiles } from './list-files.ts';

const ROOT = resolve('.');

interface PackageJson {
  scripts?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

interface FirebaseJson {
  emulators?: {
    auth?: { port?: number };
    firestore?: { port?: number };
    functions?: { port?: number };
  };
}

describe('test bench configuration', () => {
  it('declares bench and test:bench scripts and firebase-tools devDependency in package.json', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as PackageJson;
    expect(pkg.scripts?.['bench']).toBeTruthy();
    expect(pkg.scripts?.['test:bench']).toBeTruthy();
    expect(pkg.scripts?.['test:bench']).not.toBe(pkg.scripts?.['test:e2e']);
    expect(pkg.devDependencies?.['firebase-tools']).toBeTruthy();
  });

  it('configures auth, firestore and functions emulators in firebase.json', () => {
    const firebase = JSON.parse(readFileSync(join(ROOT, 'firebase.json'), 'utf8')) as FirebaseJson;
    expect(firebase.emulators?.auth?.port).toBeTypeOf('number');
    expect(firebase.emulators?.firestore?.port).toBeTypeOf('number');
    expect(firebase.emulators?.functions?.port).toBeTypeOf('number');
  });

  it('keeps functions/.secret.local ignored by git', () => {
    const gitignore = readFileSync(join(ROOT, '.gitignore'), 'utf8');
    const lines = gitignore.split(/\r?\n/).map((l) => l.trim());
    expect(lines.some((l) => l === '.secret.local' || l === 'functions/.secret.local')).toBe(true);
  });
});

describe('production build emulator isolation', () => {
  it('normal npm run build contains no demo-admiterepoli or emulator code and keeps real project config', () => {
    const cleanEnv: NodeJS.ProcessEnv = {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/EMULATOR|BENCH/i.test(key))),
      ASTRO_TELEMETRY_DISABLED: '1',
    };

    const build = spawnSync('npm', ['run', 'build'], {
      cwd: ROOT,
      env: cleanEnv,
      encoding: 'utf8',
    });
    expect(build.status, build.stderr || build.stdout).toBe(0);

    const distFiles = listFiles(join(ROOT, 'dist')).filter((file) => /\.(html|m?js|css)$/.test(file));
    expect(distFiles.length).toBeGreaterThan(0);

    const forbidden = [
      'demo-admiterepoli',
      '127.0.0.1:9099',
      'localhost:9099',
      '127.0.0.1:8080',
      'localhost:8080',
      '127.0.0.1:5001',
      'localhost:5001',
    ];

    let sawRealProject = false;
    const hits: string[] = [];

    for (const file of distFiles) {
      const content = readFileSync(join(ROOT, 'dist', file), 'utf8');
      if (content.includes('admiterepoli-715cb')) sawRealProject = true;
      for (const token of forbidden) {
        if (content.includes(token)) hits.push(`${file}: contains ${token}`);
      }
    }

    expect(hits).toEqual([]);
    expect(sawRealProject).toBe(true);
  }, 30_000);
});
