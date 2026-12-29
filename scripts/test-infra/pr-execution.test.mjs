import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

import { parse } from 'yaml';

import { SELF_TESTS_LEFT_OUT } from '../main-history.mjs';
import { reportPlan } from './plan.mjs';

const workflow = parse(readFileSync(new URL('../../.github/workflows/e2e.yml', import.meta.url), 'utf8'));
const { jobs } = workflow;

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'pr-execution-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function evaluate(expression, github, { inputs = {}, needs = {} } = {}) {
  const code = expression
    .replaceAll('needs.*.result', 'results')
    .replaceAll(/!cancelled\(\)/g, 'true')
    .replaceAll(/\b(github|inputs|needs)((?:\.\w+)+)/g, (_, root, path) => root + path.replaceAll('.', '?.'));
  const results = Object.values(needs).map(({ result }) => result);
  return runInNewContext(code, { github, inputs: { notify_run_id: '', ...inputs }, needs, results, contains: (all, item) => all.includes(item) });
}

function pullRequestRun(action, { number = 7, draft = false, label } = {}) {
  assert.ok(workflow.on.pull_request.types.includes(action), `E2E does not start on ${action}`);
  const github = { event_name: 'pull_request', ref: `refs/pull/${number}/merge`, ref_name: `${number}/merge`, sha: 'merge', run_id: action, event: { action, label: label && { name: label }, pull_request: { number, draft, head: { ref: `pr-${number}` } } } };
  const { group, 'cancel-in-progress': cancels } = workflow.concurrency;
  return {
    group: group.replaceAll(/\$\{\{(.+?)\}\}/g, (_, expression) => evaluate(expression, github)),
    cancels: evaluate(/^\$\{\{(.+)\}\}$/.exec(cancels)[1], github),
    tests: evaluate(jobs.gate.if, github),
  };
}

await test('closing or merging a pull request stops its own suite, and starts no job itself', () => {
  const closed = pullRequestRun('closed');
  assert.equal(closed.cancels, true);
  assert.equal(closed.tests, false);
  for (const suite of [pullRequestRun('opened'), pullRequestRun('synchronize'), pullRequestRun('labeled', { label: 'e2e' })]) {
    assert.equal(suite.tests, true);
    assert.equal(closed.group, suite.group);
  }
  assert.notEqual(closed.group, pullRequestRun('synchronize', { number: 8 }).group);
  assert.notEqual(closed.group, pullRequestRun('labeled', { label: 'docs' }).group);
});

await test('no job runs without the gate, so a run that only stops others takes no runner', () => {
  const event = { action: 'closed', pull_request: { number: 7, draft: false } };
  const github = { event_name: 'pull_request', event };
  const ignoresSkippedNeeds = Object.entries(jobs).filter(([id, { needs, if: condition }]) => id !== 'gate' && (needs === undefined || /always\(\)|!cancelled\(\)/.test(condition ?? '')));
  for (const [id, { if: condition }] of ignoresSkippedNeeds) {
    const expression = /^\$\{\{([\s\S]+)\}\}$/.exec(condition.trim())[1].replaceAll(/always\(\)/g, 'true').replaceAll(/needs\.\w+\.(?:outputs\.\w+|result)/g, "'skipped'");
    assert.equal(Boolean(evaluate(expression, github)), false, id);
  }
  assert.ok(ignoresSkippedNeeds.length > 0);
});

await test('the actual gate distinguishes zero execution, suite selection and labels without changing its outputs', t => {
  for (const [files, label, run, macos, message] of [
    ['apps/desktop/src/renderer/client/index.ts', '', false, false, /仅选测，实际执行 0 项/],
    ['packages/testkit/test/fixture.test.ts', '', false, false, /实际执行 0 项/],
    ['.github/workflows/e2e.yml', '', true, false, /已选中.*工作流/],
    ['tests/e2e/old.spec.ts', '', true, false, /已选中/],
    ['tests/e2e/feature-map/features/engine.json', '', false, false, /实际执行 0 项/],
    ['', 'e2e', true, false, /标签 e2e/],
    ['', 'e2e-macos', true, true, /标签 e2e-macos/],
    ['', 'e2e-recordings', true, false, /标签 e2e-recordings/],
  ]) {
    const values = gateRun(t, { event: 'pull_request', files: files === '' ? [] : [files], labels: label === '' ? [] : [label] });
    assert.equal(values.run, String(run));
    assert.equal(values.macos, String(macos));
    assert.match(values.summary, message);
  }
});

function readOutputs(file) {
  const text = readFileSync(file, 'utf8').trim();
  if (text === '') return {};
  const entries = text.split('\n').map(line => {
    const at = line.indexOf('=');
    return [line.slice(0, at), line.slice(at + 1)];
  });
  assert.equal(new Set(entries.map(([key]) => key)).size, entries.length);
  return Object.fromEntries(entries);
}

function envOf(step, { github, inputs, steps = {}, labelNames = [] }) {
  const result = {};
  for (const [name, value] of Object.entries(step.env ?? {})) {
    const match = typeof value === 'string' ? /^\$\{\{([\s\S]+)\}\}$/.exec(value.trim()) : null;
    if (match === null) {
      result[name] = String(value);
      continue;
    }
    const code = match[1]
      .replaceAll('github.event.pull_request.labels.*.name', 'labelNames')
      .replaceAll(/\b(github|inputs|steps)((?:\.\w+)+)/g, (_, root, path) => `${root}${path.replaceAll('.', '?.')}`);
    const out = runInNewContext(code, { github, inputs, steps, labelNames, contains: (all, item) => (all ?? []).includes(item) });
    result[name] = String(out ?? '');
  }
  return result;
}

function gateRun(t, { event, schedule = '', sha = 'current-sha', inputs = {}, files = [], labels = [], draft = false, action = 'synchronize', recentRuns = [], ghFails = false, badJson = false } = {}) {
  const dir = temp(t);
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const ghPath = join(bin, 'gh');
  writeFileSync(ghPath, [
    '#!/usr/bin/env bash',
    'if [[ "$*" == *"actions/workflows/e2e.yml/runs"* ]]; then',
    '  if [[ "${GH_FAILS:-0}" == 1 ]]; then exit 1; fi',
    '  if [[ "${GH_BAD_JSON:-0}" == 1 ]]; then echo "not json"; exit 0; fi',
    '  prev=""',
    '  for arg in "$@"; do',
    '    if [[ "$prev" == "--jq" ]]; then jq -r "$arg" "$HISTORY_JSON"; exit $?; fi',
    '    prev="$arg"',
    '  done',
    '  exit 1',
    'fi',
    'if [[ "$*" == *"/pulls/"*"/files"* ]]; then cat "$PR_FILES"; exit 0; fi',
    'exit 1',
    '',
  ].join('\n'), { mode: 0o755 });
  const history = join(dir, 'history.json');
  const prFiles = join(dir, 'pr-files');
  writeFileSync(history, JSON.stringify({ workflow_runs: recentRuns }));
  writeFileSync(prFiles, `${files.join('\n')}\n`);
  const outFiles = { decide: join(dir, 'out-decide'), scope: join(dir, 'out-scope') };
  for (const file of Object.values(outFiles)) writeFileSync(file, '');
  const summary = join(dir, 'summary');
  writeFileSync(summary, '');

  const labelNames = labels;
  const defaults = Object.fromEntries(Object.entries(workflow.on.workflow_dispatch.inputs).map(([name, { default: value }]) => [name, value]));
  const inputValues = event === 'workflow_dispatch' ? { ...defaults, ...inputs } : inputs;
  const github = {
    event_name: event,
    repository: 'example/repo',
    sha,
    token: '',
    event: {
      schedule: schedule || undefined,
      action,
      label: labels.length === 1 ? { name: labels[0] } : undefined,
      pull_request: event === 'pull_request' ? { number: 7, draft, labels: labels.map(name => ({ name })), head: { ref: 'pr-branch' } } : undefined,
    },
  };
  const baseEnv = {
    PATH: `${bin}:${process.env.PATH}`,
    GITHUB_STEP_SUMMARY: summary,
    HISTORY_JSON: history,
    PR_FILES: prFiles,
    GH_FAILS: ghFails ? '1' : '0',
    GH_BAD_JSON: badJson ? '1' : '0',
  };
  const decide = jobs.gate.steps.find(step => step.id === 'decide');
  execFileSync('bash', ['-c', decide.run], {
    env: { ...baseEnv, GITHUB_OUTPUT: outFiles.decide, ...envOf(decide, { github, inputs: inputValues, labelNames }) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const decideOutputs = readOutputs(outFiles.decide);
  let scopeOutputs = {};
  const scopeStep = jobs.gate.steps.find(step => step.id === 'scope');
  if (runInNewContext(scopeStep.if, { steps: { decide: { outputs: decideOutputs } } })) {
    execFileSync('bash', ['-c', scopeStep.run], {
      env: { ...baseEnv, GITHUB_OUTPUT: outFiles.scope, ...envOf(scopeStep, { github, inputs: inputValues, steps: { decide: { outputs: decideOutputs } } }) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    scopeOutputs = readOutputs(outFiles.scope);
  }
  const stepsCtx = { decide: { outputs: decideOutputs }, scope: { outputs: scopeOutputs } };
  const gateOutputs = Object.fromEntries(Object.entries(jobs.gate.outputs).map(([name, expression]) => {
    const inner = /^\$\{\{(.+)\}\}$/.exec(expression)[1].trim();
    return [name, runInNewContext(inner.replaceAll(/\bsteps((?:\.\w+)+)/g, (_, path) => `steps${path.replaceAll('.', '?.')}`), { steps: stepsCtx })];
  }));
  return { ...gateOutputs, summary: readFileSync(summary, 'utf8') };
}

function pullRequestGate(t, files, labels = {}) {
  const tag = Object.keys(labels).find(key => labels[key] === 'true');
  return gateRun(t, {
    event: 'pull_request',
    files,
    labels: tag === 'HAS_LABEL' ? ['e2e'] : tag === 'HAS_MACOS_LABEL' ? ['e2e-macos'] : tag === 'HAS_RECORDINGS_LABEL' ? ['e2e-recordings'] : [],
  });
}

function scope(t, event, options = {}) {
  const { schedule, ...inputs } = options;
  const outputs = gateRun(t, { event, schedule: schedule ?? (event === 'schedule' ? '7 20 * * *' : ''), inputs });
  const names = list => JSON.parse(list).map(({ surface, variant, shard, shards }) => `${[surface, variant].filter(Boolean).join(' ')} ${shard}/${shards}`);
  return { ...outputs, windows: names(outputs.windows), macos_jobs: names(outputs.macos_jobs) };
}

const ALL_SURFACES = 'tui acp desktop web';
const ALL_WINDOWS = ['tui 1/2', 'tui 2/2', 'tui dom 1/1', ...Object.entries({ acp: 1, desktop: 5, web: 6 }).flatMap(([surface, shards]) => Array.from({ length: shards }, (_, index) => `${surface} ${index + 1}/${shards}`))];

await test('a manual run takes the user scenarios on Linux unless its inputs ask for more or for less', t => {
  const file = 'scenarios/turn/stop-running-command.spec.ts';
  for (const [name, [inputs, expected]] of Object.entries({
    'no inputs': [{}, { linux: ALL_SURFACES, windows: [], self_tests: 'false', extras: 'false', filter: '' }],
    'one surface': [{ surface: 'web' }, { linux: 'web', windows: [], self_tests: 'false', extras: 'false' }],
    'Windows only': [{ system: 'windows' }, { linux: '', windows: ALL_WINDOWS, self_tests: 'false' }],
    'one surface on both': [{ surface: 'tui', system: 'both' }, { linux: 'tui', windows: ['tui 1/2', 'tui 2/2', 'tui dom 1/1'] }],
    everything: [{ system: 'both', full: true }, { linux: ALL_SURFACES, windows: ALL_WINDOWS, self_tests: 'true', extras: 'true' }],
    'one surface with its self-tests': [{ surface: 'acp', full: true }, { linux: 'acp', self_tests: 'true', extras: 'false' }],
    'chosen cases': [{ cases: ` ${file}  self-test/send.spec.ts:12 `, system: 'both' }, {
      linux: ALL_SURFACES, windows: ['tui 1/1', 'acp 1/1', 'desktop 1/1', 'web 1/1'], self_tests: 'true', extras: 'false',
      cases: `${file} self-test/send.spec.ts:12`, filter: `--pass-with-no-tests ${file} self-test/send.spec.ts:12`,
    }],
    'one surface on macOS': [{ surface: 'web', macos: true }, { macos: 'true', macos_jobs: ['web 1/4', 'web 2/4', 'web 3/4', 'web 4/4'] }],
    'the nightly checks': [{ notify: true, surface: 'web', cases: file }, { linux: ALL_SURFACES, windows: ALL_WINDOWS, self_tests: 'true', extras: 'true', filter: '' }],
  })) {
    const actual = scope(t, 'workflow_dispatch', inputs);
    for (const [key, value] of Object.entries(expected)) assert.deepEqual(actual[key], value, `${name}: ${key}`);
  }
  const night = scope(t, 'schedule', { schedule: '7 20 * * *' });
  assert.deepEqual([night.linux, night.windows, night.extras, night.self_tests, night.macos, night.nightly, night.daytime], [ALL_SURFACES, ALL_WINDOWS, 'true', 'true', 'true', 'true', 'false']);
  for (const schedule of ['35 5 * * *', '35 10 * * *']) {
    const day = scope(t, 'schedule', { schedule });
    assert.deepEqual([day.linux, day.windows, day.extras, day.self_tests, day.macos, day.nightly, day.daytime, day.run], [ALL_SURFACES, [], 'false', 'false', 'false', 'false', 'true', 'true'], schedule);
  }
  for (const cases of ['$(id)', 'a.spec.ts;id', '--grep=x', "a'b", '*']) assert.throws(() => scope(t, 'workflow_dispatch', { cases }), cases);
});


const DAYTIME_CRONS = ['35 5 * * *', '35 10 * * *'];

function historyRun(id, sha, conclusion, event = 'schedule') {
  return { id, head_sha: sha, status: 'completed', conclusion, event };
}

await test('main push is not a trigger and daytime schedules dedupe against the last finished non-cancelled run of the same commit', t => {
  assert.equal(workflow.on.push, undefined);
  assert.deepEqual(workflow.on.schedule.map(row => row.cron), ['7 20 * * *', ...DAYTIME_CRONS]);
  assert.equal(jobs.gate.permissions.actions, 'read');
  assert.ok(jobs.gate['timeout-minutes'] > 0);

  for (const schedule of DAYTIME_CRONS) {
    const sha = 'b'.repeat(40);
    const runs = [
      { ...historyRun(13, sha, 'cancelled'), status: 'completed' },
      { ...historyRun(12, 'a'.repeat(40), 'skipped') },
      historyRun(11, sha, 'failure'),
      historyRun(10, sha, 'success'),
    ];
    const sameHead = gateRun(t, { event: 'schedule', schedule, sha, recentRuns: runs });
    assert.equal(sameHead.run, 'false', schedule);
    assert.match(sameHead.summary, /跳过/);

    const moved = gateRun(t, { event: 'schedule', schedule, sha, recentRuns: [runs[0], runs[1], historyRun(11, 'c'.repeat(40), 'success')] });
    assert.equal(moved.run, 'true');

    const noHistory = gateRun(t, { event: 'schedule', schedule, sha, recentRuns: [] });
    assert.equal(noHistory.run, 'true');

    const refused = gateRun(t, { event: 'schedule', schedule, sha, recentRuns: [historyRun(10, sha, 'success')], ghFails: true });
    assert.equal(refused.run, 'true');

    const badPayload = gateRun(t, { event: 'schedule', schedule, sha, recentRuns: [historyRun(10, sha, 'success')], badJson: true });
    assert.equal(badPayload.run, 'true');
  }
});

await test('the nightly schedule never dedupes away a full run, and manual notify keeps the full nightly scope', t => {
  const sha = 'd'.repeat(40);
  const night = scope(t, 'schedule', { schedule: '7 20 * * *' });
  assert.deepEqual([night.run, night.nightly, night.daytime, night.self_tests], ['true', 'true', 'false', 'true']);

  const directNight = gateRun(t, { event: 'schedule', schedule: '7 20 * * *', sha, recentRuns: [historyRun(50, sha, 'success')] });
  assert.equal(directNight.run, 'true');

  const manualNotify = scope(t, 'workflow_dispatch', { notify: true });
  assert.deepEqual([manualNotify.linux, manualNotify.windows.length > 0, manualNotify.extras, manualNotify.self_tests, manualNotify.nightly, manualNotify.daytime], [ALL_SURFACES, true, 'true', 'true', 'true', 'false']);
  assert.equal(gateRun(t, { event: 'workflow_dispatch', inputs: { notify: true, notify_run_id: '123' } }).run, 'false');
});

await test('every surface follows the choice of the gate, and a mistyped case fails before the build', () => {
  for (const name of ALL_SURFACES.split(' ')) {
    assert.equal(jobs[name].if, `contains(needs.gate.outputs.linux, '${name}')`);
  }
  for (const name of [...ALL_SURFACES.split(' '), 'windows', 'macos']) {
    assert.match(jobs[name].steps.find(step => step.id === 'suite').run, /playwright test \$\{\{ needs\.gate\.outputs\.filter \}\} (?:--project=|\$\{\{ matrix\.projects \}\}$)/, name);
  }
  for (const name of ['desktop', 'web']) assert.match(jobs[name].strategy.matrix.shard, /fromJSON\(needs\.gate\.outputs\.cases != '' && '\[1\]' \|\| /);
  const { steps } = jobs.build;
  const check = steps.findIndex(step => step.name === 'Check that each chosen case exists');
  assert.ok(check > 0 && check < steps.findIndex(step => step.run === 'pnpm run build'));
  assert.doesNotMatch(steps[check].run, /pass-with-no-tests/);
});

await test('Windows waits for Linux to pass, while nightly runs start it right after the build with the same steps', () => {
  const linux = ALL_SURFACES.split(' ');
  assert.deepEqual(jobs.windows.needs, ['gate', 'build', ...linux]);
  assert.deepEqual(jobs['windows-nightly'].needs, ['gate', 'build']);
  for (const key of ['runs-on', 'timeout-minutes', 'env', 'strategy', 'steps']) assert.deepEqual(jobs['windows-nightly'][key], jobs.windows[key], key);
  function starts(event, { build = 'success', windows = '[{}]', inputs, nightly, ...changed } = {}) {
    const nightlyOut = nightly ?? (event === 'schedule' || inputs?.notify === true ? 'true' : 'false');
    const needs = { gate: { result: 'success', outputs: { windows, nightly: nightlyOut } }, build: { result: build } };
    for (const name of linux) needs[name] = { result: changed[name] ?? (build === 'success' ? 'success' : 'skipped') };
    const allowed = name => evaluate(/^\$\{\{([\s\S]+)\}\}$/.exec(jobs[name].if.trim())[1], { event_name: event, event: {} }, { inputs, needs });
    return [allowed('windows'), Boolean(allowed('windows-nightly')) && build === 'success'];
  }
  const leftOut = Object.fromEntries(linux.map(name => [name, 'skipped']));
  const neither = [false, false];
  const afterLinux = [true, false];
  const atOnce = [false, true];
  for (const [name, expected, ...run] of [
    ['a green pull request', afterLinux, 'pull_request'],
    ['a red Linux job', neither, 'pull_request', { desktop: 'failure' }],
    ['a Linux job out of time', neither, 'pull_request', { web: 'cancelled' }],
    ['a failed build', neither, 'pull_request', { build: 'failure' }],
    ['nothing selected', neither, 'pull_request', { build: 'skipped', windows: '' }],
    ['a red manual run', neither, 'workflow_dispatch', { tui: 'failure' }],
    ['a manual run on Windows only', afterLinux, 'workflow_dispatch', leftOut],
    ['a manual run on Linux only', neither, 'workflow_dispatch', { windows: '[]' }],
    ['a green night', atOnce, 'schedule'],
    ['a red night', atOnce, 'schedule', { acp: 'failure' }],
    ['a red manual run of the nightly checks', atOnce, 'workflow_dispatch', { acp: 'failure', inputs: { notify: true } }],
    ['a night without a build', neither, 'schedule', { build: 'failure' }],
    ['a daytime schedule with no Windows matrix', neither, 'schedule', { windows: '[]', nightly: 'false' }],
  ]) assert.deepEqual(starts(...run), expected, name);
});

await test('a pull request runs only the part of the suite its files can break, and its label runs everything', t => {
  const scenario = 'tests/e2e/scenarios/turn/stop-running-command.spec.ts';
  const documents = [
    'tests/e2e/README.md', 'tests/e2e/AGENTS.md', 'tests/e2e/scenarios/turn/README.md', 'tests/e2e/scenarios/cache/catalog.yaml',
    'tests/e2e/feature-map/scenarios.json', 'tests/e2e/feature-map/features/engine.json',
  ];
  const nothing = ['false', 'true'];
  const scenarios = ['true', 'false'];
  const everything = ['true', 'true'];
  for (const [name, files, expected] of [
    ['product and documents', ['packages/kap-server/src/index.ts', ...documents], nothing],
    ['a scenario with its documents', [scenario, ...documents], scenarios],
    ['a driver with documents', [...documents, 'tests/e2e/surfaces/web.ts'], everything],
    ['a scenario and a self-test', [scenario, 'tests/e2e/self-test/send.spec.ts'], everything],
    ['a file moved from the drivers to the scenarios', [scenario, 'tests/e2e/support/helper.ts'], everything],
    ['a scenario and testkit', [scenario, 'packages/testkit/src/model/index.ts'], everything],
    ['the configuration', ['tests/e2e/playwright.config.ts'], everything],
    ['another Markdown file', ['tests/e2e/support/fixture.md'], everything],
    ['another data file', ['tests/e2e/support/fixture.yaml'], everything],
  ]) {
    const { run, self_tests: selfTests } = pullRequestGate(t, files);
    assert.deepEqual([run, selfTests], expected, name);
  }
  for (const files of [[scenario], documents]) {
    const { run, self_tests: selfTests } = pullRequestGate(t, files, { HAS_LABEL: 'true' });
    assert.deepEqual([run, selfTests], everything);
  }
  assert.match(pullRequestGate(t, [scenario]).summary, /只改了场景.*`e2e` 标签/);
});

await test('no driver, self-test or low-level check loads a scenario, so scenarios alone cannot break them', () => {
  const root = new URL('../../tests/e2e/', import.meta.url);
  const files = ['self-test', 'support', 'surfaces'].flatMap(folder => readdirSync(new URL(folder, root), { recursive: true }).filter(file => file.endsWith('.ts')).map(file => join(folder, file)));
  assert.ok(files.length > 100);
  assert.deepEqual(files.filter(file => /['"](?:\.\.?\/)+scenarios\//.test(readFileSync(new URL(file, root), 'utf8'))), []);
});

await test('a run without self-tests keeps every surface, takes fewer shards and leaves the mark other scripts look for', () => {
  const marker = jobs.gate.steps.find(step => step.name === SELF_TESTS_LEFT_OUT);
  assert.equal(marker.if, "steps.decide.outputs.self_tests == 'false'");
  assert.equal(jobs.gate.outputs.self_tests, '${{ steps.decide.outputs.self_tests }}');
  const flag = "${{ needs.gate.outputs.self_tests == 'false' && '1' || '' }}";
  const flagged = Object.entries(jobs).filter(([, { steps }]) => steps?.some(step => step.env?.E2E_SCENARIOS_ONLY !== undefined));
  assert.deepEqual(flagged.map(([name]) => name), ['build', 'tui', 'acp', 'desktop', 'web', 'windows', 'windows-nightly']);
  for (const [name, { needs, steps }] of flagged) {
    assert.ok([needs].flat().includes('gate'), name);
    const own = name.startsWith('windows') ? "${{ (needs.gate.outputs.self_tests == 'false' || matrix.scenariosOnly) && '1' || '' }}" : flag;
    assert.ok(steps.every(step => (step.env?.E2E_SCENARIOS_ONLY ?? own) === own), name);
  }
  const dom = reportPlan().find(report => report.source === 'e2e-results-windows-tui-dom');
  assert.deepEqual([dom?.projects, dom?.scenariosOnly, dom?.shard], [['tui-dom'], true, null]);
  assert.deepEqual(reportPlan().filter(report => report.scenariosOnly).length, 1);
  assert.deepEqual(reportPlan().find(report => report.source === 'e2e-results-windows-acp')?.projects, ['acp', 'acp-bare', 'print']);
  const linux = options => reportPlan(options).filter(report => report.platform === 'linux');
  const projects = plan => new Set(plan.flatMap(report => report.projects));
  assert.deepEqual(projects(linux({ selfTests: false })), projects(linux().filter(report => report.source !== 'e2e-results-webkit')));
  const windows = options => reportPlan(options).filter(report => report.platform === 'win32');
  assert.deepEqual(windows({ selfTests: false }), windows());
  const names = (plan, surface) => plan.flatMap(({ push }) => (push?.name.startsWith(surface) ? [push.name] : []));
  assert.deepEqual(names(linux({ selfTests: false }), 'Desktop'), ['Desktop (optional, 1/2)', 'Desktop (optional, 2/2)']);
  assert.deepEqual(names(linux(), 'Web').at(-1), 'Web (optional, 4/4)');
  for (const name of ['desktop', 'web']) assert.match(jobs[name].steps.find(step => step.id === 'suite').run, /--shard=\$\{\{ matrix\.shard \}\}\/\$\{\{ strategy\.job-total \}\}$/);
});

await test('only selected PRs aggregate regular results, and PR reporting cannot block the original jobs', () => {
  const summary = jobs['pr-summary'];
  assert.match(summary.if, /!cancelled\(\).*github.event_name == 'pull_request'.*needs.gate.outputs.run == 'true'/);
  assert.equal(summary['continue-on-error'], true);
  for (const name of ['tui', 'acp', 'desktop', 'web', 'windows', 'macos']) {
    assert.ok(summary.needs.includes(name));
    const steps = jobs[name].steps;
    const upload = steps.find(step => step.with?.name?.startsWith('e2e-results-'));
    assert.match(upload.if, /'pull_request'.*'schedule'.*inputs.notify/);
    assert.equal(upload['continue-on-error'], "${{ github.event_name == 'pull_request' }}");
    assert.equal(upload.with.path, steps.find(step => step.id === 'suite').env.E2E_RESULTS_FILE);
  }
});

await test('WebKit never runs on a pull request, whose summary leaves its report out', t => {
  const [, condition] = /^\$\{\{([\s\S]+)\}\}$/.exec(jobs.webkit.if.trim());
  const webkitRuns = (outputs, inputs) => Boolean(evaluate(condition, {}, { inputs, needs: { gate: { outputs } } }));
  for (const label of ['HAS_LABEL', 'HAS_MACOS_LABEL', 'HAS_RECORDINGS_LABEL']) {
    assert.equal(webkitRuns(pullRequestGate(t, ['tests/e2e/support/scenario.ts'], { [label]: 'true' })), false, label);
  }
  assert.equal(webkitRuns({ extras: 'true' }), true);
  assert.equal(webkitRuns({ extras: 'false' }, { webkit: true }), true);
});

await test('a PR summary counts first results, rejects stale reports and distinguishes an absent catalog from zero tests', t => {
  const dir = temp(t);
  const source = 'e2e-results-acp';
  const reportDir = join(dir, 'e2e-results', source);
  const catalogDir = join(dir, 'e2e-catalog');
  mkdirSync(reportDir, { recursive: true });
  mkdirSync(catalogDir);
  const file = 'scenarios/example.spec.ts';
  const titles = ['start', 'finish'];
  const catalog = {
    schema: 1, runId: '42', commit: 'head', reports: [{ source, platform: 'linux', projects: ['acp'], shard: null }],
    cases: titles.map(title => ({ file, title, kind: 'scenario', platforms: {}, projects: [{ project: 'acp', runs: true }] })),
  };
  const cases = titles.map(title => ({ file, title, projectName: 'acp', status: 'passed', repeat: 0 }));
  const result = {
    runId: '42', attempt: 1, shardSource: source, commit: 'head', platform: 'linux', repeatEach: 1,
    status: 'passed', errors: [], failures: [], cases, shard: null,
  };
  const command = jobs['pr-summary'].steps.at(-1).run;
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  function read(report, download = 'success', upstreamFailed = false, windows = 'success') {
    const summary = join(dir, 'summary');
    writeFileSync(summary, '');
    const path = join(reportDir, 'e2e-results.json');
    if (report === undefined) rmSync(path, { force: true });
    else writeFileSync(path, JSON.stringify(report));
    execFileSync('bash', ['-c', command], {
      cwd: new URL('../../', import.meta.url),
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: dir, GITHUB_STEP_SUMMARY: summary, RESULTS_DOWNLOAD: download, UPSTREAM_FAILED: String(upstreamFailed), WINDOWS_RESULT: windows,
        GITHUB_RUN_ID: '42', GITHUB_RUN_ATTEMPT: '1', E2E_COMMIT: 'head' },
    });
    return readFileSync(summary, 'utf8');
  }
  assert.match(read(result), /应跑和实跑数量未知/);
  writeFileSync(join(catalogDir, 'catalog.json'), JSON.stringify(catalog));
  assert.match(read(result), /全部通过[\s\S]*适用 2 项，已核实结束 2 项/);
  assert.match(jobs['pr-summary'].steps.at(-1).env.UPSTREAM_FAILED, /needs\.\*\.result/);
  const webkit = { source: 'e2e-results-webkit', platform: 'linux', projects: ['web-webkit'], shard: null };
  const web = { source: 'e2e-results-web-1', platform: 'linux', projects: ['web'], shard: { current: 1, total: 1 } };
  const runs = [{ project: 'acp', runs: true }, { project: 'web', runs: true }, { project: 'web-webkit', runs: true }];
  const planned = (...reports) => writeFileSync(join(catalogDir, 'catalog.json'), JSON.stringify({ ...catalog, reports: [...catalog.reports, ...reports], cases: catalog.cases.map(row => ({ ...row, projects: runs })) }));
  planned(webkit);
  assert.match(read(result), /全部通过[\s\S]*适用 2 项[\s\S]*计划 1 片，缺报 0 片/);
  planned(webkit, web);
  assert.match(read(result), /证据不足[\s\S]*缺报 1 片[\s\S]*缺少报告 e2e-results-web-1/);
  writeFileSync(join(catalogDir, 'catalog.json'), JSON.stringify(catalog));
  assert.match(read(result, 'success', true), /用例通过，作业未成功/);
  const withWindows = { ...catalog, reports: [...catalog.reports, { source: 'e2e-results-windows-acp', platform: 'win32', projects: ['acp'], shard: null }] };
  writeFileSync(join(catalogDir, 'catalog.json'), JSON.stringify(withWindows));
  assert.match(jobs['pr-summary'].steps.at(-1).env.WINDOWS_RESULT, /needs\.windows\.result/);
  assert.match(read(result), /证据不足[\s\S]*适用 4 项[\s\S]*缺报 1 片/);
  const linuxRed = { ...result, status: 'failed', failures: [{ ...cases[0], status: 'failed' }], cases: [{ ...cases[0], status: 'failed' }, cases[1]] };
  assert.match(read(linuxRed, 'success', true, 'skipped'), /有失败[\s\S]*适用 2 项[\s\S]*缺报 0 片[\s\S]*Windows 没有启动/);
  writeFileSync(join(catalogDir, 'catalog.json'), JSON.stringify(catalog));
  const excluded = { ...cases[0], title: 'other platform', status: 'skipped' };
  assert.match(read({ ...result, cases: [...cases, excluded] }), /意外跳过 0 项.*1 条适用范围外/);
  assert.match(read({ ...result, cases: [...cases, cases[0]] }), /证据不足/);
  const failed = { ...cases[0], status: 'failed' };
  const red = read({ ...result, status: 'failed', failures: [{ ...failed, note: 'private details' }], cases: [failed, cases[1]] });
  assert.match(red, /有失败[\s\S]*其中失败 1 项/);
  assert.match(red, /没通过的用例（1 条）[\s\S]*没能读到 main 的结果，没有对照[\s\S]*- Linux acp · `start`/);
  assert.doesNotMatch(red, /private details/);
  assert.match(read(), /缺报 1 片[\s\S]*e2e-results-acp/);
  assert.match(read({}), /无法读取 1 份/);
  assert.match(read({ ...result, cases: cases.map(c => ({ ...c, status: 'skipped' })) }), /证据不足[\s\S]*意外跳过 2 项/);
  assert.match(read(result, 'failure'), /证据不足[\s\S]*下载失败/);
  for (const change of [{ attempt: 2 }, { commit: 'old' }, { runId: '41' }, { shardSource: 'other' }]) {
    assert.match(read({ ...result, ...change }), /证据不足[\s\S]*已核实结束 0 项/);
  }
});

await test('Windows Web keeps all its shards but only one worker records Chromium on each runner', () => {
  const suite = jobs.windows.steps.find(step => step.id === 'suite');
  for (const surface of ['web', 'desktop', 'tui', 'acp']) {
    const matrix = { surface, shard: 2, shards: 6, extraProjects: '', variant: '' };
    const needs = { gate: { outputs: { filter: 'chosen.spec.ts' } } };
    const args = suite.run.replaceAll(/\$\{\{(.+?)\}\}/g, (_, expression) =>
      runInNewContext(expression, { matrix, needs })).trim().split(/\s+/);
    assert.ok(args.includes('chosen.spec.ts') && args.includes(`--project=${surface}`) && args.includes('--shard=2/6'));
    assert.deepEqual(args.filter(arg => arg.startsWith('--workers')), surface === 'web' ? ['--workers=1'] : []);
  }
});

await test('a PR summary tells the failures main has too from the ones only the PR has, by the newest main run that ran the case', t => {
  const dir = temp(t);
  const source = 'e2e-results-acp';
  const file = 'scenarios/example.spec.ts';
  const failing = { shared: 'Timed out after 30000 ms', 'other cause': 'expected 1', 'only here': 'boom', 'fixed since': 'boom', 'new `case`': 'boom', nightly: 'left 2 processes' };
  const report = (runId, commit, notes, passed = [], skipped = []) => ({
    runId, attempt: 1, shardSource: source, commit, platform: 'linux', repeatEach: 1, shard: null, errors: [], status: Object.keys(notes).length > 0 ? 'failed' : 'passed',
    failures: Object.entries(notes).map(([title, note]) => ({ file, title, projectName: 'acp', status: 'failed', note })),
    cases: [[Object.keys(notes), 'failed'], [passed, 'passed'], [skipped, 'skipped']].flatMap(([titles, status]) => titles.map(title => ({ file, title, projectName: 'acp', status, repeat: 0 }))),
  });
  const save = (path, value) => {
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, JSON.stringify(value));
  };
  save(join(dir, 'e2e-catalog/catalog.json'), {
    schema: 1, runId: '42', commit: 'head', reports: [{ source, platform: 'linux', projects: ['acp'], shard: null }],
    cases: Object.keys(failing).map(title => ({ file, title, kind: 'scenario', platforms: {}, projects: [{ project: 'acp', runs: true }] })),
  });
  save(join(dir, 'e2e-results', source, 'e2e-results.json'), report('42', 'head', failing));
  save(join(dir, 'main/runs.json'), { workflow_runs: [3, 2, 1].map(id => ({ id, html_url: `https://example.org/run/${id}`, created_at: `2026-12-0${id}T20:07:00Z` })) });
  save(join(dir, 'main/2', source, 'e2e-results.json'), report('2', 'daytime', { shared: 'Timed out after 60000 ms', 'other cause': 'crashed' }, ['only here', 'fixed since'], ['nightly']));
  save(join(dir, 'main/1/night.json'), { results: [
    { ...report('1', 'night', { 'fixed since': 'boom', nightly: 'left 3 processes' }), source },
    { ...report('1', 'night', { 'new `case`': 'boom' }), source, repeatEach: 3 },
  ] });
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'gh'), [
    '#!/bin/sh',
    'if [ "$1" = api ]; then case "$2" in repos/example/repo/*event=schedule*branch=main*status=completed*) cat "$MAIN/runs.json"; exit 0;; esac; exit 1; fi',
    '[ "$1 $2 $4 $5 $6" = "run download --repo example/repo --dir" ] || exit 1',
    'case "$8" in --name) cp "$MAIN/$3/night.json" "$7";; --pattern) cp -R "$MAIN/$3"/e2e-results-* "$7";; esac',
    '',
  ].join('\n'), { mode: 0o755 });
  const step = jobs['pr-summary'].steps.at(-1);
  assert.equal(step.env.GH_TOKEN, '${{ github.token }}');
  assert.equal(jobs['pr-summary'].permissions.actions, 'read');
  const summary = join(dir, 'summary');
  const log = execFileSync('bash', ['-c', step.run], {
    encoding: 'utf8',
    cwd: new URL('../../', import.meta.url),
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, MAIN: join(dir, 'main'), GITHUB_REPOSITORY: 'example/repo', RUNNER_TEMP: dir, GITHUB_STEP_SUMMARY: summary,
      RESULTS_DOWNLOAD: 'success', UPSTREAM_FAILED: 'true', WINDOWS_RESULT: 'success', GITHUB_RUN_ID: '42', GITHUB_RUN_ATTEMPT: '1', E2E_COMMIT: 'head' },
  });
  const text = readFileSync(summary, 'utf8');
  assert.ok(log.includes(text), 'the job log carries the summary too');
  assert.match(text, /没通过的用例（6 条）[\s\S]*2 条在那里也没通过且报错一样[\s\S]*1 条也没通过但报错不同/);
  const daytime = '[main 12-03 04:07](https://example.org/run/2)';
  assert.deepEqual(text.split('\n').filter(line => line.startsWith('- ')), [
    `- Linux acp · ${daytime} 也没通过，报错不同 · \`other cause\``,
    `- Linux acp · ${daytime} 通过 · \`only here\``,
    `- Linux acp · ${daytime} 通过 · \`fixed since\``,
    "- Linux acp · main 最近没跑过 · `new 'case'`",
    `- Linux acp · ${daytime} 也没通过，报错一样 · \`shared\``,
    '- Linux acp · [main 12-02 04:07](https://example.org/run/1) 也没通过，报错一样 · `nightly`',
  ]);
});
