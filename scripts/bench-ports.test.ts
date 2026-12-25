import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import rulesTestConfig from '../firebase.rules-test.json' with { type: 'json' };
import {
  BENCH_PORT_OFFSETS,
  benchFirebaseConfig,
  benchPorts,
  benchSiteUrl,
  benchWebhookUrl,
  requestedPortOffset,
  runningBenchPorts,
} from './bench-ports.ts';

const DEAD_PID = 2 ** 30;

describe('benchPorts', () => {
  it('keeps the default ports at offset 0', () => {
    expect(benchPorts(0)).toMatchObject({ site: 4321, auth: 9099, firestore: 8080, functions: 5001 });
  });

  it('moves every port by the offset', () => {
    const defaults = benchPorts(0);
    const moved = benchPorts(100);
    expect(moved).toMatchObject({ site: 4421, auth: 9199, firestore: 8180, functions: 5101 });
    expect(Object.values(moved)).toEqual(Object.values(defaults).map((port) => port + 100));
  });

  it('gives no port to two port sets, nor to the Firestore rules tests', () => {
    const { hub, logging, firestore } = rulesTestConfig.emulators;
    const ports = BENCH_PORT_OFFSETS.flatMap((offset) => Object.values(benchPorts(offset)));
    const all = [...ports, hub.port, logging.port, firestore.port];
    expect(new Set(all).size).toBe(all.length);
  });
});

describe('bench URLs', () => {
  it('point at the site and the webhook of the port set', () => {
    expect(benchSiteUrl(benchPorts(100))).toBe('http://127.0.0.1:4421');
    expect(benchWebhookUrl(benchPorts(100))).toBe(
      'http://127.0.0.1:5101/demo-admiterepoli/us-central1/stripeWebhook',
    );
  });
});

describe('benchFirebaseConfig', () => {
  it('fixes every emulator port and keeps the functions and rules of firebase.json', () => {
    const config = benchFirebaseConfig(benchPorts(200));
    expect(config.emulators).toEqual({
      auth: { host: '127.0.0.1', port: 9299 },
      firestore: { host: '127.0.0.1', port: 8280, websocketPort: 4633 },
      functions: { host: '127.0.0.1', port: 5201 },
      hub: { host: '127.0.0.1', port: 4630 },
      logging: { host: '127.0.0.1', port: 4631 },
      ui: { enabled: false, host: '127.0.0.1', port: 4632 },
      eventarc: { host: '127.0.0.1', port: 4634 },
      tasks: { host: '127.0.0.1', port: 4635 },
    });
    expect(config.firestore.rules).toBe('firestore.rules');
    expect(config.functions[0]?.source).toBe('functions');
  });
});

describe('requestedPortOffset', () => {
  it('reads BENCH_PORT_OFFSET', () => {
    expect(requestedPortOffset({ BENCH_PORT_OFFSET: '300' })).toBe(300);
    expect(requestedPortOffset({ BENCH_PORT_OFFSET: '0' })).toBe(0);
  });

  it('is undefined when the variable is missing or empty', () => {
    expect(requestedPortOffset({})).toBeUndefined();
    expect(requestedPortOffset({ BENCH_PORT_OFFSET: '' })).toBeUndefined();
  });

  it.each(['50', '-100', '2000', 'abc'])('refuses %s', (value) => {
    expect(() => requestedPortOffset({ BENCH_PORT_OFFSET: value })).toThrow(/multiple of 100/);
  });
});

describe('runningBenchPorts', () => {
  let dir: string;
  let statePath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'bench-state-'));
    statePath = join(dir, 'bench.json');
  });

  afterEach(() => rmSync(dir, { recursive: true }));

  it("uses the port set of this worktree's running bench", () => {
    writeFileSync(statePath, JSON.stringify({ pid: process.pid, offset: 400 }));
    expect(runningBenchPorts({}, statePath)).toEqual(benchPorts(400));
  });

  it('prefers BENCH_PORT_OFFSET', () => {
    writeFileSync(statePath, JSON.stringify({ pid: process.pid, offset: 400 }));
    expect(runningBenchPorts({ BENCH_PORT_OFFSET: '100' }, statePath)).toEqual(benchPorts(100));
  });

  it('fails when no bench runs here, even if a killed one left its state behind', () => {
    expect(() => runningBenchPorts({}, statePath)).toThrow(/no bench runs/);
    writeFileSync(statePath, JSON.stringify({ pid: DEAD_PID, offset: 400 }));
    expect(() => runningBenchPorts({}, statePath)).toThrow(/no bench runs/);
  });
});
