import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { repeatFiles } from '../e2e-nightly-sample.mjs';

const marker = 'E2E_SHARD_V1 ';
const outcomes = new Set(['passed', 'failed', 'timedOut', 'skipped', 'interrupted']);

function key(project, file, title, repeat) {
  return createHash('sha256').update(JSON.stringify([project, file, title, repeat])).digest('hex').slice(0, 32);
}

function testKey(test) {
  const [, project, file] = test.titlePath();
  return key(project, file.replaceAll('\\', '/'), test.title, test.repeatEachIndex);
}

export default class ShardProgress {
  constructor({ env = process.env, write = line => process.stdout.write(line) } = {}) {
    this.env = env;
    this.emit = data => write(`${marker}${JSON.stringify(data)}\n`);
  }

  onBegin(config, suite) {
    const tests = suite.allTests().map(testKey);
    const shard = config.shard;
    this.emit({
      run: this.env.GITHUB_RUN_ID, attempt: Number(this.env.GITHUB_RUN_ATTEMPT),
      source: this.env.E2E_PROGRESS_SOURCE, commit: this.env.E2E_COMMIT,
      platform: process.platform, shard: shard && shard.total > 1 ? [shard.current, shard.total] : null,
      count: tests.length,
    });
    for (let i = 0; i < tests.length; i += 64) this.emit({ plan: tests.slice(i, i + 64) });
  }

  onTestEnd(test, result) {
    this.emit({ id: testKey(test), status: result.status });
  }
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
        const id = key(project, entry.file, entry.title, index);
        if (ids.has(id)) throw new Error('目录中的用例身份重复');
        ids.set(id, { project, file: entry.file, title: entry.title, repeat: index, applicable });
      }
    }
  }
  return ids;
}

export function partialEvidence(log, catalog, run) {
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
  const valid = candidates(catalog, header);
  const planned = new Set();
  const seen = new Map();
  for (const event of events) {
    if (Array.isArray(event.plan) && !seen.size) {
      for (const id of event.plan) {
        if (!valid.has(id) || planned.has(id)) throw new Error('分片清单含未知或重复用例');
        planned.add(id);
      }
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
    const status = seen.get(id) ?? 'unconfirmed';
    if (!item.applicable && ['skipped', 'unconfirmed'].includes(status)) continue;
    if (!item.applicable) throw new Error('出现不适用用例的执行结果');
    cases.push({ ...item, status });
  }
  const count = state => cases.filter(c => c.status === state).length;
  const passed = count('passed');
  const failed = count('failed') + count('timedOut');
  return {
    source: header.source, run: header.run, attempt: header.attempt, commit: header.commit,
    complete: false, applicable: cases.length, passed, failed, unconfirmed: cases.length - passed - failed,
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
