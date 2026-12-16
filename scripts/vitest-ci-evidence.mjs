import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, statfsSync, writeFileSync } from 'node:fs';

export const intervalMs = 5000;

export function caseId(title) {
  return createHash('sha256').update(title).digest('hex').slice(0, 32);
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
      const title = `${project ? `[${project}] ` : ''}${module.relativeModuleId} > ${test.fullName}`;
      const id = caseId(title);
      if (seen.has(id)) {
        if (seen.get(id) !== null) onDuplicate(module.relativeModuleId);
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
      this.timer = setInterval(() => this.record(), intervalMs);
      this.timer.unref();
    } catch {
      this.disable();
    }
  }

  record(results) {
    try {
      this.samples.push(sample());
      writeFileSync(this.file, JSON.stringify({ ...this.identity, samples: this.samples, results }));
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
      const results = { ...cases, reason, unhandled: errors.length };
      this.record(results);
      for (const [file, count] of duplicates) {
        console.warn(`CI diagnostics excluded ${count} repeated case ID(s) in ${JSON.stringify(file)}. Give each test a distinct name.`);
      }
      if (this.file) {
        console.log(`CI diagnostics: ${this.samples.length} samples, ${results.passed.length} passed, ${results.failed.length} failed, ${results.ambiguous} ambiguous case IDs`);
      }
    } catch {
      this.disable();
    }
  }
}
