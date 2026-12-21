import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, statfsSync, writeSync } from 'node:fs';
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
  const collisions = new Map();
  const comparable = state => Number(state === 'passed' || state === 'failed');
  const timings = {};
  for (const module of modules) {
    const project = module.project.name;
    for (const test of module.children.allTests()) {
      const id = vitestCaseId(project, `${module.relativeModuleId} > ${test.fullName}`);
      const state = test.result().state;
      if (seen.has(id)) {
        const group = collisions.get(id) ?? {
          project, file: module.relativeModuleId, cases: 1, excluded: comparable(seen.get(id)),
        };
        group.cases++;
        group.excluded += comparable(state);
        collisions.set(id, group);
        seen.set(id, null);
        delete timings[id];
        continue;
      }
      seen.set(id, state);
      if (state === 'failed') {
        const timing = test.diagnostic();
        if (timing) timings[id] = [timing.startTime, Math.ceil(timing.duration)];
      }
    }
  }
  for (const [id, group] of collisions) onDuplicate(group.file, id, group);
  const select = state => [...seen].filter(([, value]) => value === state).map(([id]) => id);
  return { passed: select('passed'), failed: select('failed'), timings, ambiguous: collisions.size };
}

export function failureEvidence(result, matched) {
  if (!result) return '缺少用例结果，请核对作业日志';
  const identified = result.failed.length;
  const failed = Math.max(result.counts?.failed ?? 0, identified);
  const facts = [];
  if (failed) facts.push(`用例失败 ${failed} 项${failed > identified ? `，其中 ${failed - identified} 项无独立标识` : ''}`);
  else facts.push(result.counts ? '未记录失败用例' : '未记录失败用例 ID');
  if (matched !== undefined && identified > matched) facts.push(`${identified - matched} 个失败用例 ID 没有匹配注解`);
  if (result.unhandled > 0) facts.push(`未处理异常 ${result.unhandled} 个`);
  if (result.reason === 'interrupted') facts.push('运行中断');
  if (Number.isInteger(result.exitCode)) facts.push(`进程退出 ${result.exitCode}`);
  if (!failed && !result.unhandled) facts.push('请查作业日志和套件错误');
  return facts.join(' · ');
}

function appendCaseSummary(identity, outcome, duplicates, failure) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (!file) return;
  try {
    if (process.env.CI_TEST_SUMMARY !== 'true') {
      if (failure) appendFileSync(file, `\n**Vitest 失败定位**　${failure}\n`);
      return;
    }
    const rows = [...duplicates.values()];
    const total = key => rows.reduce((sum, row) => sum + row[key], 0);
    const label = value => String(value || 'default').replace(/[\r\n`|<>]/g, '_').slice(0, 220);
    const lines = [
      `### Vitest 用例标识 · 分片 ${identity.shard}/${identity.shards}`,
      ...(failure ? [`**失败定位**　${failure}`, ''] : []),
      `本片返回 ${outcome.counts.files} 个测试文件，发现 ${total('groups')} 组重名，涉及 ${total('cases')} 条用例，${total('excluded')} 条通过或失败结果无法独立归因。`,
    ];
    if (rows.length) {
      lines.push('', '请用能区分参数含义的标题。用例数包括跳过项，未归因数只统计通过或失败的结果。', '',
        '| 项目 | 文件 | 重名组 | 用例数 | 未归因数 |', '|---|---|---:|---:|---:|');
      for (const row of rows.slice(0, 50)) {
        lines.push(`| \`${label(row.project)}\` | \`${label(row.file)}\` | ${row.groups} | ${row.cases} | ${row.excluded} |`);
      }
      if (rows.length > 50) lines.push('', '这里只列前 50 个文件，完整文件列表见作业日志。');
    }
    appendFileSync(file, `\n${lines.join('\n')}\n`);
  } catch {
    console.warn('CI case summary unavailable. Test results are unchanged.');
  }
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
    try {
      if (!this.file) {
        if (!process.env.CI_TEST_EVIDENCE && (reason !== 'passed' || errors.length)) {
          console.warn(`[Vitest 失败定位] ${failureEvidence({ ...outcomes(modules), unhandled: errors.length, reason })}`);
        }
        return;
      }
      const duplicates = new Map();
      const cases = outcomes(modules, (file, _, { project, cases, excluded }) => {
        const key = JSON.stringify([project, file]);
        const row = duplicates.get(key) ?? { project, file, groups: 0, cases: 0, excluded: 0 };
        row.groups++;
        row.cases += cases;
        row.excluded += excluded;
        duplicates.set(key, row);
      });
      for (const { file, groups } of duplicates.values()) {
        console.warn(`CI diagnostics excluded ${groups} repeated case ID(s) in ${JSON.stringify(file)}. Give each test a distinct name.`);
      }
      this.record();
      if (!this.file) return;
      onVitestExit({ modules, discovered: this.discovered, vitestReason: reason, unhandled: errors.length }, outcome => {
        writeSnapshot(this.file, { ...this.identity, samples: this.samples, results: { ...cases, ...outcome } });
        const failure = outcome.reason === 'passed' ? undefined : failureEvidence({ ...cases, ...outcome });
        if (failure) writeSync(1, `[Vitest 失败定位] ${failure}\n`);
        appendCaseSummary(this.identity, outcome, duplicates, failure);
        writeSync(1, `CI diagnostics: ${this.samples.length} samples, ${cases.passed.length} passed, ${cases.failed.length} failed, ${cases.ambiguous} ambiguous case IDs\n`);
      });
    } catch {
      this.disable();
    }
  }
}
