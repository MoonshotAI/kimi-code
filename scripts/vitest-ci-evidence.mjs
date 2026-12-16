import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, statfsSync, writeSync } from 'node:fs';
import { onVitestExit, writeSnapshot } from './vitest-exit.mjs';

export const intervalMs = 5000;

export function caseId(title) {
  return createHash('sha256').update(title).digest('hex').slice(0, 32);
}

export function vitestCaseId(project, title) {
  return caseId(project ? `[${project}] ${title}` : title);
}

function readNumber(read, path, pattern) {
  try {
    const value = read(path, 'utf8').match(pattern)?.[1];
    return value === undefined ? null : Number(value);
  } catch {
    return null;
  }
}

function diskSpace() {
  try {
    const { bavail, bsize } = statfsSync('.');
    return Math.floor(bavail * bsize / 2 ** 20);
  } catch {
    return null;
  }
}

export function sample(read = readFileSync, free = diskSpace) {
  const pressure = kind => readNumber(read, `/proc/pressure/${kind}`, /^some .*total=(\d+)/m);
  return {
    time: Date.now(),
    cpuWaitUs: pressure('cpu'),
    ioWaitUs: pressure('io'),
    memoryWaitUs: pressure('memory'),
    availableKiB: readNumber(read, '/proc/meminfo', /^MemAvailable:\s+(\d+)/m),
    oomKills: readNumber(read, '/sys/fs/cgroup/memory.events', /^oom_kill (\d+)/m),
    freeMiB: free(),
  };
}

export function outcomes(modules, onDuplicate = () => {}) {
  const seen = new Map();
  const timings = {};
  for (const module of modules) {
    const project = module.project.name;
    for (const test of module.children.allTests()) {
      const id = vitestCaseId(project, `${module.relativeModuleId} > ${test.fullName}`);
      if (seen.has(id)) {
        if (seen.get(id) !== null) onDuplicate(module.relativeModuleId, id);
        seen.set(id, null);
        delete timings[id];
        continue;
      }
      const state = test.result().state;
      seen.set(id, state);
      if (state === 'failed') {
        const timing = test.diagnostic();
        if (timing) timings[id] = [timing.startTime, Math.ceil(timing.duration)];
      }
    }
  }
  const select = state => [...seen].filter(([, value]) => value === state).map(([id]) => id);
  return { passed: select('passed'), failed: select('failed'), timings, ambiguous: select(null).length };
}

function checkout() {
  const [sha, base, head] = execFileSync('git', ['log', '-1', '--format=%H %P'], { encoding: 'utf8' }).trim().split(' ');
  return { sha, mergeBase: head ? base : null };
}

export default class CiEvidence {
  samples = [];

  onTestRunStart(specifications) {
    this.discovered = specifications.length;
  }

  onInit(vitest) {
    this.file = process.env.CI_TEST_EVIDENCE;
    if (!this.file) return;
    try {
      this.identity = {
        schema: 1,
        runId: Number(process.env.GITHUB_RUN_ID),
        attempt: Number(process.env.GITHUB_RUN_ATTEMPT),
        shard: vitest.config.shard?.index ?? 1,
        shards: vitest.config.shard?.count ?? 1,
        ...checkout(),
      };
      this.record();
      if (!this.file) return;
      this.timer = setInterval(() => this.record(), intervalMs);
      this.timer.unref();
    } catch {
      this.disable();
    }
  }

  record() {
    try {
      this.samples.push(sample());
      writeSnapshot(this.file, { ...this.identity, samples: this.samples });
    } catch {
      this.disable();
    }
  }

  disable() {
    clearInterval(this.timer);
    this.file = undefined;
    console.warn('CI diagnostics unavailable. Test results are unchanged.');
  }

  onTestRunEnd(modules, errors, reason) {
    clearInterval(this.timer);
    if (!this.file) return;
    try {
      const duplicates = new Map();
      const cases = outcomes(modules, file => duplicates.set(file, (duplicates.get(file) ?? 0) + 1));
      for (const [file, count] of duplicates) {
        console.warn(`CI diagnostics excluded ${count} repeated case ID(s) in ${JSON.stringify(file)}. Give each test a distinct name.`);
      }
      this.record();
      if (!this.file) return;
      onVitestExit({ modules, discovered: this.discovered, vitestReason: reason, unhandled: errors.length }, outcome => {
        writeSnapshot(this.file, { ...this.identity, samples: this.samples, results: { ...cases, ...outcome } });
        writeSync(1, `CI diagnostics: ${this.samples.length} samples, ${cases.passed.length} passed, ${cases.failed.length} failed, ${cases.ambiguous} ambiguous case IDs\n`);
      });
    } catch {
      this.disable();
    }
  }
}
