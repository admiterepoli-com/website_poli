import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseEnv } from 'node:util';

import firebaseJson from '../firebase.json' with { type: 'json' };
import { assertTestStripeKey } from './stripe-setup.ts';

const PROJECT_ID = 'demo-admiterepoli';
const HOST = '127.0.0.1';
const SITE_PORT = 4321;
const SITE_DIR = '.astro/bench';
const SECRETS_PATH = resolve('functions/.secret.local');
const START_TIMEOUT_MS = 180_000;
const STOP_TIMEOUT_MS = 20_000;

const { auth, firestore, functions } = firebaseJson.emulators;
const PORTS = [auth.port, firestore.port, functions.port, SITE_PORT];
const WEBHOOK_URL = `http://${HOST}:${functions.port}/${PROJECT_ID}/us-central1/stripeWebhook`;

const env: NodeJS.ProcessEnv = {
  ...process.env,
  PATH: [resolve('node_modules/.bin'), process.env['PATH'], join(homedir(), '.stripe/bin')].join(delimiter),
};

const services: ChildProcess[] = [];
let stopping = false;

const isRunning = (child: ChildProcess): boolean =>
  child.pid !== undefined && child.exitCode === null && child.signalCode === null;

async function stopAll(exitCode: number): Promise<void> {
  if (stopping) return;
  stopping = true;
  for (const child of services) if (isRunning(child)) child.kill('SIGINT');
  const deadline = Date.now() + STOP_TIMEOUT_MS;
  while (services.some(isRunning) && Date.now() < deadline) await sleep(100);
  for (const child of services) {
    if (isRunning(child) && child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
  }
  process.exit(exitCode);
}

/**
 * Resolves once the service prints `readyText`. Each service gets its own process group, so Ctrl+C
 * reaches it once, through `stopAll`.
 */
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
  services.push(child);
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
    const socket = connect(port, HOST);
    socket.once('connect', () => {
      socket.destroy();
      done(true);
    });
    socket.once('error', () => done(false));
  });
}

async function requireFreePorts(): Promise<void> {
  for (const port of PORTS) {
    if (await isPortOpen(port)) throw new Error(`port ${port} is in use; is another bench running?`);
  }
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
  await requireFreePorts();

  const webhookSecret = execFileSync('stripe', ['listen', '--print-secret'], {
    env: { ...env, ...stripeEnv },
    encoding: 'utf8',
  }).trim();
  writeWebhookSecret(webhookSecret);

  execFileSync('npm', ['--prefix', 'functions', 'run', 'build'], { env, stdio: 'inherit' });
  execFileSync('astro', ['build', '--mode', 'bench', '--outDir', SITE_DIR], { env, stdio: 'inherit' });

  const started = Promise.all([
    startService(
      'firebase',
      ['emulators:start', '--project', PROJECT_ID, '--only', 'auth,firestore,functions'],
      'All emulators ready',
    ),
    startService('stripe', ['listen', '--all-snapshot', '--forward-to', WEBHOOK_URL], 'Ready!', stripeEnv),
    startService(
      'astro',
      ['preview', '--outDir', SITE_DIR, '--host', HOST, '--port', String(SITE_PORT), '--ignore-lock'],
      `${HOST}:${SITE_PORT}`,
    ),
  ]);
  const timeout = sleep(START_TIMEOUT_MS, undefined, { ref: false }).then(() => {
    throw new Error(`not ready after ${START_TIMEOUT_MS / 1000} s`);
  });
  await Promise.race([started, timeout]);
  console.log(`\nbench: ready at http://${HOST}:${SITE_PORT} (Ctrl+C stops everything)`);
}

process.on('SIGINT', () => void stopAll(0));
process.on('SIGTERM', () => void stopAll(0));

try {
  await main();
} catch (error) {
  console.error(`bench: ${error instanceof Error ? error.message : String(error)}`);
  await stopAll(1);
}
