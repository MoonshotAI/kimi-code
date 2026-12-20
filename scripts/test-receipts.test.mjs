import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';

import ShardProgress from './test-infra/shard-progress.mjs';
import { accept, census, collect, executionJobs, jobName, prior, unitLogs } from './test-infra/receipts/actions.mjs';
import { overview, survey } from './test-infra/receipts/census.mjs';
import { orderedRuns, partition, testList } from './test-infra/receipts/e2e.mjs';
import { batches } from './test-infra/receipts/execute.mjs';
import { interruptions, mainSummary } from './test-infra/receipts/interruptions.mjs';
import { labelProgress, readE2E, readLog, reconcile, shardIssues, summary } from './test-infra/receipts/ledger.mjs';
import { checkWorker, firstUnits, missingStarts, outstanding, readPriorityRun, workers, workflowGaps, workflowValue } from './test-infra/receipts/observe.mjs';

import { fixtureChains, imports } from './test-infra/receipts/changes.mjs';
import { digest, titleId, verify } from './test-infra/receipts/inventory.mjs';
import { modulePriorities } from './test-infra/receipts/priority.mjs';
import { plan } from './test-infra/receipts/queue.mjs';
import { failureNotice } from './test-infra/receipts/record.mjs';

const base = 'a'.repeat(40);
const event = { base, checkout: 'b'.repeat(40), head: 'c'.repeat(40) };
const file = 'apps/kimi-code/test/tui/old.test.ts';
const target = 'scenarios/accounts/open.spec.ts';
const projects = ['cli', 'cli-tui-dom'];
const units = projects.map(project => ({ runner: 'vitest', project, file }));
const e2e = ['linux', 'win32', 'darwin'].map(os => ({ os, project: 'web', file: target, id: 'old', kind: 'scenario' }));
const old = { base, units, e2e, problems: [] };
const index = { ...old, digest: digest(old) };

function snapshot(number, head, suites = [], more = false) {
  const commit = { oid: head, checkSuites: { pageInfo: { hasPreviousPage: more }, nodes: suites } };
  return { number, state: 'OPEN', isDraft: false, baseRefName: 'main', headRefOid: head, commits: { nodes: [{ commit }] } };
}

function pageOf(nodes, next = false, totalCount = nodes.length) {
  return { defaultBranchRef: { name: 'main' },
    pullRequests: { nodes, totalCount, pageInfo: { hasNextPage: next, endCursor: 'cursor' } } };
}

await test('finds heads even without a PR event and keeps cancelled and skipped checks distinct', () => {
  const suite = (file, trigger, conclusion, id) => ({ status: 'COMPLETED', conclusion,
    workflowRun: { event: trigger, databaseId: id, workflow: { resourcePath: '/org/repo/actions/workflows/' + file } } });
  const missing = snapshot(1, base, [suite('ci.yml', 'push', 'SUCCESS', 10)]);
  const current = snapshot(2, event.head, [suite('ci.yml', 'pull_request', 'CANCELLED', 11),
    suite('e2e.yml', 'pull_request', 'SKIPPED', 12), suite('other.yml', 'pull_request', 'SUCCESS', 13)], true);
  const closed = { ...snapshot(3, event.checkout), state: 'MERGED', closedAt: '2026-09-23T08:00:00Z' };
  const older = { ...closed, number: 4, closedAt: '2026-09-23T07:59:59Z', updatedAt: '2026-09-23T07:59:59Z' };
  const result = survey('Org/Repo', new Date('2026-09-25T08:00:00Z'), (_, open, cursor) => open
    ? pageOf([cursor ? current : missing], !cursor, 2) : pageOf([closed, older], true, 999));
  assert.deepEqual(result.issues, []);
  assert.equal(result.pages, 3);
  assert.deepEqual(result.entries.map(r => r.pr), [1, 2, 3]);
  assert.equal(result.entries[0].checks.ci.signal, 'no-match');
  const { ci, e2e: clients, observer } = result.entries[1].checks;
  assert.equal(ci.runs[0].conclusion, 'CANCELLED');
  assert.equal(clients.runs[0].conclusion, 'SKIPPED');
  assert.equal(observer.signal, 'unknown');
  assert.match(overview(result), /#1、#3/);
});

await test('surfaces ambiguous heads, stale results, broken pagination and incomplete API access', () => {
  const prs = [snapshot(1, base), snapshot(2, base), { ...snapshot(3, event.checkout), headRefOid: event.head }];
  const result = survey('org/repo', new Date(), (_, open) => {
    if (!open) throw new Error('no access to closed PRs');
    return pageOf(prs, true);
  });
  assert.deepEqual(result.entries.map(r => r.reason), ['shared-head', 'shared-head', 'head-mismatch']);
  assert.ok(result.entries.every(r => r.checks.ci.signal === 'unknown'));
  assert.deepEqual(result.issues, ['invalid-or-repeated-pr', 'invalid-cursor', 'closed-query-failed']);
  assert.match(overview(result), /清单不完整/);
  const workflow = parse(readFileSync(new URL('../.github/workflows/test-receipts-finish.yml', import.meta.url), 'utf8'));
  const job = workflow.jobs.census;
  assert.equal(job['continue-on-error'], true);
  assert.match(job.if, /event == 'schedule'/);
  assert.ok(Object.values(job.permissions).every(v => v === 'read'));
  assert.equal(job.steps[0].with['persist-credentials'], false);
  assert.equal(job.steps[0].with.ref, undefined);
});

function queue(touched, deleted = [], added = [], links = new Map(), history) {
  const graph = { links, rules: [], scenarios: [] };
  return plan(event, index, { paths: [...touched, ...added], touched, deleted, added,
    freeze: [...touched, ...added], fingerprint: 'snapshot' }, graph, history);
}

await test('requires a matching parent and digest before accepting a manifest', () => {
  assert.throws(() => verify(index, event.head));
  assert.throws(() => verify({ ...index, units: [] }, base));
  assert.throws(() => verify({ ...index, e2e: [] }, base));
  assert.equal(queue([]).status, 'empty');
  assert.equal(queue(['docs/start.md']).status, 'documentation');
  assert.equal(queue(['unmapped.config']).status, 'full');
});

await test('a rename retains both projects and never trades the deleted file for its replacement', () => {
  const result = queue([file], [file], ['apps/kimi-code/test/tui/new.test.ts']);
  assert.deepEqual(result.units.map(r => r.project), projects);
  assert.deepEqual(modulePriorities(result.units), [[file, 0]]);
  assert.deepEqual(result.deleted, [file]);
  assert.ok(result.added[0].endsWith('new.test.ts'));
});

await test('keeps all old platforms on a pure deletion, and expands an unrecognized project change', () => {
  const oldPath = 'tests/e2e/' + target;
  const removed = queue([oldPath], [oldPath]);
  assert.equal(removed.expected.e2e, 3);
  assert.ok(removed.e2e.every(row => row.reason === 'changed-test'));
  const config = queue(['tests/e2e/playwright.config.ts']);
  assert.ok(config.e2e.every(row => row.tier === 2 && row.reason === 'infrastructure'));
  assert.ok(queue(['packages/unknown/src/service.ts']).e2e.every(row => row.reason === 'shared'));
});

await test('lifts old consumers of changed fixtures into the first group, including aliases and snapshots', () => {
  const stub = 'apps/kimi-code/test/tui/stubs.ts';
  const input = new Map([[stub.slice(0, -3), stub], ['apps/kimi-code/src/ui', 'apps/kimi-code/src/ui.ts']]);
  const direct = imports(file, "import { setup } from './stubs.js'; import '@/ui';", input);
  assert.deepEqual(direct.links, [stub, 'apps/kimi-code/src/ui.ts']);
  assert.ok(queue([stub], [], [], new Map([[file, direct]])).units.every(row => row.reason === 'fixture:' + stub));
  assert.ok(queue([file.replace('old', '__snapshots__/old') + '.snap']).units.every(row => row.reason.startsWith('fixture:')));
  const dynamic = imports(file, 'import(dynamicName)', input);
  assert.ok(queue(['apps/kimi-code/src/ui.ts'], [], [], new Map([[file, dynamic]])).units.every(row => row.reason === 'full-project'));
});

await test('walks old fixture consumers through barrel exports and cycles without dropping project fallback', () => {
  const dir = 'apps/kimi-code/test/tui/';
  const seed = dir + 'keys.ts';
  const texts = new Map([
    [file, "import './shared'"],
    [dir + 'shared/index.ts', "export * from '../setup'"],
    [dir + 'setup.ts', "import './shared'; import './keys.js'"],
    [seed, ''],
    ['packages/other/test/shared.test.ts', "import '../../../apps/kimi-code/test/tui/keys'"],
  ]);
  const fixtures = fixtureChains([seed], [...texts.keys()], path => texts.get(path));
  assert.deepEqual(fixtures.get(file), [file, dir + 'shared/index.ts', dir + 'setup.ts', seed]);
  assert.equal(fixtures.size, 4);
  const graph = { fixtures, links: new Map(), rules: [], scenarios: [] };
  const diff = { paths: [seed], touched: [seed], deleted: [], added: [], freeze: [seed], fingerprint: 'keys' };
  const planned = plan(event, index, diff, graph);
  assert.ok(planned.units.every(u => u.tier === 1 && u.reason === 'shared-fixture:' + seed));
  assert.deepEqual(planned.units.map(u => u.project), projects);
  assert.equal(planned.expected.e2e, 3);
});

await test('uses prior failures by project and test identity without marking other projects executed', () => {
  const history = { source: 11, units: [{ project: 'cli', file }], e2e: [{ project: 'web', file: target, id: 'old' }] };
  const result = queue(['apps/kimi-code/src/tui/start.ts'], [], [], new Map(), history);
  assert.equal(result.units[0].reason, 'history');
  assert.notEqual(result.units[1].reason, 'history');
  assert.equal(result.e2e.filter(r => r.reason === 'history').length, 3);
});

const moduleRow = (project, status, id = 'case') => ({ project, file, tests: [[id, status, 10, 0, 0]] });
function receipt(stage, runner, entries, platform = 'linux', attempt = 1) {
  const slot = { stage, runner, platform, source: 'suite', attempt, run: stage, commit: stage === 'A' ? base : event.checkout };
  return { slot, entries, issues: [] };
}
const normal = stage => [
  receipt(stage, 'vitest', projects.map(p => moduleRow(p, 'passed'))),
  ...e2e.map(t => receipt(stage, 'playwright', [{ ...t, status: 'passed' }], t.os)),
];
const all = () => ['A', 'B', 'C'].flatMap(normal);
const active = queue([file, 'tests/e2e/' + target]);

await test('shows where passing old tests broke, even after current tests or reruns pass', () => {
  const records = all();
  assert.doesNotMatch(summary(active, reconcile(index, active, records)), /C 同身份通过/);
  records[0].entries[1].tests[0][1] = 'failed';
  for (const row of records[4].entries) row.tests[0][1] = 'failed';
  records[5].entries[0].status = 'timedOut';
  records[6].entries[0].status = 'failed';
  records[10].entries = [];
  records.push(receipt('B', 'vitest', [moduleRow('cli', 'passed')], 'linux', 2));
  const later = queue(['packages/unrelated/src/new.ts']);
  const audit = reconcile(index, later, records);
  const text = summary(later, audit);
  assert.match(text, /共 3 组/);
  assert.ok(text.includes('`cli` `' + file + '` | 1 | 0 | 0 | 1 | 1 |'));
  assert.ok(text.includes('`linux` `playwright` `web` `' + target + '` | 0 | 0 | 1 | 0 | 0 |'));
  assert.ok(text.includes('`win32` `playwright` `web` `' + target + '` | 1 | 0 | 0 | 1 | 0 |'));
  const findings = Array.from({ length: 7 }, (_, n) => ({
    key: ['linux', 'node', 'scripts', 'file|\n`<b>' + n, 'x'], A: 'passed', B: 'blocked', C: 'passed',
  }));
  const bounded = summary(active, { ...audit, findings });
  assert.match(bounded, /共 7 组/);
  assert.doesNotMatch(bounded, /<b>|file\|/);
  assert.equal(bounded.split('| 0 | 1 | 0 | 0 | 0 |').length - 1, 5);
});

await test('shows process errors even when every reported case passed', () => {
  const records = all();
  assert.doesNotMatch(summary(active, reconcile(index, active, records)), /run-errors/);
  records[0].issues = ['run-errors'];
  const audit = reconcile(index, active, records);
  assert.equal(audit.status, 'review');
  assert.equal(audit.groups.vitest.retained, 2);
  assert.match(summary(active, audit), /运行器异常 1 份.*run-errors/);
});

await test('records why a check cannot start and never trusts a stacked PR as its own policy', t => {
  if (process.platform === 'win32' || spawnSync('jq', ['--version']).status !== 0) return t.skip('The workflow uses Bash and jq on Linux');
  const workflow = parse(readFileSync(new URL('../.github/workflows/test-receipts.yml', import.meta.url), 'utf8'));
  const { steps } = workflow.jobs.observe;
  const directory = mkdtempSync(join(tmpdir(), 'receipt-decision-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const pr = { state: 'open', head: { sha: event.head }, base: { ref: 'main', sha: base }, merge_commit_sha: event.checkout };
  const output = join(directory, 'outputs');
  const env = {
    PATH: process.env.PATH, GITHUB_REPOSITORY: 'example/repo', GITHUB_SHA: event.checkout, GITHUB_EVENT_NAME: 'pull_request',
    HEAD_SHA: event.head, EVENT_BASE: base, NUMBER: '1', DEFAULT_BRANCH: 'main', GITHUB_OUTPUT: output, COMPLETE: '', PARENT_RUN: '',
    GITHUB_STEP_SUMMARY: join(directory, 'summary'), GITHUB_ENV: join(directory, 'env'),
  };
  function run(script, variables) {
    const result = spawnSync('bash', ['-c', 'gh() { echo "$PR"; }\n' + script], {
      cwd: directory, env: { ...env, ...variables }, encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
  }
  function bind(info, vars) {
    writeFileSync(output, '');
    run(steps.find(s => s.id === 'bind').run, { PR: JSON.stringify(info), ...vars });
    return Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').map(line => line.split('=')));
  }
  assert.equal(bind(pr).policy, base);
  const stacked = bind({ ...pr, base: { ...pr.base, ref: 'feature' } });
  assert.equal(stacked.reason, 'non-default-base');
  assert.equal(stacked.policy, undefined);
  assert.equal(bind(pr, { HEAD_SHA: base }).reason, 'closed-or-superseded');
  assert.equal(bind(pr, { GITHUB_SHA: event.head }).reason, 'changed-merge');
  assert.equal(bind(pr, { NUMBER: 'wrong' }).reason, 'unresolved-pr');
  const busy = { ...pr, workflow_runs: [{ id: 4, path: '.github/workflows/ci.yml', status: 'in_progress' }] };
  assert.equal(bind(busy, { COMPLETE: 'true' }).reason, 'waiting-for-checks');
  assert.equal(bind(busy, { GITHUB_EVENT_NAME: 'workflow_run', PARENT_RUN: '4' }).policy, base);
  run(steps.find(s => s.env?.REASON).run, { REASON: stacked.reason, CURRENT_MERGE: stacked.merge, EVENT_HEAD: event.head });
  const decision = JSON.parse(readFileSync(join(directory, 'account/decision.json')));
  assert.deepEqual([decision.currentMerge, decision.eventHead, decision.reason], [event.checkout, event.head, 'non-default-base']);
});

await test('emits bare scope names for job conditions, JSON matrices, and notices a planned replay with no allocated worker', () => {
  assert.equal(workflowValue('priority'), 'priority');
  assert.equal(workflowValue('complete'), 'complete');
  assert.equal(workflowValue(true), 'true');
  assert.equal(workflowValue([]), '[]');
  assert.equal(workflowValue([{ stage: 'B' }]), '[{"stage":"B"}]');
  assert.throws(() => workflowValue('other\nscope=complete'));
  const first = [{ stage: 'A' }, { stage: 'B' }];
  const w = { kind: 'Test receipts', event: 'pull_request', jobs: [
    { name: 'Account for old tests (optional)', assigned: true }, { name: 'complete', assigned: false },
  ] };
  assert.deepEqual(missingStarts([w], []), []);
  assert.deepEqual(missingStarts([w], first), ['priority-A:not-started', 'priority-B:not-started']);
  w.jobs.push({ name: 'complete / B units-1 (optional)', assigned: true });
  assert.deepEqual(missingStarts([w], first), ['priority-A:not-started']);
});

await test('builds the CLI on the first unit worker only when reconnect has no reusable build or E2E workers', () => {
  const reconnect = { ...units[0], file: 'packages/app-core/test/reconnect/server-restart.test.ts' };
  const item = { stage: 'B', units: [...Array(320).fill(units[0]), reconnect], reports: [] };
  const cold = workers([item], event);
  assert.deepEqual(cold.compile, []);
  assert.deepEqual(cold.tests.map(t => [t.cli, t.buildCli]), [[true, true], [false, false]]);
  const cached = workers([item], event, { B: 123 });
  assert.equal(cached.tests[0].build, 123);
  assert.ok(cached.tests.every(t => !t.buildCli));
  const report = { platform: 'linux', projects: ['web'], source: 'e2e-results-web-1' };
  const full = workers([{ ...item, reports: [report] }], event);
  assert.deepEqual(full.compile, [{ stage: 'B', ref: event.checkout }]);
  assert.ok(full.tests.every(t => !t.buildCli));
  assert.deepEqual(full.tests.filter(t => t.cli).map(t => t.source), ['units-1', report.source]);
});

await test('automatically recovers only priority units and keeps all pending native shards available on request', () => {
  const reports = e2e.map(r => ({ platform: r.os, projects: [r.project], source: 'e2e-results-' + r.os }));
  const docs = [...normal('A'), ...normal('C')];
  const pending = outstanding({ ...index, reports }, active, reconcile(index, active, docs), docs);
  const first = firstUnits(pending, docs);
  assert.equal(first.length, 1);
  assert.equal(first[0].stage, 'B');
  assert.deepEqual(first[0].units.map(u => u.project), projects);
  assert.deepEqual(workers(first, event).tests.map(t => t.source), ['units-1']);
  assert.equal(workers(pending, event).tests.length, 4);
  const later = [{ stage: 'A', units: [{ ...units[0], tier: 2 }], reports }];
  assert.deepEqual(firstUnits(later, []), []);
  const deleted = queue([file], [file]);
  const cold = outstanding({ ...index, reports }, deleted, reconcile(index, deleted, []), []);
  assert.deepEqual(firstUnits(cold, []).map(d => [d.stage, d.units.length]), [['A', 2], ['B', 2]]);
  const skip = receipt('A', 'vitest', projects.map(p => moduleRow(p, 'skipped')));
  assert.deepEqual(firstUnits(cold, [skip]).map(d => d.stage), ['B']);
  const blocked = receipt('A', 'vitest', [{ ...units[0], tests: [], loadErrors: 1 }]);
  assert.deepEqual(firstUnits(cold, [skip, blocked])[0].units.map(u => u.project), ['cli']);
});

await test('rechecks PR preview artifacts against the event, assigned job, frozen tree and trusted priority list', () => {
  const raw = { id: 47, name: 'Test receipts', path: '.github/workflows/test-receipts.yml', head_sha: event.head,
    created_at: '2026-01-02T00:00:00Z', run_attempt: 1, event: 'pull_request' };
  const [w] = census([raw, { ...raw, path: '.github/workflows/other.yml' }], 'pull_request', event.head);
  assert.equal(w.id, 47);
  w.artifacts = [{ name: 'frozen-1-B-units-1', id: 18 }];
  w.jobs = [{ id: 44, attempt: 1, name: 'complete / B units-1 (optional)', assigned: true, status: 'success' }];
  const stamp = { stage: 'B', commit: event.checkout, tree: 'frozen', plan: active.digest, inventory: active.inventory };
  const command = { source: 'B-first-vitest-1', started: 101, ended: 200, code: 1, timedOut: false };
  const header = { schema: 1, commit: event.checkout, stage: 'B', tree: 'frozen', platform: 'linux',
    runner: 'vitest', run: '47', attempt: 1, source: command.source };
  const files = {
    'stamp.json': JSON.stringify(stamp),
    'commands.jsonl': JSON.stringify(command),
    'B-first-vitest-1.jsonl': [header, { expected: projects.map(p => [p, file]) }, moduleRow('cli', 'failed'),
      moduleRow('cli-tui-dom', 'passed'), { ended: 199, modules: 2 }].map(r => JSON.stringify(r)).join('\n'),
  };
  const lookup = (run, data, faults = []) => readPriorityRun(run, active, faults, (_, use) => use(f => data[f]), () => 'frozen');
  const faults = [];
  const found = lookup(w, files, faults);
  assert.deepEqual(faults, ['B-first-vitest-1:exit']);
  assert.equal(found[0].slot.job, 44);
  assert.equal(found[0].slot.artifact, 18);
  assert.equal(reconcile(index, active, [...normal('A'), ...normal('C'), ...found]).groups.vitest.broken, 1);
  assert.deepEqual(lookup({ ...w, event: 'workflow_run' }, files), []);
  assert.deepEqual(lookup({ ...w, sha: base }, files), []);
  assert.deepEqual(lookup({ ...w, jobs: [] }, files), []);
  assert.deepEqual(lookup({ ...w, artifacts: [{ name: 'frozen-2-B-units-1', id: 19 }] }, files), []);
  assert.deepEqual(lookup(w, { ...files, 'stamp.json': JSON.stringify({ ...stamp, tree: 'other' }) }), []);
  assert.deepEqual(lookup(w, { ...files, 'B-first-vitest-1.jsonl': files['B-first-vitest-1.jsonl'].replaceAll(file, 'wrong.ts') }), []);
  const lost = [];
  assert.deepEqual(lookup({ ...w, artifacts: [] }, files, lost), []);
  assert.deepEqual(lost, ['47/44:missing-priority']);
});

await test('keeps a missing first unit report open even when a later shard reports success', () => {
  const header = { schema: 1, platform: 'linux', stage: 'C', tree: 'unit-tree', commit: event.checkout,
    runner: 'vitest', run: '341', source: 'receipts-vitest-1' };
  const input = { stage: 'C', index, commit: event.checkout, tree: header.tree };
  const jobs = [1, 2].map(attempt => ({ name: 'test (1)', attempt, assigned: true, id: 70 + attempt,
    status: attempt === 1 ? 'failure' : 'success' }));
  function readAttempts(attempts) {
    const artifacts = attempts.map(n => ({ id: n, name: 'receipts-' + n + '-vitest-1' }));
    const run = { id: 341, kind: 'CI', sha: event.head, created: '2026-02-01T00:00:00Z', jobs, artifacts };
    const rows = collect(run, input, [], a => [{ ...header, attempt: a.id }, { expected: projects.map(p => [p, file]) },
      ...projects.map(p => moduleRow(p, a.id === 1 ? 'failed' : 'passed')), { ended: 2, modules: 2 }]
      .map(v => JSON.stringify(v)).join('\n'));
    return reconcile(index, active, [...normal('A'), ...normal('B'), ...rows]);
  }
  const missing = readAttempts([2]);
  assert.ok(missing.faults.includes('receipts-vitest-1:missing-first-attempt'));
  assert.equal(missing.groups.vitest.C.missing, 2);
  assert.equal(missing.executedFiles.C, 0);
  assert.equal(missing.findings.filter(f => f.CLast === 'passed').length, 2);
  const both = readAttempts([2, 1]);
  assert.equal(both.groups.vitest.C.failed, 2);
  assert.equal(both.executedFiles.C, 2);
  assert.ok(!both.faults.some(f => f.endsWith('missing-first-attempt')));
});

await test('reports early failures from optional workers without publishing test details', () => {
  const source = 'B-first-vitest-2';
  assert.equal(failureNotice(moduleRow('cli', 'passed'), source), undefined);
  assert.equal(failureNotice(moduleRow('cli', 'failed')), undefined);
  const failed = failureNotice(moduleRow('cli', 'failed'), source);
  assert.equal(failed.failed, 1);
  assert.deepEqual(failed.ids, ['case']);
  const timedOut = failureNotice({ ...e2e[0], status: 'timedOut', title: 'private', error: 'details' }, 'B-web-first');
  assert.equal(timedOut.failed, 1);
  assert.doesNotMatch(JSON.stringify(timedOut), /private|details/);
});

await test('does not infer a run from a decision, even when all current tests pass', () => {
  assert.equal(reconcile(index, active, all()).status, 'passed');
  const audit = reconcile(index, active, normal('C'));
  assert.equal(audit.status, 'review');
  assert.equal(audit.groups.scenario.A.missing, 3);
  assert.equal(audit.groups['vitest-modules'].B.missing, 2);
  assert.equal(audit.reused, 0);
  assert.equal(audit.unpaired, 2);
  assert.equal(audit.extra, 0);
  assert.deepEqual(audit.unitFiles, { A: 0, B: 0, C: 2 });
  const identical = queue([], [], ['apps/kimi-code/src/tui/work.ts']);
  const noChanges = { ...identical, freeze: [] };
  const { digest: _, ...unsigned } = noChanges;
  const result = reconcile(index, { ...unsigned, digest: digest(unsigned) }, [...normal('A'), ...normal('C')]);
  assert.equal(result.reused, 5);
  assert.equal(result.status, 'passed');
});

await test('keeps cross-project skips separate, including a test file in two Vitest projects', () => {
  const records = all();
  records[4].entries[1].tests[0][1] = 'skipped';
  records[6].entries[0].status = 'skipped';
  const audit = reconcile(index, active, records);
  assert.equal(audit.status, 'review');
  assert.deepEqual(audit.findings.map(x => x.key[0]), ['win32', 'linux']);
  assert.equal(audit.groups.vitest.retained, 1);
  assert.equal(audit.groups.vitest.inconclusive, 1);
  assert.equal(audit.groups.scenario.B.executed, 2);
  const extra = receipt('B', 'playwright', [{ ...e2e[0], id: 'different surface', status: 'skipped' }]);
  const withSkip = reconcile(index, active, [...all(), extra]);
  assert.equal(withSkip.outside.B, 1);
  assert.equal(withSkip.groups.scenario.B.executed, 3);
  assert.equal(withSkip.status, 'passed');
});

await test('deletion, timeout and blocked imports cannot be replaced by green C or a rerun', () => {
  const records = all();
  records[4].entries[0].tests[0][1] = 'timedOut';
  records[4].entries[1].tests = [];
  records[5].entries = [];
  records.push(receipt('B', 'vitest', [moduleRow('cli', 'passed')], 'linux', 2));
  const audit = reconcile(index, active, records);
  assert.equal(audit.status, 'review');
  assert.equal(audit.groups.scenario.B.missing, 1);
  assert.equal(audit.groups.vitest.B.timedOut, 1);
  assert.equal(audit.groups.vitest.B.blocked, 1);
  assert.equal(audit.findings.find(f => f.B === 'timedOut').BLast, 'passed');
});

await test('keeps a red parent out of the protection denominator and counts repeated titles', () => {
  const records = all();
  records[0].entries[0].tests[0][1] = 'failed';
  records[0].entries[1].tests.push(['case', 'passed', 10, 0, 0]);
  const audit = reconcile(index, active, records);
  assert.equal(audit.status, 'review');
  assert.equal(audit.groups.vitest.A.ambiguous, 2);
  assert.equal(audit.groups.vitest.A.failed, 1);
  assert.equal(audit.groups.vitest.oldPassed, 0);
  assert.equal(audit.groups.vitest.A.expected, 3);
});

await test('a stale checkout, a wrong attempt, a corrupt artifact and a cancelled job are not successes', () => {
  const slot = { ...normal('C')[0].slot, source: 'receipts-vitest-1', tree: 'tree' };
  const lines = [{ ...slot, schema: 1 }, { expected: [['cli', file]] }, moduleRow('cli', 'passed')].map(row => JSON.stringify(row));
  const damaged = lines.join('\n') + '\n{';
  assert.throws(() => readLog(damaged, { ...slot, attempt: 2 }));
  assert.throws(() => readLog(damaged, { ...slot, commit: base }));
  assert.throws(() => unitLogs(damaged, 'vitest-3', slot));
  assert.throws(() => unitLogs('bad', 'vitest-1', slot));
  const record = readLog(damaged, slot);
  assert.equal(record.entries.length, 1);
  assert.deepEqual(record.issues, ['corrupt','interrupted','incomplete-modules']);
  assert.equal(reconcile(index, active, all(), ['cancelled']).status, 'review');
  assert.deepEqual(workflowGaps([]), ['CI:not-triggered', 'E2E:not-triggered']);
  assert.deepEqual(workflowGaps([{ event: 'pull_request', kind: 'CI', jobs: [] }]), ['CI:not-started','E2E:not-triggered']);
});

function retryPlan(rebuilt = false) {
  const report = { platform: 'win32', source: 'e2e-results-windows-web-1', projects: ['web'], shard: { current: 1, total: 2 } };
  const { platform, source, shard } = report;
  const job = (name, id, run_attempt, start, conclusion) => ({
    name, id, run_attempt, runner_id: 91, started_at: String(start), completed_at: String(start + 1), conclusion,
  });
  const jobs = executionJobs([1, 2].map(n => [
    job('Build (optional)', n * 10, n, rebuilt ? 2 * n : 1, 'success'),
    job(jobName(null, report), n * 10 + 1, n, n * 10, n === 1 ? 'failure' : 'success'),
  ]));
  const meta = { runId: '500', commit: event.head };
  const catalog = { ...meta, checkout: event.checkout, attempt: 1, reports: [report] };
  const artifacts = [{ name: 'e2e-catalog', id: 901, body: catalog }, ...[2, 1].map(attempt => {
    const status = attempt === 2 ? 'passed' : 'failed';
    const cases = [{ projectName: 'web', file: target, title: 'scene', repeat: 0, status }];
    return { name: source, id: attempt, body: { ...meta, schema: 2, shardSource: source, platform, shard, repeatEach: 1, cases, attempt, status } };
  })];
  const run = { kind: 'E2E', id: 500, sha: event.head, created: '2026-09-25T08:00:00Z', jobs, artifacts };
  const faults = [];
  const read = () => collect(run, { stage: 'C', commit: event.checkout, index: catalog }, faults, a => JSON.stringify(a.body));
  const observed = () => {
    const body = { ...old, e2e: [{ ...e2e[1], id: titleId('scene') }] };
    const parent = { ...body, digest: digest(body) };
    const choice = plan(event, parent, { paths: [file], touched: [file], added: [], deleted: [], freeze: [file], fingerprint: 'v' },
      { links: new Map(), rules: [], scenarios: [] });
    return reconcile(parent, choice, read(), faults).findings.find(f => f.key[1] === 'playwright');
  };
  return { read, observed, jobs, artifacts, faults, run };
}

await test('a partial E2E retry inherits only the catalog of the same build and retains the red first attempt', () => {
  const { read, observed, jobs, faults } = retryPlan();
  assert.equal(jobs[2].carriedFrom, 1);
  assert.equal(jobs[2].assigned, false);
  assert.equal(jobs.filter(j => j.assigned).length, 3);
  assert.deepEqual(read().map(r => [r.slot.job, r.slot.attempt, r.slot.catalogAttempt]), [[21, 2, 1], [11, 1, 1]]);
  const item = observed();
  assert.equal(item.C, 'failed');
  assert.equal(item.CLast, 'passed');
  assert.deepEqual(faults, []);
});

await test('a fresh build needs its own catalog and a copied job cannot supply a new attempt', () => {
  const rebuilt = retryPlan(true);
  assert.deepEqual(rebuilt.read().map(r => r.slot.attempt), [1]);
  assert.ok(rebuilt.faults.includes('500/21:missing-e2e-receipt'));
  const { artifacts, jobs, read, faults } = retryPlan();
  jobs[3].assigned = false;
  jobs[3].carriedFrom = 1;
  assert.deepEqual(read().map(r => r.slot.attempt), [1]);
  assert.ok(faults.includes('500:unreadable-2'));
  artifacts[0].body.checkout = base;
  assert.equal(read().length, 0);
});

await test('a green rerun leaves a missing first report unresolved', () => {
  const { artifacts, observed, faults } = retryPlan();
  artifacts.pop();
  const result = observed();
  assert.equal(result.C, 'missing');
  assert.equal(result.CLast, 'passed');
  assert.ok(faults.includes('500/11:missing-e2e-receipt'));
});

function interrupted() {
  const { run, jobs, artifacts } = retryPlan();
  const catalog = artifacts[0].body;
  const [report] = catalog.reports;
  const names = ['private scene', 'other failure', 'timeout', 'running', 'not yet started'];
  catalog.cases = names.map(title => ({ title, file: target, projects: [{ project: 'web', runs: true }], platforms: {} }));
  const tests = names.map(title => ({ title, repeatEachIndex: 0, titlePath: () => ['', 'web', target, title] }));
  const lines = [];
  const recorder = new ShardProgress({ env: { GITHUB_RUN_ID: '500', GITHUB_RUN_ATTEMPT: '1',
    E2E_COMMIT: run.sha, E2E_PROGRESS_SOURCE: report.source }, write: line => lines.push(line) });
  recorder.onBegin({ shard: report.shard }, { allTests: () => tests });
  for (const [n, status] of ['failed', 'failed', 'timedOut'].entries()) recorder.onTestEnd(tests[n], { status });
  recorder.onTestBegin(tests[3]);
  const prefix = 'git log -1 --format=%H\n2026-12-17T04:11:34Z ' + event.checkout + '\n';
  const log = lines.join('').replace('"' + process.platform + '"', '"win32"');
  const reads = [];
  const inspect = (text = prefix + log) => {
    const faults = [];
    const progress = [];
    const context = { stage: 'C', commit: event.checkout, index: { reports: [report] }, progress,
      readProgressLog: id => { reads.push(id); return text; } };
    const docs = collect(run, context, faults, a => JSON.stringify(a.body));
    return { docs, progress, faults };
  };
  return { run, jobs, log, prefix, catalog, reads, inspect };
}

await test('E2E progress preserves a red first signal without filling a missing receipt on a green rerun', () => {
  const { run, jobs, reads, inspect } = interrupted();
  assert.equal(inspect().docs.length, 2);
  assert.deepEqual(reads, []);
  run.artifacts.pop();
  jobs[1].status = 'cancelled';
  const { docs, progress, faults } = inspect();
  assert.deepEqual(reads, [11]);
  assert.deepEqual(docs.map(r => [r.slot.attempt, r.slot.missingFirst]), [[2, 1]]);
  assert.ok(faults.includes('500/11:missing-e2e-receipt'));
  assert.equal(progress[0].complete, false);
  assert.deepEqual(progress[0].entries.map(t => t.status), ['failed', 'failed', 'timedOut', 'unfinished', 'unconfirmed']);
  assert.doesNotMatch(JSON.stringify(progress), /private scene/);
  const parent = { e2e: [{ ...e2e[1], id: titleId('private scene') }] };
  const tagged = labelProgress(parent, active, progress);
  assert.equal(tagged[0].entries[0].band, 'first');
  assert.equal(tagged[0].entries[1].band, 'outside');
  assert.equal(labelProgress(parent, { e2e: [] }, progress)[0].entries[0].band, 'rest');
  const audit = reconcile(index, active, [], faults);
  const pending = () => outstanding({ ...index, reports: run.artifacts[0].body.reports }, active, audit, []);
  const before = pending();
  audit.progress = tagged;
  assert.match(summary(active, audit), /\| C \| 1 \| 0 \| 1 \| 0 \| 1 \| 3 \|/);
  assert.deepEqual(pending(), before);
  assert.ok(before.find(r => r.stage === 'B').reports.length);
});

await test('a legacy E2E catalog needs the matching checkout, one build and verifiable single-attempt log evidence', () => {
  const { run, jobs, log, prefix, catalog, inspect } = interrupted();
  run.attempt = 1;
  jobs.splice(2);
  run.artifacts.splice(1);
  delete catalog.checkout;
  delete catalog.attempt;
  assert.equal(inspect().progress[0].legacy, true);
  const windows = prefix.replace('git log', '"C:\\Program Files\\Git\\bin\\git.exe" log').replaceAll('\n', '\r\n');
  assert.equal(inspect(windows + log).progress[0].legacy, true);
  for (const text of [log, prefix.replace(event.checkout, base) + log, prefix + log + log, prefix + log.replace('"attempt":1', '"attempt":2')]) {
    const { progress, faults } = inspect(text);
    assert.deepEqual(progress, []);
    assert.ok(faults.includes('500/11:progress-unavailable'));
  }
  run.attempt = 2;
  assert.deepEqual(inspect().progress, []);
  run.attempt = 1;
  jobs[0].status = 'failure';
  assert.deepEqual(inspect().progress, []);
});

await test('late cancellations are scoped to real main workers and cannot become PR evidence', () => {
  const { run, jobs, log, catalog } = interrupted();
  const at = new Date('2026-09-26T00:00:00Z');
  const raw = { id: run.id, name: 'E2E', head_sha: run.sha, run_attempt: 1, head_branch: 'main', event: 'push',
    path: '.github/workflows/e2e.yml', created_at: run.created, conclusion: 'failure' };
  jobs[1].status = 'cancelled';
  catalog.checkout = run.sha;
  const list = () => [raw, { ...raw, id: 700, event: 'pull_request' }, { ...raw, id: 800, head_branch: 'other' },
    { ...raw, id: 900, conclusion: 'success' }, { ...raw, id: 901, created_at: '2026-09-23T00:00:00Z' }, raw];
  const inspect = w => ({ ...w, jobs: [...jobs.slice(0, 2), { ...jobs[1], id: 32, assigned: false }],
    artifacts: run.artifacts });
  const load = a => JSON.stringify(a.body);
  const report = interruptions(at, list, inspect, load, () => log);
  assert.deepEqual(report.runs.map(r => [r.run, r.inspected]), [[500, true], [900, false]]);
  assert.deepEqual(report.issues, ['500:duplicate-run']);
  assert.deepEqual(report.shards.map(s => [s.job, s.stage, s.complete]), [[11, 'push', false]]);
  assert.match(mainSummary(report), /失败 2 条，另有 3 条未确认/);
  run.artifacts.push({ name: 'e2e-records-windows-web-1', id: 991, expired: false });
  const existing = interruptions(at, () => [raw], inspect, load, () => log);
  assert.equal(existing.shards[0].related[0].id, 991);
  assert.match(mainSummary(existing), /1 个有同名记录工件.*失败 0 条/);
  const bad = () => { throw new Error('private detail'); };
  const partial = interruptions(at, () => [raw], inspect, load, bad);
  assert.deepEqual(partial.issues, ['500/11:progress-unavailable']);
  assert.equal(partial.shards[0].entries, undefined);
  assert.doesNotMatch(JSON.stringify(partial), /private detail/);
  assert.deepEqual(interruptions(at, () => [raw], bad).issues, ['500:jobs-unavailable']);
  assert.deepEqual(interruptions(at, bad).issues, ['list-unavailable']);
});

await test('an explicit B load error cannot borrow a C file count even with identical test inputs', () => {
  const rows = all();
  rows[4].entries[0] = { project: 'cli', file, tests: [], loadErrors: 1 };
  const { digest: _, ...input } = queue(['packages/example/src/a.ts']);
  const policy = { ...input, freeze: [] };
  const result = reconcile(index, { ...policy, digest: digest(policy) }, rows);
  assert.equal(result.canReuse, true);
  assert.deepEqual(result.unitFiles, { A: 2, B: 1, C: 2 });
  assert.equal(result.groups.vitest.B.blocked, 1);
  const missing = reconcile(index, { ...policy, digest: digest(policy) }, rows.slice(4));
  const work = outstanding({ ...index, reports: [] }, policy, missing, rows.slice(4));
  assert.deepEqual(work.find(w => w.stage === 'B').units.map(u => u.project), ['cli']);
});

await test('requires both the PR head and the checkout behind native Playwright evidence', () => {
  const slot = { ...normal('C')[1].slot, head: event.head, run: '123', source: 'e2e-results-web-1' };
  const catalog = { runId: '123', attempt: 1, commit: event.head, checkout: event.checkout,
    reports: [{ platform: 'linux', source: slot.source, projects: ['web'], shard: { current: 1, total: 2 } }] };
  const result = { schema: 2, runId: '123', attempt: 1, commit: event.head, platform: 'linux', shardSource: slot.source, status: 'passed',
    repeatEach: 1, shard: { current: 1, total: 2 }, cases: [{ projectName: 'web', repeat: 0, title: 't', file: target, status: 'passed' }] };
  assert.equal(readE2E(result, catalog, slot, catalog.reports[0]).entries.length, 1);
  assert.throws(() => readE2E(result, catalog, slot, { ...catalog.reports[0], projects: ['desktop'] }));
  assert.throws(() => readE2E(result, { ...catalog, checkout: base }, slot));
  assert.throws(() => readE2E({ ...result, shard: { current: 2, total: 2 } }, catalog, slot));
  assert.throws(() => readE2E({ ...result, attempt: 2 }, catalog, slot));
});

await test('deduplicates file filters without suppressing either project and retains the remainder', () => {
  const files = [...active.units, { ...active.units[0], tier: 2, file: 'scripts/slow.test.mjs', runner: 'node', project: 'scripts' }];
  assert.deepEqual(batches(files, 'complete').map(b => b.files), [[file], ['scripts/slow.test.mjs']]);
  assert.deepEqual(batches(files, 'first').map(b => b.files), [[file]]);
});

await test('native sharding partitions must round-trip through test-list with no missing or repeated case', () => {
  const tests = [target, 'self-test/list.spec.ts'].map(path => ({
    project: 'web', file: path, location: 'support/scenario.ts', id: path, names: ['title'],
  }));
  const picked = queue(['tests/e2e/' + target]);
  const { first, rest } = partition(tests, picked, 'linux');
  assert.deepEqual(first, [tests[0]]);
  assert.deepEqual(rest, [tests[1]]);
  assert.match(testList(first), /support\/scenario.ts/);
  const temp = mkdtempSync(join(tmpdir(), 'receipt-test-'));
  try {
    const args = ['--project=web','--shard=2/4'];
    const list = flags => flags === args ? tests : flags[1].endsWith('first.txt') ? first : rest;
    const runs = orderedRuns(picked, 'linux', args, list, temp);
    assert.deepEqual(runs.map(r => r.count), [1,1]);
    assert.ok(runs.every(r => r.args.length === 2 && !r.args.includes('--shard=2/4')));
    assert.throws(() => orderedRuns(picked, 'linux', args, () => tests, temp));
    assert.throws(() => testList([{ ...tests[0], names: ['bad\nname'] }]));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

await test('prioritizes only completed earlier history and schedules native gaps independently of CI labels', () => {
  const now = { name: 'E2E', id: 12, event: 'push', head_sha: base, head_branch: 'main', path: '.github/workflows/e2e.yml',
    conclusion: 'failure', created_at: '10', updated_at: '20' };
  const earlier = { ...now, id: 11, updated_at: '19' };
  const runs = census([now, earlier, { ...now, head_branch: 'other' }], 'push', base);
  assert.equal(prior(runs, '20').id, 11);
  const reports = e2e.map(r => ({ platform: r.os, projects: [r.project], source: 'e2e-results-' + r.os }));
  const docs = all();
  docs.splice(6, 1);
  const todo = outstanding({ ...index, reports }, active, reconcile(index, active, docs), docs);
  const work = workers(todo, event, { B: 8 });
  assert.equal(work.tests.length, 1);
  assert.equal(work.tests[0].runner, 'windows-latest');
  assert.equal(work.tests[0].stage, 'B');
  assert.equal(work.compile.length, 0);
});

await test('validates the whole discovered Vitest selection once per partition and attempt', () => {
  function shard(n, which, attempt = 1, expected = projects) {
    const slot = { ...normal('C')[0].slot, source: 'receipts-vitest-' + n, tree: 'tree', attempt };
    const lines = [{ ...slot, schema: 1 }, { expected: expected.map(p => [p, file]) },
      moduleRow(projects[which], 'passed'), { ended: 1, modules: 1 }];
    return readLog(lines.map(row => JSON.stringify(row)).join('\n'), slot);
  }
  const a = shard(1, 0);
  const b = shard(2, 1);
  assert.deepEqual(a.issues, []);
  assert.deepEqual(shardIssues([a, b]), []);
  assert.equal(shardIssues([a]).length, 1);
  assert.equal(shardIssues([a, shard(2, 0)]).length, 1);
  assert.equal(shardIssues([a, shard(2, 1, 2)]).length, 2);
  assert.equal(shardIssues([a, shard(2, 1, 1, projects.slice(1))]).length, 1);
});

await test('a Node file that cannot load still reports its module and no executed cases', t => {
  const dir = mkdtempSync(join(tmpdir(), 'module-error-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const output = join(dir, 'record.jsonl');
  const script = join(dir, 'failed.test.mjs');
  const reporter = join(import.meta.dirname, 'test-infra', 'receipts', 'node.mjs');
  writeFileSync(script, "import './missing-dependency.mjs';");
  const env = { ...process.env, TEST_RECEIPT: output, RECEIPT_ROOT: dir, RECEIPT_PROJECT: 'scripts' };
  delete env.NODE_OPTIONS;
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ['--test', '--test-reporter=' + reporter, script], { env });
  assert.equal(result.status, 1);
  const [, row, end] = readFileSync(output, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(row.file, 'failed.test.mjs');
  assert.deepEqual(row.tests, []);
  assert.equal(row.loadErrors, 1);
  assert.equal(end.errors, 1);
});

await test('correlates a receipt with the actual allocated job and attempt', () => {
  const log = receipt('C', 'vitest', [moduleRow('cli', 'passed')]);
  const job = { id: 32, name: 'test (2)', assigned: true, attempt: 1, status: 'success' };
  const run = { jobs: [job, { ...job, attempt: 2, name: 'test (1)' }] };
  const artifact = { id: 102 };
  assert.throws(() => accept(run, log, jobName('vitest-1'), artifact));
  assert.throws(() => accept({ jobs: [{ ...job, assigned: false }] }, log, job.name, artifact));
  const { slot } = accept(run, log, jobName('vitest-2'), artifact);
  assert.equal(slot.artifact, 102);
  assert.equal(slot.job, job.id);
  const win = { platform: 'win32', projects: ['web', 'web-insecure'], shard: { current: 2, total: 4 } };
  assert.equal(jobName(null, win), 'Windows web (optional, 2/4)');
});

await test('reports files with an actual first execution separately from loaded modules and whole-suite skips', () => {
  const docs = all();
  docs[0].entries[0] = moduleRow(projects[0], 'skipped');
  docs[0].entries.push(moduleRow(projects[1], 'skipped', 'partial'));
  docs[4].entries[0] = moduleRow(projects[0], 'failed');
  docs[4].entries[1] = { project: projects[1], file, tests: [], suiteSkipped: true };
  docs[8].entries[1].tests[0][4] = 1;
  docs.push(receipt('A', 'vitest', [moduleRow(projects[0], 'passed')], 'linux', 2));
  const audit = reconcile(index, active, docs);
  assert.deepEqual(audit.unitFiles, { A: 2, B: 1, C: 2 });
  assert.deepEqual(audit.executedFiles, { A: 1, B: 1, C: 1 });
  assert.deepEqual(audit.loadedWithoutExecution, [
    { stage: 'A', key: ['linux', 'vitest', projects[0], file] },
    { stage: 'C', key: ['linux', 'vitest', projects[1], file] },
  ]);
  assert.match(summary(active, audit), /2 \/ 1 \/ 2.*首轮至少一条通过或失败的文件为 1 \/ 1 \/ 1/);
});

await test('counts a reused unit file only when its current suite ran a case on the first attempt', () => {
  const docs = normal('C');
  docs[0].entries[0] = moduleRow(projects[0], 'skipped');
  const { digest: _, ...body } = { ...active, freeze: [] };
  const audit = reconcile(index, { ...body, digest: digest(body) }, docs);
  assert.deepEqual(audit.unitFiles, { A: 0, B: 2, C: 2 });
  assert.deepEqual(audit.executedFiles, { A: 0, B: 1, C: 1 });
});

await test('an entirely skipped suite remains distinct from a missing or blocked file', () => {
  const docs = all();
  docs[4].entries[0] = { project: projects[0], file, tests: [], suiteSkipped: true };
  const audit = reconcile(index, active, docs);
  assert.equal(audit.groups.vitest.B.skipped, 1);
  assert.equal(audit.groups.vitest.inconclusive, 1);
  assert.equal(audit.status, 'review');
});

await test('an earlier load failure remains visible when a later attempt runs the cases', () => {
  const records = all();
  const blocked = { project: projects[0], file, tests: [], loadErrors: 1 };
  records[4].entries[0] = blocked;
  records.push(receipt('B', 'vitest', [moduleRow(projects[0], 'passed')], 'linux', 2));
  const report = reconcile(index, active, records);
  assert.equal(report.groups.vitest.B.blocked, 1);
  assert.equal(report.findings[0].BLast, 'passed');
  assert.equal(report.unitFiles.B, 1);
  assert.equal(report.priority.vitest.first.executed, 1);
  assert.equal(report.groups.vitest.retained, 1);
});

await test('one malformed entry does not erase its peers or turn an interrupted first attempt green', () => {
  const slot = { ...normal('B')[0].slot, tree: 'digest' };
  const lines = [{ ...slot, schema: 1 }, { expected: [null] }, moduleRow('cli', 'passed'),
    { project: 'cli', file, tests: [null] }, { project: 'cli', file, tests: [['case', 'passed']] }, { ended: 5, modules: 2 }];
  const result = readLog(lines.map(row => JSON.stringify(row)).join('\n'), slot);
  assert.equal(result.entries.length, 1);
  assert.ok(result.issues.includes('corrupt'));
  const docs = all();
  const worker = { ...docs[6].slot, tree: 'digest' };
  const interrupted = [{ ...worker, schema: 1 }, { expected: [e2e[1]] }];
  docs[6] = readLog(interrupted.map(r => JSON.stringify(r)).join('\n'), worker);
  docs.push(receipt('B', 'playwright', [{ ...e2e[1], status: 'passed' }], 'win32', 2));
  const report = reconcile(index, active, docs);
  assert.equal(report.findings[0].B, 'missing');
  assert.equal(report.findings[0].BLast, 'passed');
  assert.equal(report.groups.scenario.retained, 2);
  assert.equal(report.status, 'review');
});

await test('separates later failures of old cases from the first group and retains their system', () => {
  const docs = all();
  docs[6].entries[0].status = 'failed';
  docs[10].entries[0].status = 'failed';
  const report = reconcile(index, queue(['apps/desktop/src/main/file.ts']), docs);
  assert.equal(report.priority.scenario.lateFailures, 1);
  assert.equal(report.priority.scenario.lateCurrent, 1);
  assert.equal(report.findings[0].key[0], 'win32');
  assert.equal(report.priority.scenario.rest.executed, 3);
});

await test('C failures remain visible with no A cases and have no effect on the old denominator', () => {
  const order = queue(['apps/desktop/src/main/file.ts']);
  const row = moduleRow('cli', 'failed');
  row.tests.push(['case', 'failed', 10, 0, 0], ['other', 'timedOut', 11, 0, 0], ['retried', 'failed', 12, 0, 1]);
  const report = reconcile(index, order, [
    receipt('C', 'vitest', [row]), receipt('C', 'vitest', [moduleRow('cli', 'passed')], 'linux', 2),
    receipt('B', 'vitest', [moduleRow('cli', 'failed')]),
  ]);
  assert.equal(report.priority.vitest, undefined);
  assert.equal(report.currentFailures.length, 3);
  assert.ok(report.currentFailures.every(r => r.band === 'rest' && !r.listed));
  assert.match(summary(order, report), /失败为 0 \/ 2 \/ 0，另有超时 1/);
  assert.equal(report.status, 'review');
});

await test('distinguishes a failed C identity from another failure in the same old file and a new file', () => {
  const docs = all();
  docs[8].entries[0].tests[0][1] = 'failed';
  docs[8].entries[0].tests.push(['changed', 'failed', 41, 0, 0]);
  docs[8].entries.push({ ...moduleRow('cli', 'failed'), file: 'new|unsafe.test.ts' });
  docs[9].entries[0].status = 'failed';
  const report = reconcile(index, active, docs);
  assert.deepEqual(report.currentFailures.map(r => [r.band, r.listed]),
    [['first', true], ['first', false], ['unranked', false], ['first', true]]);
  assert.equal(report.groups.vitest.oldPassed, 2);
  assert.equal(report.groups.vitest.retained, 2);
  assert.doesNotMatch(summary(active, report), /new\|unsafe/);
});

await test('a new C failure calls for review even when every previous identity is green', () => {
  const docs = all();
  const newer = { ...e2e[0], id: 'new', status: 'failed' };
  docs[9].entries.push(newer);
  docs.push(receipt('C', 'playwright', [newer], 'linux', 2));
  const report = reconcile(index, active, docs);
  assert.equal(report.status, 'review');
  assert.equal(report.findings.length, 0);
  assert.equal(report.currentFailures.length, 1);
  assert.equal(report.currentFailures[0].listed, false);
  docs[9].slot.commit = base;
  assert.deepEqual(reconcile(index, active, docs).currentFailures, []);
});

await test('only admits a complete command list from its own worker and independently predicted tree', () => {
  const task = { stage: 'B', shard: '2/4', ref: event.checkout };
  const trees = { B: 'expected' };
  const stamp = { stage: 'B', commit: task.ref, inventory: active.inventory, plan: active.digest, tree: trees.B };
  const command = { source: 'B-first-vitest-2', code: 1, timedOut: false, started: 100, ended: 123 };
  assert.doesNotThrow(() => checkWorker(task, active, trees, stamp, [command]));
  assert.throws(() => checkWorker(task, active, trees, { ...stamp, tree: 'wrong' }, [command]));
  assert.throws(() => checkWorker(task, active, trees, stamp, [command, command]));
  assert.throws(() => checkWorker(task, active, trees, stamp, []));
  assert.throws(() => checkWorker(task, active, trees, stamp, [{ ...command, source: 'B-first-vitest-1' }]));
  assert.throws(() => checkWorker(task, active, trees, stamp, [{ ...command, source: 'B-first-scripts-2' }]));
  const e2e = { stage: 'B', ref: task.ref, source: 'e2e-results-web-2' };
  assert.doesNotThrow(() => checkWorker(e2e, active, trees, stamp, [{ ...command, source: 'B-e2e-results-web-2-fallback' }]));
  assert.throws(() => checkWorker(e2e, active, trees, stamp, [{ ...command, source: 'B-e2e-results-web-3-first' }]));
});

await test('a unique title moved in C is a clue only and duplicate titles are never promoted', () => {
  const docs = all();
  docs[8].entries[0].tests[0][2] = 22;
  const shifted = reconcile(index, active, docs);
  assert.equal(shifted.groups.vitest.C.missing, 1);
  assert.equal(shifted.candidates, 1);
  assert.equal(shifted.status, 'review');
  assert.equal(JSON.parse(shifted.findings[0].currentTitleCandidate)[1], 22);
  docs[8].entries[0].tests.push(['case', 'passed', 30, 0, 0]);
  assert.equal(reconcile(index, active, docs).candidates, 0);
  docs[8].entries[0].tests[1][2] = 22;
  assert.equal(reconcile(index, active, docs).candidates, 0);
});

await test('keeps new current modules separate and queues missing old or damaged receipts', () => {
  const docs = all();
  docs[8].entries.push({ ...moduleRow('cli', 'passed'), file: file.replace('old', 'new') });
  docs[9].entries.push({ ...e2e[0], id: 'added', status: 'passed' });
  docs[4].issues = ['corrupt'];
  const report = reconcile(index, active, docs);
  assert.deepEqual(report.additional, { currentModules: 1, currentCases: 1, currentScenes: 1 });
  assert.equal(report.groups.vitest.oldPassed, 2);
  assert.equal(report.groups.scenario.oldPassed, 3);
  assert.equal(report.status, 'review');
  const todo = outstanding({ ...index, reports: [] }, active, report, docs);
  assert.equal(todo.length, 1);
  assert.equal(todo[0].stage, 'B');
  assert.equal(todo[0].units.length, 2);
});
