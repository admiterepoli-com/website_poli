import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import firebaseJson from '../firebase.json' with { type: 'json' };

export const BENCH_HOST = '127.0.0.1';
export const BENCH_PROJECT_ID = 'demo-admiterepoli';
export const BENCH_STATE_PATH = resolve('.astro/bench.json');

const OFFSET_STEP = 100;
const MAX_OFFSET = 1900;

/** Two benches never share a port because the last two digits of every base port differ. */
const BASE_PORTS = {
  site: 4321,
  auth: firebaseJson.emulators.auth.port,
  firestore: firebaseJson.emulators.firestore.port,
  functions: firebaseJson.emulators.functions.port,
  hub: 4430,
  logging: 4431,
  ui: 4432,
  firestoreWebsocket: 4433,
  eventarc: 4434,
  tasks: 4435,
  lock: 4436,
};

export type BenchPorts = typeof BASE_PORTS;

export interface BenchState {
  pid: number;
  offset: number;
}

export const BENCH_PORT_OFFSETS: readonly number[] = Array.from(
  { length: MAX_OFFSET / OFFSET_STEP + 1 },
  (_, index) => index * OFFSET_STEP,
);

export function benchPorts(offset: number): BenchPorts {
  return {
    site: BASE_PORTS.site + offset,
    auth: BASE_PORTS.auth + offset,
    firestore: BASE_PORTS.firestore + offset,
    functions: BASE_PORTS.functions + offset,
    hub: BASE_PORTS.hub + offset,
    logging: BASE_PORTS.logging + offset,
    ui: BASE_PORTS.ui + offset,
    firestoreWebsocket: BASE_PORTS.firestoreWebsocket + offset,
    eventarc: BASE_PORTS.eventarc + offset,
    tasks: BASE_PORTS.tasks + offset,
    lock: BASE_PORTS.lock + offset,
  };
}

export function benchSiteUrl(ports: BenchPorts): string {
  return `http://${BENCH_HOST}:${ports.site}`;
}

export function benchWebhookUrl(ports: BenchPorts): string {
  return `http://${BENCH_HOST}:${ports.functions}/${BENCH_PROJECT_ID}/us-central1/stripeWebhook`;
}

export function benchFirebaseConfig(ports: BenchPorts) {
  const at = (port: number) => ({ host: BENCH_HOST, port });
  return {
    ...firebaseJson,
    emulators: {
      auth: at(ports.auth),
      firestore: { ...at(ports.firestore), websocketPort: ports.firestoreWebsocket },
      functions: at(ports.functions),
      hub: at(ports.hub),
      logging: at(ports.logging),
      eventarc: at(ports.eventarc),
      tasks: at(ports.tasks),
      ui: { ...firebaseJson.emulators.ui, ...at(ports.ui) },
    },
  };
}

export function requestedPortOffset(env: NodeJS.ProcessEnv): number | undefined {
  const value = env['BENCH_PORT_OFFSET'];
  if (!value) return undefined;
  const offset = Number(value);
  if (!BENCH_PORT_OFFSETS.includes(offset)) {
    throw new Error(
      `BENCH_PORT_OFFSET must be a multiple of ${OFFSET_STEP} from 0 to ${MAX_OFFSET}, got "${value}"`,
    );
  }
  return offset;
}

function isProcessRunning(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

export function readRunningBench(path = BENCH_STATE_PATH): BenchState | undefined {
  if (!existsSync(path)) return undefined;
  const state = JSON.parse(readFileSync(path, 'utf8')) as BenchState;
  return isProcessRunning(state.pid) ? state : undefined;
}

export function runningBenchPorts(
  env: NodeJS.ProcessEnv = process.env,
  statePath = BENCH_STATE_PATH,
): BenchPorts {
  const offset = requestedPortOffset(env) ?? readRunningBench(statePath)?.offset;
  if (offset === undefined) {
    throw new Error('no bench runs from this worktree: start `npm run bench`, or set BENCH_PORT_OFFSET');
  }
  return benchPorts(offset);
}
