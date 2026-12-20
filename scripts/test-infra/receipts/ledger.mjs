import { digest, titleId, verify } from './inventory.mjs';

const key = (...parts) => JSON.stringify(parts);
const known = new Set(['passed', 'failed', 'timedOut', 'skipped', 'interrupted', 'pending', 'unknown']);
const valid = status => known.has(status) ? status : 'unknown';
const passed = status => status === 'passed';
const ran = status => status === 'passed' || status === 'failed';
const counts = () => ({ expected: 0, executed: 0, passed: 0, failed: 0 });
const increment = (target, state) => {
  target.expected++;
  if (ran(state)) target.executed++;
  target[state] = (target[state] ?? 0) + 1;
};

export function readLog(text, slot) {
  const lines = text.trimEnd().split('\n');
  const meta = JSON.parse(lines.shift());
  for (const field of ['run', 'attempt', 'source', 'platform', 'stage', 'commit', 'tree', 'runner']) {
    if (!slot[field] || meta[field] !== slot[field]) throw new Error('Receipt mismatch: ' + field);
  }
  if (meta.schema !== 1) throw new Error('Invalid receipt schema');
  const entries = [];
  const issues = [];
  let finished;
  let expected;
  for (const line of lines) {
    try {
      const row = JSON.parse(line);
      if (finished) throw new Error('trailing records');
      if (row.ended) finished = row;
      else if (Array.isArray(row.expected) && !expected) expected = row.expected;
      else if (row.project && row.file) entries.push(row);
      else throw new Error('unknown record');
    } catch {
      issues.push('corrupt');
    }
  }
  if (!finished) issues.push('interrupted');
  else if (finished.errors || finished.reason === 'interrupted' || finished.reason === 'timedout') issues.push('run-errors');
  const receipt = { slot, entries, issues, started: meta.started, ended: finished?.ended };
  if (slot.runner === 'vitest') {
    if (!expected || entries.length !== finished?.modules) issues.push('incomplete-modules');
    else receipt.selection = expected.map(([project, file]) => key(project, file)).toSorted();
  }
  if (slot.runner === 'playwright') {
    const identity = r => key(r.project, r.file, r.id);
    const results = entries.filter(r => !r.retry).map(identity).toSorted();
    if (!expected || digest(expected.map(identity).toSorted()) !== digest(results)) issues.push('incomplete-cases');
  }
  return receipt;
}

export function shardIssues(receipts) {
  const partitions = new Map();
  const faults = [];
  for (const { slot, entries, selection } of receipts) {
    if (!selection) continue;
    const { stage, platform, run, attempt, source } = slot;
    const group = source.replace(/-vitest-\d+$/, '-vitest');
    const name = key(stage, platform, run, attempt, group);
    const signature = digest(selection);
    if (!partitions.has(name)) partitions.set(name, { signature, files: [] });
    const part = partitions.get(name);
    if (part.signature !== signature) faults.push(source + ':different-selection');
    for (const row of entries) part.files.push(key(row.project, row.file));
  }
  for (const [name, { signature, files }] of partitions) {
    if (digest(files.toSorted()) !== signature) faults.push(name + ':incomplete-shards');
  }
  return faults;
}

export function readE2E(result, catalog, slot) {
  if (result.schema !== 2 || result.repeatEach !== 1 || result.commit !== slot.head || result.runId !== slot.run
      || result.attempt !== slot.attempt || result.shardSource !== slot.source || result.platform !== slot.platform
      || catalog.checkout !== slot.commit || catalog.runId !== slot.run || catalog.commit !== slot.head
      || catalog.attempt !== slot.attempt) throw new Error('Stale E2E receipt');
  const report = catalog.reports.find(r => r.source === slot.source && r.platform === slot.platform);
  if (!report || (report.shard?.current ?? null) !== (result.shard?.current ?? null)
      || (report.shard?.total ?? null) !== (result.shard?.total ?? null)) throw new Error('Wrong E2E shard');
  const entries = result.cases.map(c => {
    if (!report.projects.includes(c.projectName) || c.repeat !== 0) throw new Error('Wrong E2E project or repeat');
    return { project: c.projectName, file: c.file.replaceAll('\\', '/'), id: titleId(c.title), status: valid(c.status) };
  });
  return { slot, entries, issues: result.errors?.length || !['passed', 'failed'].includes(result.status) ? ['incomplete-shard'] : [] };
}

export function attempts(items) {
  if (!items?.length) return { first: 'missing', last: 'missing' };
  const byRun = new Map();
  for (const item of items) {
    const attempt = key(item.run, item.attempt, item.retry ?? 0);
    byRun.set(attempt, byRun.has(attempt) ? 'ambiguous' : item.status);
  }
  const states = [...byRun.values()];
  return { first: states[0], last: states.at(-1) };
}

export function reconcile(index, queue, receipts, issues = [], unitOS = 'linux') {
  verify(index, queue.base);
  const { digest: claim, ...body } = queue;
  if (queue.inventory !== index.digest || digest(body) !== claim) throw new Error('Plan does not match inventory');
  const faults = [...issues, ...queue.problems, ...shardIssues(receipts)];
  const log = new Map();
  const loaded = new Map();
  const modules = new Map();
  const catalog = new Set(index.e2e.map(r => key(r.os, r.project, r.file, r.id)));
  const missing = new Set();
  const outside = { A: 0, B: 0, C: 0 };
  const order = receipts.toSorted((a, b) => (a.slot.created ?? 0) - (b.slot.created ?? 0) || a.slot.attempt - b.slot.attempt);
  const record = (map, name, data) => {
    if (!map.has(name)) map.set(name, []);
    map.get(name).push(data);
  };
  for (const { slot, entries, issues: anomalies } of order) {
    const { runner, stage, platform, run, attempt, source } = slot;
    if (!['A', 'B', 'C'].includes(stage) || slot.commit !== (stage === 'A' ? queue.base : queue.checkout)) {
      faults.push('wrong-revision');
      continue;
    }
    for (const issue of anomalies) faults.push(source + ':' + issue);
    for (const row of entries) {
      const { project, file } = row;
      const root = [platform, runner, project, file];
      if (runner === 'playwright') {
        if (!catalog.has(key(platform, project, file, row.id))) {
          if (row.status === 'skipped') outside[stage]++;
          else missing.add(key(platform, project, file, row.id, stage));
          continue;
        }
        record(log, key(...root, row.id, stage), { run, attempt, source, retry: row.retry, status: valid(row.status) });
        continue;
      }
      if (!['vitest', 'node'].includes(runner) || !Array.isArray(row.tests)) throw new Error('Unknown module');
      const state = row.suiteSkipped ? 'skipped' : row.loadErrors || !row.tests.length ? 'blocked' : 'loaded';
      record(loaded, key(...root, stage), { run, attempt, source, status: state });
      if (!modules.has(key(...root))) modules.set(key(...root), new Map());
      const ids = modules.get(key(...root));
      for (const [hash, status, line, column, retry] of row.tests) {
        const id = key(hash, line, column);
        if (!ids.has(id)) ids.set(id, new Set());
        ids.get(id).add(stage);
        record(log, key(...root, id, stage), { run, attempt, source, status: retry && status === 'passed' ? 'retried' : valid(status) });
      }
    }
  }
  const empty = ['documentation', 'empty'].includes(queue.status);
  const canReuse = !queue.freeze.length && !queue.environment.length;
  const reuseE2E = !queue.environment.length && queue.freeze.every(file => !file.startsWith('tests/e2e/')
    && /^(?:packages|apps)\/[^/]+\/tests?\/.*\.test\.[cm]?[jt]sx?$/.test(file));
  const groups = {};
  const findings = [];
  let reused = 0;
  let extra = missing.size;
  let unpaired = 0;
  const unitFiles = { A: 0, B: 0, C: 0 };
  function compare(root, id, kind, tier) {
    const group = groups[kind] ??= { A: counts(), B: counts(), C: counts(), oldPassed: 0, retained: 0, broken: 0, inconclusive: 0 };
    const item = { key: [...root, id], tier };
    for (const stage of ['A', 'B', 'C']) {
      let list = id === null ? null : log.get(key(...root, id, stage));
      let module = loaded.get(key(...root, stage));
      if (stage === 'B' && (canReuse || (reuseE2E && root[1] === 'playwright')) && !list && !module) {
        list = log.get(key(...root, id, 'C'));
        module = loaded.get(key(...root, 'C'));
        if (list) {
          reused++;
          item.reused = true;
        }
      }
      const result = attempts(list);
      if (!list && module?.length) {
        const blocked = module.some(row => row.status === 'blocked');
        const skipped = module.every(row => row.status === 'skipped');
        if (blocked || skipped) result.first = result.last = blocked ? 'blocked' : 'skipped';
      }
      item[stage] = result.first;
      if (result.first !== result.last) item[stage + 'Last'] = result.last;
      increment(group[stage], result.first);
    }
    if (passed(item.A)) {
      group.oldPassed++;
      if (passed(item.B)) group.retained++;
      else if (item.B === 'failed') group.broken++;
      else group.inconclusive++;
    }
    if (!passed(item.A) || !passed(item.B) || !passed(item.C) || item.ALast || item.BLast || item.CLast) findings.push(item);
  }
  if (!empty) {
    const levels = new Map(queue.e2e.map(r => [key(r.os, r.project, r.file), r.tier]));
    for (const { os, project, file, id, kind } of index.e2e) {
      compare([os, 'playwright', project, file], id, kind, levels.get(key(os, project, file)));
    }
    const unitLevels = new Map(queue.units.map(r => [key(r.project, r.file), r.tier]));
    for (const { project, runner, file } of index.units) {
      const root = [unitOS, runner, project, file];
      const ids = modules.get(key(...root));
      const oldIds = [...(ids ?? [])].filter(([, stages]) => stages.has('A'));
      if (oldIds.length) extra += ids.size - oldIds.length;
      else unpaired += ids?.size ?? 0;
      const loadedOn = stage => loaded.get(key(...root, stage))?.some(row => row.status === 'loaded');
      if (loadedOn('A')) unitFiles.A++;
      if (loadedOn('B') || (canReuse && loadedOn('C'))) unitFiles.B++;
      if (loadedOn('C')) unitFiles.C++;
      const tier = unitLevels.get(key(project, file));
      if (!oldIds.length) compare(root, null, runner + '-modules', tier);
      for (const [id] of oldIds) {
        const rows = log.get(key(...root, id, 'A'));
        const multiplicity = rows.filter(r => r.run === rows[0].run && r.attempt === rows[0].attempt).length;
        for (let i = 0; i < multiplicity; i++) compare(root, id, runner, tier);
      }
    }
  }
  const complete = !empty && !extra && !faults.length && !findings.length && Object.keys(groups).length > 0;
  return { status: empty ? queue.status : complete ? 'passed' : 'review', canReuse, reuseE2E, reused, extra, unpaired, unitFiles, outside, groups, faults, findings };
}

export function summary(queue, audit) {
  const table = Object.entries(audit.groups).map(([kind, g]) => {
    const fmt = r => [r.passed, r.failed, r.expected - r.executed].join(' / ');
    return '| ' + [kind, fmt(g.A), fmt(g.B), fmt(g.C), g.retained + ' / ' + g.oldPassed, g.inconclusive].join(' | ') + ' |';
  });
  return [
    '### 旧测试核对 · ' + audit.status, '',
    '父版 ' + queue.base + '，head ' + queue.head + '，实际检出 ' + queue.checkout + '。',
    '清单 ' + queue.inventory + '。旧单测项目文件 ' + queue.expected.unitModules + '，E2E 身份 ' + queue.expected.e2e + '。', '',
    '| 旧身份 | A 通过 / 失败 / 未确认 | B 同左 | C 同左 | B 保留 / A 通过 | A 通过但 B 未确认 |',
    '|---|---|---|---|---|---|', ...table, '',
    'A 为父版，B 为新实现加旧测试，C 为当前套件。首轮计数，重跑另存。缺少 A 用例时按模块单列。',
    '已加载旧单测项目文件 A / B / C 为 ' + [audit.unitFiles.A, audit.unitFiles.B, audit.unitFiles.C].join(' / ')
      + '。缺 A 无法配对 ' + audit.unpaired + ' 项。加载本身不算用例执行通过。', '',
    '清单以外的 E2E 跳过 A / B / C 为 ' + [audit.outside.A, audit.outside.B, audit.outside.C].join(' / ')
      + '。同项目清单内的跳过仍是未确认。', '',
    '核对异常 ' + audit.faults.length + '，明细 ' + audit.findings.length + '，B 复用 ' + audit.reused + '。仅作观察。',
  ].join('\n') + '\n';
}
