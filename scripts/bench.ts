import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer, type Server } from 'node:net';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseEnv } from 'node:util';

import {
  BENCH_HOST,
  BENCH_PORT_OFFSETS,
  BENCH_PROJECT_ID,
  BENCH_STATE_PATH,
  benchFirebaseConfig,
  benchPorts,
  benchSiteUrl,
  benchWebhookUrl,
  readRunningBench,
  requestedPortOffset,
  type BenchPorts,
  type BenchState,
} from './bench-ports.ts';
import { assertTestStripeKey } from './stripe-setup.ts';

const SITE_DIR = '.astro/bench';
const SECRETS_PATH = resolve('functions/.secret.local');
const FUNCTIONS_ENV_PATH = resolve('functions/.env.local');
const FIREBASE_CONFIG_PATH = resolve('firebase.bench.json');
const START_TIMEOUT_MS = 180_000;
const STOP_TIMEOUT_MS = 20_000;

const env: NodeJS.ProcessEnv = {
  ...process.env,
  PATH: [resolve('node_modules/.bin'), process.env['PATH'], join(homedir(), '.stripe/bin')].join(delimiter),
};

const serviceGroups = new Set<number>();
let stopping = false;

function signalGroup(groupId: number, signal: NodeJS.Signals | 0): boolean {
  try {
    return process.kill(-groupId, signal);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return false;
    throw error;
  }
}

const isGroupRunning = (groupId: number): boolean => signalGroup(groupId, 0);

function trackDescendantGroups(): void {
  const processes = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,pgid='], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .map((line) => {
      const [pid = 0, parentId = 0, groupId = 0] = line.trim().split(/\s+/).map(Number);
      return { pid, parentId, groupId };
    });
  const pending = [...serviceGroups];
  for (let parentId = pending.pop(); parentId !== undefined; parentId = pending.pop()) {
    for (const child of processes.filter((candidate) => candidate.parentId === parentId)) {
      serviceGroups.add(child.groupId);
      pending.push(child.pid);
    }
  }
}

async function stopAll(exitCode: number): Promise<void> {
  if (stopping) return;
  stopping = true;
  trackDescendantGroups();
  for (const groupId of serviceGroups) signalGroup(groupId, 'SIGINT');
  const deadline = Date.now() + STOP_TIMEOUT_MS;
  while ([...serviceGroups].some(isGroupRunning) && Date.now() < deadline) await sleep(100);
  for (const groupId of serviceGroups) signalGroup(groupId, 'SIGKILL');
  if (readRunningBench()?.pid === process.pid) rmSync(BENCH_STATE_PATH);
  process.exit(exitCode);
}

function startService(
  command: string,
  args: string[],
  readyText: string,
  extraEnv: NodeJS.ProcessEnv = {},
): Promise<void> {
  const child = spawn(command, args, {
    detached: true,
    env: { ...env, ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (child.pid !== undefined) serviceGroups.add(child.pid);
  child.stdout.pipe(process.stdout, { end: false });
  child.stderr.pipe(process.stderr, { end: false });

  return new Promise((ready, fail) => {
    child.on('error', (error) => fail(new Error(`${command} did not start: ${error.message}`)));
    child.on('exit', (code) => {
      fail(new Error(`${command} stopped before it was ready (exit code ${code})`));
      if (stopping) return;
      console.error(`bench: ${command} stopped (exit code ${code})`);
      void stopAll(1);
    });
    for (const stream of [child.stdout, child.stderr]) {
      createInterface({ input: stream }).on('line', (line) => {
        if (line.includes(readyText)) ready();
      });
    }
  });
}

function isPortOpen(port: number): Promise<boolean> {
  return new Promise((done) => {
    const socket = connect(port, BENCH_HOST);
    socket.once('connect', () => {
      socket.destroy();
      done(true);
    });
    socket.once('error', () => done(false));
  });
}

function holdPort(port: number): Promise<Server | null> {
  return new Promise((done, fail) => {
    const server = createServer((socket) => socket.destroy());
    server.once('error', (error) => {
      if ('code' in error && error.code === 'EADDRINUSE') done(null);
      else fail(error);
    });
    server.listen(port, BENCH_HOST, () => done(server));
  });
}

async function claimPorts(offset: number): Promise<BenchPorts | null> {
  const ports = benchPorts(offset);
  const lock = await holdPort(ports.lock);
  if (!lock) return null;
  for (const port of Object.values(ports)) {
    if (port !== ports.lock && (await isPortOpen(port))) {
      lock.close();
      return null;
    }
  }
  return ports;
}

async function claimPortSet(): Promise<{ offset: number; ports: BenchPorts }> {
  const requested = requestedPortOffset(process.env);
  for (const offset of requested === undefined ? BENCH_PORT_OFFSETS : [requested]) {
    const ports = await claimPorts(offset);
    if (ports) return { offset, ports };
  }
  throw new Error(
    requested === undefined
      ? 'every port set is in use'
      : `a port of BENCH_PORT_OFFSET=${requested} is in use; unset it to get the next free port set`,
  );
}

function requireNoOtherBenchHere(): void {
  const state = readRunningBench();
  if (state) {
    throw new Error(
      `this worktree already runs a bench (process ${state.pid}, offset ${state.offset}); use another worktree`,
    );
  }
}

function writeBenchFiles(offset: number, ports: BenchPorts): void {
  const state: BenchState = { pid: process.pid, offset };
  mkdirSync(dirname(BENCH_STATE_PATH), { recursive: true });
  writeFileSync(BENCH_STATE_PATH, JSON.stringify(state));
  writeFileSync(FIREBASE_CONFIG_PATH, JSON.stringify(benchFirebaseConfig(ports), null, 2));
  writeFileSync(FUNCTIONS_ENV_PATH, `SITE_ORIGIN=${benchSiteUrl(ports)}\nBENCH_ID=${randomUUID()}\n`);
}

function readStripeKey(): string {
  if (!existsSync(SECRETS_PATH)) throw new Error(`${SECRETS_PATH} is missing; run ./setup first`);
  return assertTestStripeKey(parseEnv(readFileSync(SECRETS_PATH, 'utf8'))['STRIPE_SECRET_KEY']);
}

function writeWebhookSecret(secret: string): void {
  const otherLines = readFileSync(SECRETS_PATH, 'utf8')
    .split('\n')
    .filter((line) => line !== '' && !line.startsWith('STRIPE_WEBHOOK_SECRET='));
  writeFileSync(SECRETS_PATH, [...otherLines, `STRIPE_WEBHOOK_SECRET=${secret}`, ''].join('\n'));
}

async function main(): Promise<void> {
  const stripeEnv = { STRIPE_API_KEY: readStripeKey() };
  requireNoOtherBenchHere();
  const { offset, ports } = await claimPortSet();
  const siteUrl = benchSiteUrl(ports);
  console.log(`bench: port offset ${offset}, site ${siteUrl}, ports ${JSON.stringify(ports)}`);
  writeBenchFiles(offset, ports);

  const webhookSecret = execFileSync('stripe', ['listen', '--print-secret'], {
    env: { ...env, ...stripeEnv },
    encoding: 'utf8',
  }).trim();
  writeWebhookSecret(webhookSecret);

  execFileSync('npm', ['--prefix', 'functions', 'run', 'build'], { env, stdio: 'inherit' });
  execFileSync(
    'astro',
    ['build', '--config', 'astro.bench.config.ts', '--mode', 'bench', '--outDir', SITE_DIR],
    { env: { ...env, BENCH_PORT_OFFSET: String(offset) }, stdio: 'inherit' },
  );

  const started = Promise.all([
    startService(
      'firebase',
      [
        'emulators:start',
        '--config',
        FIREBASE_CONFIG_PATH,
        '--project',
        BENCH_PROJECT_ID,
        '--only',
        'auth,firestore,functions',
      ],
      'All emulators ready',
    ),
    startService(
      'stripe',
      ['listen', '--all-snapshot', '--forward-to', benchWebhookUrl(ports)],
      'Ready!',
      stripeEnv,
    ),
    startService(
      'astro',
      ['preview', '--outDir', SITE_DIR, '--host', BENCH_HOST, '--port', String(ports.site), '--ignore-lock'],
      `${BENCH_HOST}:${ports.site}`,
    ),
  ]);
  const timeout = sleep(START_TIMEOUT_MS, undefined, { ref: false }).then(() => {
    throw new Error(`not ready after ${START_TIMEOUT_MS / 1000} s`);
  });
  await Promise.race([started, timeout]);
  trackDescendantGroups();
  console.log(`\nbench: ready at ${siteUrl} (Ctrl+C stops everything)`);
}

process.on('SIGINT', () => void stopAll(0));
process.on('SIGTERM', () => void stopAll(0));

try {
  await main();
} catch (error) {
  console.error(`bench: ${error instanceof Error ? error.message : String(error)}`);
  await stopAll(1);
}
