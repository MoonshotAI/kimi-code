import { randomBytes } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { parentPort, workerData } from 'node:worker_threads';

const TICK_MS = 100;
const POOL_CHECK_MS = 500;
const SAMPLE_MS = 1000;
const FIRST_REPORT_MS = 1000;
const OWN_DELAY_MS = 500;
const STEADY_BEATS = 10;

interface Sample {
  readonly at: number;
  readonly process: number;
  readonly busy: number;
  readonly total: number;
}

interface Wait {
  readonly kind: string;
  since: number;
  detail: string;
  base?: Sample;
  nextReport: number;
}

const { log, beat, role } = workerData as { readonly log: string; readonly beat: Int32Array; readonly role: string };
const git = new Map<number, Wait>();
let samples: Sample[] = [sample()];
let steadyBeats = 0;
let lastBeat = Atomics.load(beat, 0);
let main = wait('main-thread');
let pool: Wait | undefined;
let nextPoolCheck = 0;
let lastTick = performance.now();

function sample(): Sample {
  let busy = 0;
  let total = 0;
  for (const { times } of cpus()) {
    const used = times.user + times.nice + times.sys + times.irq;
    busy += used;
    total += used + times.idle;
  }
  const { user, system } = process.cpuUsage();
  return { at: performance.now(), process: (user + system) / 1000, busy, total };
}

function wait(kind: string, detail = ''): Wait {
  return { kind, since: performance.now(), detail, nextReport: FIRST_REPORT_MS };
}

function write(kind: string, state: string, waited: number, detail: string, base: Sample | undefined): void {
  const now = sample();
  const cpu = base === undefined
    ? ''
    : ` processCpu=${percent(now.process - base.process, now.at - base.at)} machineCpu=${percent(now.busy - base.busy, now.total - base.total)}`;
  appendFileSync(log, `${new Date().toISOString()} WARN  stall  kind=${kind} state=${state} waitedMs=${Math.round(waited)}${detail}${cpu}${role} pid=${process.pid}\n`);
}

function percent(part: number, whole: number): string {
  return whole <= 0 ? '?' : `${Math.round((part / whole) * 100)}%`;
}

function check(item: Wait): void {
  const waited = performance.now() - item.since;
  if (waited < item.nextReport || steadyBeats < STEADY_BEATS) return;
  item.base ??= samples.findLast(({ at }) => at <= item.since) ?? samples[0];
  write(item.kind, 'ongoing', waited, item.detail, item.base);
  item.nextReport *= 2;
}

function finish(item: Wait): void {
  if (item.nextReport > FIRST_REPORT_MS) write(item.kind, 'over', performance.now() - item.since, item.detail, item.base);
}

function tick(): void {
  const now = performance.now();
  const late = now - lastTick - TICK_MS;
  lastTick = now;
  if (late > OWN_DELAY_MS) {
    for (const item of [main, ...(pool === undefined ? [] : [pool]), ...git.values()]) item.since += late;
    if (late >= FIRST_REPORT_MS && steadyBeats >= STEADY_BEATS) write('whole-process', 'over', late, '', samples.at(-1));
  }
  const beats = Atomics.load(beat, 0);
  if (beats === lastBeat) {
    if (steadyBeats < STEADY_BEATS && now - main.since > OWN_DELAY_MS) steadyBeats = 0;
    main.detail = [...git.values()].some(({ detail }) => detail.includes('phase=starting')) ? ' during=starting-git' : '';
    check(main);
  } else {
    lastBeat = beats;
    steadyBeats += 1;
    finish(main);
    main = wait('main-thread');
  }
  if (pool !== undefined) check(pool);
  else if (now >= nextPoolCheck) {
    const probe = wait('thread-pool');
    pool = probe;
    nextPoolCheck = now + POOL_CHECK_MS;
    randomBytes(1, () => {
      finish(probe);
      pool = undefined;
    });
  }
  for (const item of git.values()) check(item);
  if (now - samples.at(-1)!.at >= SAMPLE_MS) samples = [...samples.slice(-3), sample()];
}

function guarded<T extends unknown[]>(run: (...args: T) => void): (...args: T) => void {
  return (...args) => {
    try {
      run(...args);
    } catch {
      process.exit();
    }
  };
}

parentPort?.on('message', guarded(({ id, state, command }: { readonly id: number; readonly state: 'starting' | 'started' | 'exited' | 'done'; readonly command?: string }) => {
  if (state === 'starting') {
    git.set(id, wait('git', ` command=${command} phase=starting`));
    return;
  }
  const item = git.get(id);
  if (item === undefined) return;
  const elapsed = Math.round(performance.now() - item.since);
  if (state === 'started') item.detail = item.detail.replace('phase=starting', `phase=running startMs=${elapsed}`);
  else if (state === 'exited') item.detail = `${item.detail.replace('phase=running', 'phase=output-open')} exitMs=${elapsed}`;
  else {
    git.delete(id);
    item.detail = item.detail.replace(/phase=\S+/, 'phase=closed');
    finish(item);
  }
}));
setInterval(guarded(tick), TICK_MS);
