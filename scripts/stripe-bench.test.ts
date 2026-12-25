import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { BENCH_PORT_OFFSETS, benchPorts } from './bench-ports.ts';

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

function walkFiles(dir: string, exts: ReadonlySet<string>): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      results.push(...walkFiles(full, exts));
    } else if (exts.has(extname(entry))) {
      results.push(full);
    }
  }
  return results;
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

  it('keeps the files a bench generates for its own ports ignored by git', () => {
    const generated = ['firebase.bench.json', 'functions/.env.local', '.astro/bench.json'];
    const ignored = spawnSync('git', ['check-ignore', ...generated], { cwd: ROOT, encoding: 'utf8' });
    expect(ignored.stdout.trim().split('\n')).toEqual(generated);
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

    const distFiles = walkFiles(join(ROOT, 'dist'), new Set(['.html', '.js', '.mjs', '.css']));
    expect(distFiles.length).toBeGreaterThan(0);

    const forbidden = [
      'demo-admiterepoli',
      '__BENCH_EMULATORS__',
      ...BENCH_PORT_OFFSETS.flatMap((offset) => Object.values(benchPorts(offset))).flatMap((port) => [
        `127.0.0.1:${port}`,
        `localhost:${port}`,
      ]),
    ];

    let sawRealProject = false;
    const hits: string[] = [];

    for (const file of distFiles) {
      const content = readFileSync(file, 'utf8');
      if (content.includes('admiterepoli-715cb')) sawRealProject = true;
      for (const token of forbidden) {
        if (content.includes(token)) hits.push(`${file}: contains ${token}`);
      }
    }

    expect(hits).toEqual([]);
    expect(sawRealProject).toBe(true);
  }, 30_000);
});
