import { digest, titleId, verify } from './inventory.mjs';

const key = (...parts) => JSON.stringify(parts);
const known = new Set(['passed', 'failed', 'timedOut', 'skipped', 'interrupted', 'pending', 'unknown']);
const valid = status => known.has(status) ? status : 'unknown';
const passed = status => status === 'passed';
const ran = status => status === 'passed' || status === 'failed';
const text = value => typeof value === 'string' && value.length > 0;
const position = value => Number.isSafeInteger(value) && value >= 0;
const scene = item => text(item?.project) && text(item.file) && text(item.id);
const moduleCase = item => Array.isArray(item) && item.length === 5 && text(item[0]) && text(item[1])
  && item.slice(2).every(position);
const moduleSpec = item => Array.isArray(item) && item.length === 2 && item.every(text);
const counts = () => ({ expected: 0, executed: 0, passed: 0, failed: 0 });
const increment = (target, state) => {
  target.expected++;
  if (ran(state)) target.executed++;
  target[state] = (target[state] ?? 0) + 1;
};

export function readLog(contents, slot) {
  const lines = contents.trimEnd().split('\n');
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
      if (row.ended && position(row.ended)) finished = row;
      else if (Array.isArray(row.expected) && !expected && row.expected.every(slot.runner === 'playwright' ? scene : moduleSpec)) {
        expected = row.expected;
      } else if (slot.runner === 'playwright' && scene(row) && row.repeat === 0 && position(row.retry) && text(row.status)) entries.push(row);
      else if (slot.runner !== 'playwright' && text(row.project) && text(row.file)
          && Array.isArray(row.tests) && row.tests.every(moduleCase)) entries.push(row);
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
    if (!expected || digest(expected.map(identity).toSorted()) !== digest(results)) {
      issues.push('incomplete-cases');
      const seen = new Set(results);
      receipt.absent = expected?.filter(r => !seen.has(identity(r))) ?? [];
    }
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

export function matchReport(catalog, slot, parent) {
  const reports = catalog.reports.filter(r => r.source === slot.source && r.platform === slot.platform);
  if (reports.length !== 1) throw new Error('Unbound E2E shard');
  const [report] = reports;
  if (parent && (digest(report.projects.toSorted()) !== digest(parent.projects.toSorted())
      || (report.shard?.current ?? null) !== (parent.shard?.current ?? null)
      || (report.shard?.total ?? null) !== (parent.shard?.total ?? null))) throw new Error('E2E matrix changed');
  return report;
}

export function readE2E(result, catalog, slot, parent) {
  if (result.schema !== 2 || result.repeatEach !== 1 || result.commit !== slot.head || result.runId !== slot.run
      || result.attempt !== slot.attempt || result.shardSource !== slot.source || result.platform !== slot.platform
      || catalog.checkout !== slot.commit || catalog.runId !== slot.run || catalog.commit !== slot.head
      || catalog.attempt !== (slot.catalogAttempt ?? slot.attempt) || catalog.attempt > slot.attempt) throw new Error('Stale E2E receipt');
  const report = matchReport(catalog, slot, parent);
  if ((report.shard?.current ?? null) !== (result.shard?.current ?? null)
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

function withModuleStates(items, modules) {
  if (!modules?.size) return items;
  const byRun = new Map();
  for (const row of items ?? []) {
    const id = key(row.run, row.attempt);
    if (!byRun.has(id)) byRun.set(id, []);
    byRun.get(id).push(row);
  }
  return [...modules].flatMap(([id, row]) => byRun.get(id) ?? [{ ...row, status: row.status === 'loaded' ? 'missing' : row.status }]);
}

function sameTitleCandidates(ids) {
  const unique = { A: new Map(), C: new Map() };
  for (const [id, stages] of ids ?? []) {
    const [title] = JSON.parse(id);
    for (const stage of ['A', 'C']) {
      if (!stages.has(stage)) continue;
      const keys = unique[stage];
      keys.set(title, keys.has(title) ? null : id);
    }
  }
  const result = new Map();
  for (const [title, old] of unique.A) {
    const current = unique.C.get(title);
    if (old && current && old !== current) result.set(old, current);
  }
  return result;
}

function firstAttemptFailures(slot, row, failures) {
  const { run, job, attempt, source, platform, runner, stage } = slot;
  if (stage !== 'C' || attempt !== 1 || slot.missingFirst) return;
  const note = (id, status, retry) => {
    if (!retry && (status === 'failed' || status === 'timedOut')) {
      failures.push({ run, job, source, key: [platform, runner, row.project, row.file, id], status });
    }
  };
  if (runner === 'playwright') note(row.id, row.status, row.retry);
  else for (const [hash, status, line, column, retry] of row.tests) note(key(hash, line, column), status, retry);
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
  const unitIndex = new Set(index.units.map(r => key(r.runner, r.project, r.file)));
  const otherModules = new Set();
  const otherCases = new Set();
  const otherScenes = new Set();
  const currentFailures = [];
  const missing = new Set();
  const outside = { A: 0, B: 0, C: 0 };
  const order = receipts.toSorted((a, b) => (a.slot.created ?? 0) - (b.slot.created ?? 0) || a.slot.attempt - b.slot.attempt);
  const record = (map, name, data) => {
    if (!map.has(name)) map.set(name, []);
    map.get(name).push(data);
  };
  for (const { slot, entries, issues: anomalies, absent = [] } of order) {
    const { runner, stage, platform, run, attempt, source } = slot;
    if (!['A', 'B', 'C'].includes(stage) || slot.commit !== (stage === 'A' ? queue.base : queue.checkout)) {
      faults.push('wrong-revision');
      continue;
    }
    for (const issue of anomalies) faults.push(source + ':' + issue);
    for (const { project, file, id } of absent) {
      record(log, key(platform, runner, project, file, id, stage), { run, attempt, source, status: 'missing' });
    }
    for (const row of entries) {
      const { project, file } = row;
      const root = [platform, runner, project, file];
      firstAttemptFailures(slot, row, currentFailures);
      if (runner === 'playwright') {
        if (!catalog.has(key(platform, project, file, row.id))) {
          if (row.status === 'skipped') outside[stage]++;
          else {
            const name = key(platform, project, file, row.id, stage);
            if (stage === 'C') otherScenes.add(name);
            else missing.add(name);
          }
          continue;
        }
        const identity = key(...root, row.id, stage);
        if (slot.missingFirst && !row.retry) record(log, identity, { run, attempt: slot.missingFirst, source, status: 'missing' });
        record(log, identity, { run, attempt, source, retry: row.retry, status: valid(row.status) });
        continue;
      }
      if (!['vitest', 'node'].includes(runner) || !Array.isArray(row.tests)) throw new Error('Unknown module');
      if (!unitIndex.has(key(runner, project, file))) {
        if (stage === 'C') {
          otherModules.add(key(...root));
          for (const [hash, , line, column] of row.tests) otherCases.add(key(...root, hash, line, column));
        } else missing.add(key(...root, stage));
        continue;
      }
      const state = row.suiteSkipped ? 'skipped' : row.loadErrors || !row.tests.length ? 'blocked' : 'loaded';
      const tag = key(...root, stage);
      if (!loaded.has(tag)) loaded.set(tag, new Map());
      const history = loaded.get(tag);
      if (slot.missingFirst) {
        const first = key(run, slot.missingFirst);
        if (!history.has(first)) history.set(first, { run, attempt: slot.missingFirst, source, status: 'missing' });
      }
      const id = key(run, attempt);
      const previous = history.get(id);
      const executed = previous?.executed || row.tests.some(([, result, , , retry]) => !retry && ran(result));
      const status = !previous || state === 'blocked' || previous.status === 'skipped' ? state : previous.status;
      history.set(id, { run, attempt, source, status, executed });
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
  const priority = {};
  const findings = [];
  let reused = 0;
  let candidates = 0;
  let extra = missing.size;
  let unpaired = 0;
  const unitFiles = { A: 0, B: 0, C: 0 };
  const executedFiles = { A: 0, B: 0, C: 0 };
  const loadedWithoutExecution = [];
  function compare(root, id, kind, tier, candidate) {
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
      const result = attempts(withModuleStates(list, module));
      item[stage] = result.first;
      if (result.first !== result.last) item[stage + 'Last'] = result.last;
      increment(group[stage], result.first);
    }
    if (candidate && passed(item.A) && item.C === 'missing') {
      const match = attempts(withModuleStates(log.get(key(...root, candidate, 'C')), loaded.get(key(...root, 'C'))));
      if (match.first === 'passed' && match.last === 'passed') {
        item.currentTitleCandidate = candidate;
        candidates++;
      }
    }
    if (passed(item.A)) {
      group.oldPassed++;
      if (passed(item.B)) group.retained++;
      else if (item.B === 'failed') group.broken++;
      else group.inconclusive++;
    }
    if (id !== null) {
      const band = priority[kind] ??= { first: counts(), rest: counts(), lateFailures: 0, lateCurrent: 0 };
      const early = tier < 2;
      increment(early ? band.first : band.rest, item.B);
      if (!early && passed(item.A) && item.B === 'failed') band.lateFailures++;
      if (!early && item.C === 'failed') band.lateCurrent++;
    }
    if (!passed(item.A) || !passed(item.B) || !passed(item.C) || item.ALast || item.BLast || item.CLast) findings.push(item);
  }
  const levels = new Map(queue.e2e.map(r => [key(r.os, r.project, r.file), r.tier]));
  const unitLevels = new Map(queue.units.map(r => [key(r.project, r.file), r.tier]));
  for (const row of currentFailures) {
    const [os, runner, project, file, id] = row.key;
    const scene = runner === 'playwright';
    const tier = scene ? levels.get(key(os, project, file)) : os === unitOS ? unitLevels.get(key(project, file)) : undefined;
    row.band = tier === undefined ? 'unranked' : tier < 2 ? 'first' : 'rest';
    row.listed = scene ? catalog.has(key(os, project, file, id)) : log.has(key(...row.key, 'A'));
  }
  if (!empty) {
    for (const { os, project, file, id, kind } of index.e2e) {
      compare([os, 'playwright', project, file], id, kind, levels.get(key(os, project, file)));
    }
    for (const { project, runner, file } of index.units) {
      const root = [unitOS, runner, project, file];
      const ids = modules.get(key(...root));
      const hints = sameTitleCandidates(ids);
      const oldIds = [...(ids ?? [])].filter(([, stages]) => stages.has('A'));
      if (oldIds.length) extra += ids.size - oldIds.length;
      else unpaired += ids?.size ?? 0;
      for (const stage of ['A', 'B', 'C']) {
        const history = loaded.get(key(...root, stage)) ?? (stage === 'B' && canReuse ? loaded.get(key(...root, 'C')) : undefined);
        const first = history?.values().next().value;
        if (first?.status !== 'loaded') continue;
        unitFiles[stage]++;
        if (first.executed) executedFiles[stage]++;
        else loadedWithoutExecution.push({ stage, key: root });
      }
      const tier = unitLevels.get(key(project, file));
      if (!oldIds.length) compare(root, null, runner + '-modules', tier);
      for (const [id] of oldIds) {
        const rows = log.get(key(...root, id, 'A'));
        const multiplicity = rows.filter(r => r.run === rows[0].run && r.attempt === rows[0].attempt).length;
        for (let i = 0; i < multiplicity; i++) compare(root, id, runner, tier, hints.get(id));
      }
    }
  }
  const complete = !empty && !extra && !faults.length && !findings.length && !currentFailures.length && Object.keys(groups).length > 0;
  const additional = { currentModules: otherModules.size, currentCases: otherCases.size, currentScenes: otherScenes.size };
  return { status: empty ? queue.status : complete ? 'passed' : 'review', canReuse, reuseE2E, reused, extra, candidates,
    unpaired, unitFiles, executedFiles, loadedWithoutExecution, additional, outside, groups, priority, faults, findings, currentFailures };
}

const display = name => '`' + name.slice(0, 240).replace(/[^\p{L}\p{N}@._/+-]/gu, '?') + '`';

function currentTable(failures) {
  if (!failures?.length) return [];
  const files = new Map();
  const labels = { first: '首批', rest: '后续', unranked: '未排队' };
  for (const row of failures) {
    const owner = row.key.slice(0, 4);
    const id = key(...owner);
    if (!files.has(id)) files.set(id, { owner, band: row.band, failed: 0, timedOut: 0, unmatched: 0 });
    const file = files.get(id);
    file[row.status]++;
    if (!row.listed) file.unmatched++;
  }
  const totals = Object.keys(labels).map(band => failures.filter(r => r.band === band && r.status === 'failed').length);
  const top = [...files.values()].toSorted((a, b) => b.failed - a.failed || b.timedOut - a.timedOut).slice(0, 5);
  return [
    '#### 当前套件 C 的原始失败', '',
    '按工作流第一次尝试的回执逐条统计。首批 / 后续 / 未排队文件中的失败为 ' + totals.join(' / ')
      + '，另有超时 ' + failures.filter(r => r.status === 'timedOut').length + '。文件分组最多列 5 组。', '',
    '| 系统、运行器、项目、文件 | 文件优先级 | 失败 | 超时 | 其中无旧身份记录 |',
    '|---|---|---|---|---|',
    ...top.map(r => '| ' + [r.owner.map(display).join(' '), labels[r.band], r.failed, r.timedOut, r.unmatched].join(' | ') + ' |'),
    '', '旧身份记录来自 A 的单测用例和父版 E2E 目录。未配对项不进入旧测试保留率。重复身份按记录次计，未取得回执的失败无法统计。详见 audit.json 的 currentFailures。', '',
  ];
}

function changedResults(findings) {
  const files = new Map();
  for (const item of findings) {
    if (!passed(item.A) || !['failed', 'blocked', 'timedOut'].includes(item.B)) continue;
    const owner = item.key.slice(0, 4);
    const id = key(...owner);
    if (!files.has(id)) files.set(id, { owner, failed: 0, late: 0, green: 0, blocked: 0, timedOut: 0 });
    const row = files.get(id);
    row[item.B]++;
    if (item.B === 'failed' && item.tier >= 2) row.late++;
    if (item.B === 'failed' && passed(item.C)) row.green++;
  }
  if (!files.size) return [];
  const sorted = [...files.values()].toSorted((a, b) => b.failed - a.failed || b.blocked - a.blocked || b.timedOut - a.timedOut);
  return [
    '#### A 通过后，B 失败、加载受阻或超时的旧测试', '',
    '按系统、运行器、项目、旧文件分组，共 ' + files.size + ' 组，最多列 5 组。后两列仅统计 B 失败项。', '',
    '| 旧测试 | B 失败 | B 受阻 | B 超时 | 首批外失败 | C 同身份通过 |',
    '|---|---|---|---|---|---|',
    ...sorted.slice(0, 5).map(r => '| ' + [r.owner.map(display).join(' '), r.failed, r.blocked, r.timedOut, r.late, r.green].join(' | ') + ' |'),
    '', 'C 通过不能抵消 B 失败。请结合已发布契约、夹具和原断言核对。全部身份见 audit.json 的 findings。', '',
  ];
}

export function labelProgress(index, queue, progress) {
  const prior = new Set(index.e2e.map(r => key(r.os, r.project, r.file, r.id)));
  const first = new Set(queue.e2e.filter(r => r.tier < 2).map(r => key(r.os, r.project, r.file)));
  return progress.map(row => ({
    ...row,
    entries: row.entries.map(item => {
      const { project, file, id } = item;
      const old = prior.has(key(row.platform, project, file, id));
      const band = !old ? 'outside' : first.has(key(row.platform, project, file)) ? 'first' : 'rest';
      return { ...item, band };
    }),
  }));
}

function progressTable(rows) {
  if (!rows?.length) return [];
  const lines = [];
  for (const stage of ['A', 'C']) {
    const jobs = rows.filter(r => r.stage === stage);
    if (!jobs.length) continue;
    const cases = jobs.flatMap(r => r.entries);
    const passes = cases.filter(r => r.status === 'passed').length;
    const failed = cases.filter(r => r.status === 'failed');
    const bands = ['first', 'rest', 'outside'].map(b => failed.filter(r => r.band === b).length);
    lines.push('| ' + [stage, jobs.length, passes, ...bands, cases.length - passes - failed.length].join(' | ') + ' |');
  }
  return [
    '#### E2E 缺报分片的日志线索', '',
    '以下按作业尝试计，含重跑。超时、跳过和中断归入未确认。缺报仍待补测，日志不计入正式回执、复用或保留率。详见 audit.json 的 progress。', '',
    '| 阶段 | 分片 | 通过 | 首批失败 | 首批外旧项失败 | 旧清单外失败 | 未确认 |',
    '|---|---|---|---|---|---|---|',
    ...lines, '',
  ];
}

export function summary(queue, audit) {
  const processErrors = audit.faults.filter(f => typeof f === 'string' && f.endsWith(':run-errors')).length;
  const order = Object.entries(audit.priority).map(([kind, row]) => {
    const ranOf = part => part.executed + ' / ' + part.expected;
    return '| ' + [kind, ranOf(row.first), ranOf(row.rest), row.lateFailures, row.lateCurrent].join(' | ') + ' |';
  });
  const table = Object.entries(audit.groups).map(([kind, g]) => {
    const fmt = r => [r.passed, r.failed, r.expected - r.executed].join(' / ');
    return '| ' + [kind, fmt(g.A), fmt(g.B), fmt(g.C), g.retained + ' / ' + g.oldPassed, g.inconclusive].join(' | ') + ' |';
  });
  return [
    '### 旧测试核对 · ' + audit.status, '',
    ...currentTable(audit.currentFailures),
    ...progressTable(audit.progress),
    ...(processErrors ? ['**运行器异常 ' + processErrors + ' 份。** 保留已落盘的用例状态，相关命令仍待复核。请检查 audit.json 中的 run-errors。', ''] : []),
    '父版 ' + queue.base + '，head ' + queue.head + '，实际检出 ' + queue.checkout + '。',
    '清单 ' + queue.inventory + '。旧单测项目文件 ' + queue.expected.unitModules + '，E2E 身份 ' + queue.expected.e2e + '。', '',
    '| 旧身份 | A 通过 / 失败 / 未确认 | B 同左 | C 同左 | B 保留 / A 通过 | A 通过但 B 未确认 |',
    '|---|---|---|---|---|---|', ...table, '',
    'A 为父版，B 为新实现加旧测试，C 为当前套件。首轮计数，重跑另存。缺少 A 用例时按模块单列。',
    '', ...changedResults(audit.findings),
    '已加载旧单测项目文件 A / B / C 为 ' + [audit.unitFiles.A, audit.unitFiles.B, audit.unitFiles.C].join(' / ')
      + '，其中首轮至少一条通过或失败的文件为 ' + [audit.executedFiles.A, audit.executedFiles.B, audit.executedFiles.C].join(' / ')
      + '。仅加载而无执行证据的文件见 loadedWithoutExecution。缺 A 无法配对 ' + audit.unpaired + ' 项。', '',
    '| 可核对身份 | B 首批执行 / 应有 | B 后续执行 / 应有 | 首批外 A 通过而 B 失败 | 首批外旧身份 C 失败 |',
    '|---|---|---|---|---|', ...order, '',
    '单测用例分母来自 A，E2E 分母来自父版目录。没有回执的部分不能推断是否漏掉失败。旧测试通过不能证明还会拦住原缺陷。', '',
    'C 中另有 ' + audit.candidates + ' 个原位置缺失但同文件唯一同名的通过项。仅作核对线索，不能替代原断言。', '',
    'C 在旧清单外另见 ' + audit.additional.currentModules + ' 份单测项目文件、其中 ' + audit.additional.currentCases
      + ' 个身份，以及 ' + audit.additional.currentScenes + ' 个未跳过的 E2E 身份。新增和改名都需独立核对。', '',
    '清单以外的 E2E 跳过 A / B / C 为 ' + [audit.outside.A, audit.outside.B, audit.outside.C].join(' / ')
      + '。同项目清单内的跳过仍是未确认。', '',
    '核对异常 ' + audit.faults.length + '，明细 ' + audit.findings.length + '，未对齐项 ' + audit.extra
      + '，B 复用 ' + audit.reused + '。参阅工件中的 queue.json 与 audit.json。仅作观察。',
  ].join('\n') + '\n';
}
