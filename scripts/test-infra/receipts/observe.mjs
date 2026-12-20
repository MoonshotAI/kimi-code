import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { accept, checkUnitAttempts, collect, inspectRun, listRuns, parentIndex, preview, progressReader, query, recent, withArchive } from './actions.mjs';
import { revisions } from './changes.mjs';
import { expectedTree } from './freeze.mjs';
import { git, read } from './inventory.mjs';
import { labelProgress, readLog, reconcile, summary } from './ledger.mjs';
import { prepare } from './queue.mjs';

const hosts = { linux: 'ubuntu-latest', win32: 'windows-latest', darwin: 'macos-15' };
const key = (...parts) => JSON.stringify(parts);
const save = (path, value) => writeFileSync(path, JSON.stringify(value) + '\n');
export function workflowValue(value) {
  if (typeof value !== 'string') return JSON.stringify(value);
  if (!['priority', 'complete'].includes(value)) throw new Error('Unknown replay scope');
  return value;
}
const output = (name, value) => appendFileSync(process.env.GITHUB_OUTPUT, name + '=' + workflowValue(value) + '\n');

export function workflowGaps(runs) {
  return ['CI', 'E2E'].flatMap(kind => {
    const found = runs.filter(w => w.event === 'pull_request' && w.kind === kind);
    if (!found.length) return [kind + ':not-triggered'];
    if (!found.some(w => w.jobs?.some(j => j.assigned))) return [kind + ':not-started'];
    if (kind === 'E2E' && !found.some(w => w.jobs.some(j => j.assigned && /^(?:Windows |macOS )?(?:Web|TUI|ACP|Desktop)\b/i.test(j.name)))) {
      return ['E2E:preview-only'];
    }
    return [];
  });
}

export function outstanding(index, queue, audit, receipts) {
  if (['empty', 'documentation'].includes(queue.status)) return [];
  const result = [];
  for (const stage of ['A', 'B']) {
    const seen = new Set();
    const modules = new Set();
    for (const { slot, entries, issues } of receipts) {
      if (issues?.length) continue;
      if (slot.stage !== stage && !(stage === 'B' && slot.stage === 'C' && (audit.canReuse || (audit.reuseE2E && slot.runner === 'playwright')))) continue;
      for (const r of entries) {
        if (slot.runner === 'playwright') {
          if (['passed', 'failed'].includes(r.status)) seen.add(key(slot.platform, r.project, r.file, r.id));
        } else if (slot.platform === 'linux' && r.tests?.length && !r.loadErrors
            && r.tests.every(t => ['passed', 'failed'].includes(t[1]) && !t[4])) modules.add(key(r.project, r.file));
      }
    }
    const retry = new Set(audit.findings.filter(f => f.key[1] !== 'playwright'
      && (f.key[4] !== null || ['blocked', 'skipped'].includes(f[stage]))
      && !['passed','failed'].includes(f[stage])).map(f => key(f.key[2], f.key[3])));
    const units = queue.units.filter(u => !modules.has(key(u.project, u.file)) || retry.has(key(u.project, u.file)));
    const missing = new Set(index.e2e.filter(r => !seen.has(key(r.os, r.project, r.file, r.id))).map(r => key(r.os, r.project)));
    for (const finding of audit.findings) {
      if (finding.key[1] === 'playwright' && !['passed', 'failed'].includes(finding[stage])) {
        missing.add(key(finding.key[0], finding.key[2]));
      }
    }
    const reports = index.reports.filter(r => r.projects.some(p => missing.has(key(r.platform, p))));
    if (units.length || reports.length) result.push({ stage, units, reports });
  }
  return result;
}

export function workers(todo, event, builds = {}) {
  const tests = [];
  const compile = [];
  for (const { stage, reports, units } of todo) {
    const ref = stage === 'A' ? event.base : event.checkout;
    const build = builds[stage] ?? 0;
    const reconnect = units.some(u => u.file.includes('/test/reconnect/'));
    if (reports.length && !build) compile.push({ stage, ref });
    const shards = Math.min(5, Math.ceil(units.length / 320));
    for (let i = 1; i <= shards; i++) {
      tests.push({ stage, ref, build, runner: hosts.linux, source: 'units-' + i, shard: i + '/' + shards,
        clipboard: i === 1 && units.some(u => u.file === 'packages/pi-tui/test/native-clipboard-linux.test.ts'),
        cli: i === 1 && reconnect, buildCli: i === 1 && reconnect && !reports.length && !build });
    }
    for (const { source, platform, projects } of reports) {
      if (!/^e2e-results-[\w-]+$/.test(source) || !Object.hasOwn(hosts, platform)) throw new Error('Invalid worker');
      tests.push({ stage, ref, build, source, runner: hosts[platform], cli: true,
        desktop: projects.includes('desktop'), browser: projects.includes('desktop') || projects.includes('web') });
    }
  }
  return { tests, compile };
}

export function firstUnits(todo, receipts) {
  const known = new Set();
  const uncertain = new Set();
  for (const { slot, entries, issues } of receipts) {
    if (slot.runner === 'playwright' || slot.platform !== 'linux' || slot.stage !== 'A') continue;
    for (const r of entries) {
      const id = key(slot.stage, r.project, r.file);
      const finished = r.suiteSkipped || (r.tests?.length && r.tests.every(t => ['passed', 'failed', 'skipped'].includes(t[1]) && !t[4]));
      if (!issues?.length && !r.loadErrors && finished) known.add(id);
      else uncertain.add(id);
    }
  }
  return todo.flatMap(({ stage, units }) => {
    const first = units.filter(u => {
      const id = key(stage, u.project, u.file);
      return u.tier < 2 && (!known.has(id) || uncertain.has(id));
    });
    return first.length ? [{ stage, units: first, reports: [] }] : [];
  });
}

export function missingStarts(runs, first) {
  const jobs = runs.filter(w => w.kind === preview && w.event === 'pull_request').flatMap(w => w.jobs);
  return first.filter(({ stage }) => !jobs.some(job => job.assigned && job.name.startsWith('complete / ' + stage + ' units-')))
    .map(({ stage }) => 'priority-' + stage + ':not-started');
}

export function inspect(event, dir) {
  const runs = [];
  const faults = [];
  for (const [kind, sha] of [['push', event.base], ['pull_request', event.head]]) {
    for (const job of listRuns(kind, sha)) {
      try {
        runs.push(inspectRun(job));
      } catch {
        faults.push(job.id + ':missing-job-list');
      }
    }
  }
  save(join(dir, 'runs.json'), { runs, faults });
  try {
    const index = parentIndex(runs, event.base);
    if (index) save(join(dir, 'parent.json'), index);
  } catch {
    faults.push('index:rebuild');
    save(join(dir, 'runs.json'), { runs, faults });
  }
  output('rebuild', !existsSync(join(dir, 'parent.json')));
}

function report(dir, index, queue, audit, progress) {
  if (progress?.length) audit.progress = labelProgress(index, queue, progress);
  save(join(dir, 'audit.json'), audit);
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary(queue, audit));
  return audit;
}

export function observe(event, dir, priorityOnly = false) {
  const { runs, faults } = read(join(dir, 'runs.json'));
  const index = read(join(dir, 'parent.json'));
  const receipts = [];
  const progress = [];
  const readProgressLog = priorityOnly ? undefined : progressReader();
  const builds = {};
  const events = runs.filter(w => w.event === 'pull_request').map(w => w.created).toSorted();
  const cutoff = events[0];
  faults.push(...workflowGaps(runs));
  for (const w of runs) {
    if (w.kind === preview) continue;
    const stage = w.event === 'push' ? 'A' : 'C';
    const commit = stage === 'A' ? event.base : event.checkout;
    const tree = git('rev-parse', commit + '^{tree}').trim();
    const logs = collect(w, { stage, index, commit, tree, progress, readProgressLog }, faults);
    receipts.push(...logs);
    if (w.kind === 'E2E' && w.attempt === 1 && logs.length && ['e2e-cli', 'e2e-desktop'].every(n => w.artifacts.some(a => a.name === n && !a.expired))) {
      builds[stage === 'C' ? 'B' : 'A'] = w.id;
    }
  }
  let history;
  try {
    if (cutoff) history = recent(cutoff, index, runs, receipts);
  } catch {
    faults.push('history:unavailable');
  }
  const queue = prepare(event, index, history);
  for (const w of runs.filter(row => row.kind === preview && String(row.id) !== process.env.GITHUB_RUN_ID)) {
    receipts.push(...readPriorityRun(w, queue, faults));
  }
  const audit = reconcile(index, queue, receipts, faults);
  if (!audit.reuseE2E) delete builds.B;
  const pending = outstanding(index, queue, audit, receipts);
  const first = firstUnits(pending, receipts);
  const absent = priorityOnly ? [] : missingStarts(runs, first);
  if (absent.length) {
    faults.push(...absent);
    audit.faults.push(...absent);
    audit.status = 'review';
  }
  report(dir, index, queue, audit, progress);
  if (absent.length) appendFileSync(process.env.GITHUB_STEP_SUMMARY, '\n首批有待测旧单测，但未找到对应的已分配作业。' + absent.join('、') + '\n');
  const todo = priorityOnly ? first : pending;
  const matrix = workers(todo, event, builds);
  matrix.scope = priorityOnly ? 'priority' : 'complete';
  if (priorityOnly && matrix.tests.some(t => !t.shard || t.runner !== hosts.linux)) throw new Error('Unexpected preview worker');
  matrix.trees = Object.fromEntries(todo.map(({ stage }) => [stage, expectedTree(queue, stage)]));
  save(join(dir, 'queue.json'), queue);
  for (const item of todo) save(join(dir, 'units-' + item.stage + '.json'), { units: item.units });
  save(join(dir, 'receipts.json'), { receipts, faults, progress });
  save(join(dir, 'work.json'), matrix);
  output('tests', matrix.tests);
  output('compile', matrix.compile);
  output('scope', matrix.scope);
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, '\n优先单测项目文件 ' + queue.units.filter(r => r.tier < 2).length
    + '，优先 E2E 身份 ' + queue.e2e.reduce((n, r) => n + (r.tier < 2 ? r.expected : 0), 0)
    + (priorityOnly ? '。本次只补首批旧单测，共 ' : '。完整补测需 ')
    + matrix.tests.length + ' 个分片，另需构建 ' + matrix.compile.length + ' 次。\n');
  save(join(dir, 'runs.json'), runs.map(({ artifacts, ...w }) => ({ ...w, artifacts: artifacts.map(a => a.id) })));
}

export function checkWorker(task, queue, trees, stamp, commands) {
  if (!['A', 'B'].includes(task.stage) || task.ref !== (task.stage === 'A' ? queue.base : queue.checkout)
      || stamp.plan !== queue.digest || stamp.inventory !== queue.inventory || stamp.stage !== task.stage
      || stamp.commit !== task.ref || !stamp.tree || stamp.tree !== trees[task.stage]) throw new Error('Unbound frozen worker');
  const valid = new Set();
  if (task.shard) {
    const part = task.shard.split('/')[0];
    for (const name of ['first', 'rest']) {
      for (const kind of part === '1' ? ['vitest', 'built', 'scripts', 'pi-tui'] : ['vitest']) {
        valid.add([task.stage, name, kind, part].join('-'));
      }
    }
  } else {
    for (const name of ['first', 'rest', 'fallback']) valid.add([task.stage, task.source, name].join('-'));
  }
  for (const row of commands) {
    if (!valid.delete(row.source) || !Number.isInteger(row.code) || typeof row.timedOut !== 'boolean'
       || !Number.isSafeInteger(row.started) || !Number.isSafeInteger(row.ended) || row.ended < row.started) {
      throw new Error('Unexpected or repeated command');
    }
  }
  if (!commands.length) throw new Error('Missing commands');
}

function workerLogs(task, queue, trees, load, run, faults, files) {
  const stamp = JSON.parse(load('stamp.json'));
  const commands = load('commands.jsonl').trim().split('\n').map(line => JSON.parse(line));
  checkWorker(task, queue, trees, stamp, commands);
  if (files?.some(file => !commands.some(c => file === c.source + '.jsonl'))) faults.push(task.source + ':extra-log');
  const platform = Object.keys(hosts).find(os => hosts[os] === task.runner);
  const receipts = [];
  for (const { source, timedOut, code } of commands) {
    if (timedOut || code) faults.push(source + (timedOut ? ':timeout' : ':exit'));
    const runner = task.shard ? /-(scripts|pi-tui)-/.test(source) ? 'node' : 'vitest' : 'playwright';
    try {
      receipts.push(readLog(load(source + '.jsonl'), {
        ...run, stage: task.stage, commit: task.ref, tree: stamp.tree, source, runner, platform,
      }));
    } catch {
      faults.push(source + ':missing-or-corrupt');
    }
  }
  return receipts;
}

export function readPriorityRun(w, queue, faults, archive = withArchive, tree = expectedTree) {
  if (w.event !== 'pull_request' || w.kind !== preview || w.sha !== queue.head) return [];
  const receipts = [];
  const trees = {};
  const priority = new Set(queue.units.filter(u => u.tier < 2).map(u => u.file));
  for (const artifact of w.artifacts) {
    const match = /^frozen-([1-9]\d*)-([AB])-units-([1-5])$/.exec(artifact.name);
    if (!match) continue;
    const [, attempt, stage, shard] = match;
    const ref = stage === 'A' ? queue.base : queue.checkout;
    const task = { stage, ref, source: 'units-' + shard, runner: hosts.linux, shard };
    const run = { run: String(w.id), attempt: Number(attempt), created: Date.parse(w.created) };
    try {
      if (run.attempt > w.attempt) throw new Error('Unknown attempt');
      trees[stage] ??= tree(queue, stage);
      const notes = [];
      const rows = archive(artifact, load => workerLogs(task, queue, trees, load, run, notes));
      const bound = rows.map(row => {
        if (!row.slot.source.startsWith(stage + '-first-') || row.entries.some(r => !priority.has(r.file))) {
          throw new Error('Outside priority queue');
        }
        return accept(w, row, 'complete / ' + stage + ' ' + task.source + ' (optional)', artifact);
      });
      receipts.push(...bound);
      faults.push(...notes);
    } catch {
      faults.push(w.id + ':unreadable-priority-' + artifact.id);
    }
  }
  for (const j of w.jobs) {
    if (j.assigned && /^complete \/ [AB] units-/.test(j.name) && !receipts.some(r => r.slot.job === j.id)) {
      faults.push(w.id + '/' + j.id + ':missing-priority');
    }
  }
  checkUnitAttempts(w, receipts);
  return receipts;
}

export function combine(dir, raw) {
  const index = read(join(dir, 'parent.json'));
  const queue = read(join(dir, 'queue.json'));
  const { receipts, faults, progress } = read(join(dir, 'receipts.json'));
  const { tests, trees } = read(join(dir, 'work.json'));
  for (const task of tests) {
    const path = join(raw, ['frozen', process.env.GITHUB_RUN_ATTEMPT, task.stage, task.source].join('-'));
    try {
      const files = readdirSync(path).filter(p => p !== 'commands.jsonl' && p.endsWith('.jsonl'));
      const run = { run: process.env.GITHUB_RUN_ID, attempt: Number(process.env.GITHUB_RUN_ATTEMPT), created: Date.now() };
      receipts.push(...workerLogs(task, queue, trees, file => readFileSync(join(path, file), 'utf8'), run, faults, files));
    } catch {
      faults.push(task.stage + '/' + task.source + ':missing-or-corrupt');
    }
  }
  return report(dir, index, queue, reconcile(index, queue, receipts, faults), progress);
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const [action, dir, raw] = process.argv.slice(2);
  mkdirSync(dir, { recursive: true });
  if (action === 'combine') combine(dir, raw);
  else {
    const { PR_NUMBER: number, PR_BASE: base, PR_HEAD: head, CHECKOUT: checkout } = process.env;
    if (!/^\d+$/.test(number)) throw new Error('Missing PR');
    const pr = query('pulls/' + number);
    if (pr.head.sha !== head || pr.base.sha !== base || pr.merge_commit_sha !== checkout) throw new Error('Superseded PR checkout');
    const event = revisions({ base, head, checkout });
    if (action === 'inspect') inspect(event, dir);
    else if (action === 'observe') observe(event, dir, process.env.GITHUB_EVENT_NAME === 'pull_request');
    else throw new Error('Unknown action');
  }
}
