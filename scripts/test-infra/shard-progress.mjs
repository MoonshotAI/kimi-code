import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { repeatFiles } from '../e2e-nightly-sample.mjs';

const marker = 'E2E_SHARD_V1 ';
const outcomes = new Set(['passed', 'failed', 'timedOut', 'skipped', 'interrupted']);

function key(scope, project, file, title, repeat) {
  return createHash('sha256').update(JSON.stringify([scope.run, scope.attempt, scope.commit, scope.source, project, file, title, repeat])).digest('hex').slice(0, 32);
}

function testKey(scope, test) {
  const [, project, file] = test.titlePath();
  return key(scope, project, file.replaceAll('\\', '/'), test.title, test.repeatEachIndex);
}

export default class ShardProgress {
  constructor({ env = process.env, write = line => process.stdout.write(line) } = {}) {
    this.env = env;
    this.emit = data => write(`${marker}${JSON.stringify(data)}\n`);
  }

  onBegin(config, suite) {
    const tests = suite.allTests();
    const shard = config.shard;
    this.header = {
      run: this.env.GITHUB_RUN_ID, attempt: Number(this.env.GITHUB_RUN_ATTEMPT),
      source: this.env.E2E_PROGRESS_SOURCE, commit: this.env.E2E_COMMIT,
      platform: process.platform, shard: shard && shard.total > 1 ? [shard.current, shard.total] : null,
      count: tests.length,
    };
    this.emit(this.header);
    this.keys = new Map(tests.map(test => [test, testKey(this.header, test)]));
    const ids = [...this.keys.values()];
    for (let i = 0; i < ids.length; i += 64) this.emit({ plan: ids.slice(i, i + 64) });
  }

  onTestBegin(test) {
    if (test.expectedStatus !== 'skipped') this.emit({ started: this.keys.get(test) });
  }

  onTestEnd(test, result) {
    this.emit({ id: this.keys.get(test), status: result.status });
  }
}

export function sourceOf(name) {
  const repeat = /^Repeat cases three times \(optional, (desktop engine process|desktop|web|tui and acp)\)$/.exec(name);
  if (repeat) return { source: `e2e-results-repeat-${repeat[1].replace(' and ', '-').replaceAll(' ', '-')}` };
  const regular = /^(?:(Windows|macOS) )?(TUI(?: (?:kitty|regular|dom))?|ACP|Desktop|Web) \(optional(?:, (\d+)\/(\d+))?\)$/i.exec(name);
  if (!regular) return undefined;
  const [, os, project, current, total] = regular;
  const parts = [os, project, current].filter(Boolean).join('-').toLowerCase().replace(' ', '-');
  const shard = current ? [Number(current), Number(total)] : null;
  return { source: `e2e-results-${parts}`, shard };
}

function jobMatches(name, header) {
  const expected = sourceOf(name);
  return header.source === expected?.source && (expected.shard === undefined || JSON.stringify(header.shard) === JSON.stringify(expected.shard));
}

function candidates(catalog, header) {
  const regular = catalog.reports.find(r => r.source === header.source);
  const repeat = catalog.repeat?.reports.find(r => r.source === header.source);
  const report = regular ?? repeat;
  const platform = regular?.platform ?? 'linux';
  const shard = report?.shard ? [report.shard.current, report.shard.total] : null;
  if (!report || header.platform !== platform || JSON.stringify(header.shard) !== JSON.stringify(shard)) {
    throw new Error('分片与目录不匹配');
  }
  const selected = repeat && new Set(repeatFiles(catalog.cases.filter(c => c.kind === 'scenario').map(c => c.file), catalog.repeat.day));
  const ids = new Map();
  for (const entry of catalog.cases) {
    if (selected && !selected.has(entry.file)) continue;
    for (const { project, runs } of entry.projects) {
      if (!report.projects.includes(project)) continue;
      const applicable = runs && !Object.hasOwn(entry.platforms, platform);
      for (let index = 0; index < (repeat ? 3 : 1); index++) {
        const id = key(header, project, entry.file, entry.title, index);
        if (ids.has(id)) throw new Error('目录中的用例身份重复');
        ids.set(id, { project, file: entry.file, title: entry.title, repeat: index, applicable });
      }
    }
  }
  return ids;
}

export function partialEvidence(log, catalog, run, jobName) {
  const lines = log.split('\n').flatMap(line => {
    const value = line.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z\s+/, '');
    if (!value.startsWith(marker)) return [];
    const text = value.slice(marker.length).trim();
    if (!text.endsWith('}')) return [];
    return [JSON.parse(text)];
  });
  const [header, ...events] = lines;
  if (!header || typeof header.source !== 'string' || header.run !== String(run.id) || header.attempt !== run.run_attempt ||
      !catalog?.commit || header.commit !== catalog.commit || header.commit !== run.head_sha) {
    throw new Error('缺少本次运行、尝试及提交对应的进度');
  }
  if ((catalog.runId !== undefined && catalog.runId !== header.run) || (jobName && !jobMatches(jobName, header))) {
    throw new Error('日志与作业来源不匹配');
  }
  const valid = candidates(catalog, header);
  const started = new Set();
  const planned = new Set();
  const seen = new Map();
  for (const event of events) {
    if (Array.isArray(event.plan) && !started.size && !seen.size) {
      for (const id of event.plan) {
        if (!valid.has(id) || planned.has(id)) throw new Error('分片清单含未知或重复用例');
        planned.add(id);
      }
    } else if (event.started) {
      if (!planned.has(event.started) || started.has(event.started) || seen.has(event.started)) throw new Error('进度含未知或重复启动项');
      started.add(event.started);
    } else {
      if (!planned.has(event.id) || !outcomes.has(event.status) || seen.has(event.id)) {
        throw new Error('进度含未知或重复结果');
      }
      seen.set(event.id, event.status);
    }
  }
  if (!planned.size || planned.size !== header.count) throw new Error('分片清单不完整');
  const cases = [];
  for (const id of planned) {
    const item = valid.get(id);
    const status = seen.get(id) ?? (started.has(id) ? 'unfinished' : 'unconfirmed');
    if (!item.applicable && ['skipped', 'unconfirmed', 'unfinished'].includes(status)) continue;
    if (!item.applicable) throw new Error('出现不适用用例的执行结果');
    cases.push({ ...item, status });
  }
  const count = state => cases.filter(c => c.status === state).length;
  const passed = count('passed');
  const failed = count('failed') + count('timedOut');
  return {
    source: header.source, run: header.run, attempt: header.attempt, commit: header.commit,
    complete: false, applicable: cases.length, passed, failed, unconfirmed: cases.length - passed - failed,
    unfinished: count('unfinished') + count('interrupted'), skipped: count('skipped'), noStartEvidence: count('unconfirmed'),
    cases,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const [log, catalog, id, attempt] = process.argv.slice(2);
  if (!attempt) throw new Error('Usage: node scripts/test-infra/shard-progress.mjs <job.log> <catalog.json> <run-id> <attempt>');
  const plan = JSON.parse(readFileSync(catalog, 'utf8'));
  const evidence = partialEvidence(readFileSync(log, 'utf8'), plan, { id, run_attempt: Number(attempt), head_sha: plan.commit });
  console.log(JSON.stringify(evidence, null, 2));
}
