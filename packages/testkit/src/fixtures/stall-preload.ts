import { subscribe } from 'node:diagnostics_channel';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';

const BEAT_MS = 100;
const GIT = /(?:^|[\\/])git(?:\.exe)?$/i;
const SUBCOMMAND = /^[a-z][a-z-]{0,30}$/;
const OPTIONS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--super-prefix', '--config-env']);

interface SpawnEvent {
  readonly process?: { once(event: 'exit', listener: () => void): unknown };
  readonly options?: { readonly file?: unknown; readonly args?: unknown };
}

function gitSubcommand(options: SpawnEvent['options']): string | undefined {
  if (typeof options?.file !== 'string' || !GIT.test(options.file) || !Array.isArray(options.args)) return undefined;
  for (let index = 1; index < options.args.length; index += 1) {
    const arg: unknown = options.args[index];
    if (typeof arg !== 'string') return 'other';
    if (OPTIONS_WITH_VALUE.has(arg)) index += 1;
    else if (!arg.startsWith('-')) return SUBCOMMAND.test(arg) ? arg : 'other';
  }
  return 'other';
}

function watch(log: string): void {
  const beat = new Int32Array(new SharedArrayBuffer(4));
  const worker = new Worker(join(import.meta.dirname, 'stall-worker.ts'), { workerData: { log, beat }, execArgv: [], env: {} });
  let failed = false;
  worker.on('error', () => {
    failed = true;
  });
  worker.unref();
  setInterval(() => Atomics.add(beat, 0, 1), BEAT_MS).unref();

  const send = (message: object): void => {
    if (failed) return;
    try {
      worker.postMessage(message);
    } catch {
      failed = true;
    }
  };
  let next = 0;
  const running = new WeakMap<object, number>();
  const update = (event: unknown, state: 'started' | 'done'): void => {
    const child = (event as SpawnEvent).process;
    const id = child === undefined ? undefined : running.get(child);
    if (child === undefined || id === undefined) return;
    send({ id, state });
    if (state === 'started') child.once('exit', () => send({ id, state: 'done' }));
  };
  subscribe('tracing:child_process.spawn:start', (event) => {
    const { process: child, options } = event as SpawnEvent;
    const command = gitSubcommand(options);
    if (child === undefined || command === undefined) return;
    const id = (next += 1);
    running.set(child, id);
    send({ id, state: 'starting', command });
  });
  subscribe('tracing:child_process.spawn:end', (event) => update(event, 'started'));
  subscribe('tracing:child_process.spawn:error', (event) => update(event, 'done'));
}

const log = process.env['TESTKIT_STALL_LOG'];
if (log !== undefined && log !== '') {
  try {
    watch(log);
  } catch {
  }
}
