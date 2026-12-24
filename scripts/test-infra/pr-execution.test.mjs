import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

import { parse } from 'yaml';

import { SELF_TESTS_LEFT_OUT } from '../main-history.mjs';
import { checkExecution } from './integrity.mjs';
import { expectedCases, reportPlan } from './plan.mjs';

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

await test('the actual gate distinguishes zero execution, suite selection and labels', t => {
  for (const [file, label, run, macos, message] of [
    ['apps/desktop/src/renderer/client/index.ts', undefined, 'false', 'false', /仅选测，实际执行 0 项/],
    ['packages/testkit/test/fixture.test.ts', undefined, 'false', 'false', /实际执行 0 项/],
    ['.github/workflows/e2e.yml', undefined, 'true', 'false', /已选中.*工作流/],
    ['tests/e2e/old.spec.ts', undefined, 'true', 'false', /已选中/],
    ['tests/e2e/feature-map/features/engine.json', undefined, 'false', 'false', /实际执行 0 项/],
    ['README.md', 'HAS_LABEL', 'true', 'false', /标签 e2e）/],
    ['README.md', 'HAS_MACOS_LABEL', 'true', 'true', /标签 e2e-macos/],
    ['README.md', 'HAS_RECORDINGS_LABEL', 'true', 'false', /标签 e2e-recordings/],
  ]) {
    const decision = pullRequestGate(t, [file], label && { [label]: 'true' });
    assert.deepEqual([decision.run, decision.macos], [run, macos], file);
    assert.match(decision.summary, message);
  }
});

function pushGate(t, compare) {
  const dir = temp(t);
  const output = join(dir, 'output');
  const summary = join(dir, 'summary');
  writeFileSync(summary, '');
  const answer = join(dir, 'compare.json');
  if (compare !== undefined) writeFileSync(answer, JSON.stringify(compare));
  const gate = jobs.gate.steps.find(step => step.id === 'decide');
  execFileSync('bash', ['-c', 'gh() { [[ "$2" == repos/example/repo/compare/before...after ]] && jq -r "$4" "$ANSWER"; }\n' + gate.run], {
    stdio: ['ignore', 'ignore', 'ignore'],
    env: {
      PATH: process.env.PATH, REPO: 'example/repo', EVENT: 'push', PR: '', BEFORE: 'before', SHA: 'after', ANSWER: answer,
      GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, NOTIFY_RUN_ID: '', MACOS_INPUT: '',
      HAS_LABEL: 'false', HAS_MACOS_LABEL: 'false', HAS_RECORDINGS_LABEL: 'false',
    },
  });
  return { ...Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').map(line => line.split('='))), summary: readFileSync(summary, 'utf8') };
}

await test('a push to main runs the self-tests only when it changes the suite, or when its changes cannot be read in full', t => {
  const changed = (...files) => ({ status: 'ahead', files: files.map(file => (typeof file === 'string' ? { filename: file } : file)) });
  const product = 'packages/agent-core-v2/src/index.ts';
  const many = Array.from({ length: 299 }, (_, index) => `apps/kimi-code/src/file-${index}.ts`);
  for (const [name, compare, selfTests] of [
    ['product only', changed(product), 'false'],
    ['just under the limit', changed(...many), 'false'],
    ['testkit parts the suite never loads', changed('packages/testkit/test/a.test.ts', 'packages/testkit/README.md'), 'false'],
    ['a driver', changed(product, 'tests/e2e/surfaces/tui.ts'), 'true'],
    ['a deleted self-test', changed({ filename: 'tests/e2e/self-test/send.spec.ts', status: 'removed' }), 'true'],
    ['a file moved out of the suite', changed({ filename: 'packages/shared/terminal.ts', previous_filename: 'tests/e2e/surfaces/terminal-lag.ts', status: 'renamed' }), 'true'],
    ['testkit', changed('packages/testkit/src/model/fake-model.ts'), 'true'],
    ['the workflow', changed('.github/workflows/e2e.yml'), 'true'],
    ['a suite file listed before many others', changed('.github/workflows/e2e.yml', ...many.slice(1)), 'true'],
    ['scenarios', changed(product, 'tests/e2e/scenarios/turn/stop-running-command.spec.ts'), 'false'],
    ['the documents of the suite', changed('tests/e2e/README.md', 'tests/e2e/feature-map/features/engine.json'), 'false'],
    ['a scenario and a driver', changed('tests/e2e/scenarios/turn/stop-running-command.spec.ts', 'tests/e2e/surfaces/tui.ts'), 'true'],
    ['a list GitHub may have cut', changed(...many, product), 'true'],
    ['no files', changed(), 'true'],
    ['a force push', { ...changed(product), status: 'diverged' }, 'true'],
    ['no answer', undefined, 'true'],
  ]) {
    const decision = pushGate(t, compare);
    assert.equal(decision.run, 'true', name);
    assert.equal(decision.self_tests, selfTests, name);
    assert.equal(/全部执行/.test(decision.summary), selfTests === 'true', name);
  }
});

function pullRequestGate(t, files, labels = {}) {
  const dir = temp(t);
  const output = join(dir, 'output');
  const summary = join(dir, 'summary');
  const list = join(dir, 'files.json');
  writeFileSync(summary, '');
  writeFileSync(list, JSON.stringify(files.map(file => (typeof file === 'string' ? { filename: file, status: 'modified' } : file))));
  const gate = jobs.gate.steps.find(step => step.id === 'decide');
  execFileSync('bash', ['-c', 'gh() { [[ "$3" == repos/example/repo/pulls/7/files* ]] && jq -r "$5" "$FILES"; }\n' + gate.run], {
    stdio: ['ignore', 'ignore', 'ignore'],
    env: {
      PATH: process.env.PATH, REPO: 'example/repo', EVENT: 'pull_request', PR: '7', BEFORE: '', SHA: 'merge', FILES: list,
      GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, NOTIFY_RUN_ID: '', MACOS_INPUT: '', SMOKE_CASES: gate.env.SMOKE_CASES,
      HAS_LABEL: 'false', HAS_MACOS_LABEL: 'false', HAS_RECORDINGS_LABEL: 'false', ...labels,
    },
  });
  const lines = readFileSync(output, 'utf8').trim().split('\n').map(line => line.split('='));
  assert.equal(new Set(lines.map(([key]) => key)).size, lines.length);
  return { ...Object.fromEntries(lines), summary: readFileSync(summary, 'utf8') };
}

function scope(t, event, inputs = {}, prCases = '') {
  const dir = temp(t);
  const files = { GITHUB_OUTPUT: join(dir, 'output'), GITHUB_STEP_SUMMARY: join(dir, 'summary') };
  for (const file of Object.values(files)) writeFileSync(file, '');
  const values = event === 'workflow_dispatch'
    ? { ...Object.fromEntries(Object.entries(workflow.on.workflow_dispatch.inputs).map(([name, { default: value }]) => [name, value])), ...inputs }
    : {};
  const github = { event_name: event, event: {} };
  const environment = step => Object.fromEntries(Object.entries(step.env).map(([name, value]) => {
    const expression = /^\$\{\{(.+)\}\}$/.exec(value);
    if (expression === null) return [name, value];
    return [name, /^ (?:github\.event_name|inputs\.\w+) $/.test(expression[1]) ? String(evaluate(expression[1], github, { inputs: values }) ?? '') : ''];
  }));
  for (const id of event === 'pull_request' ? ['scope'] : ['decide', 'scope']) {
    const step = jobs.gate.steps.find(item => item.id === id);
    execFileSync('bash', ['-c', 'gh() { return 1; }\n' + step.run], { stdio: ['ignore', 'pipe', 'ignore'], env: { ...environment(step), PR_CASES: prCases, PATH: process.env.PATH, ...files } });
  }
  const outputs = Object.fromEntries(readFileSync(files.GITHUB_OUTPUT, 'utf8').trim().split('\n').map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
  const names = list => JSON.parse(list).map(({ surface, shard, shards }) => `${surface} ${shard}/${shards}`);
  return { ...outputs, windows: names(outputs.windows), macos_jobs: names(outputs.macos_jobs) };
}

const ALL_SURFACES = 'tui acp desktop web';
const ALL_WINDOWS = ['tui 1/1', 'acp 1/1', ...['desktop', 'web'].flatMap(surface => [1, 2, 3, 4].map(shard => `${surface} ${shard}/4`))];

await test('a manual run takes the user scenarios on Linux unless its inputs ask for more or for less', t => {
  const file = 'scenarios/turn/stop-running-command.spec.ts';
  for (const [name, [inputs, expected]] of Object.entries({
    'no inputs': [{}, { linux: ALL_SURFACES, windows: [], self_tests: 'false', extras: 'false', filter: '' }],
    'one surface': [{ surface: 'web' }, { linux: 'web', windows: [], self_tests: 'false', extras: 'false' }],
    'Windows only': [{ system: 'windows' }, { linux: '', windows: ALL_WINDOWS, self_tests: 'false' }],
    'one surface on both': [{ surface: 'tui', system: 'both' }, { linux: 'tui', windows: ['tui 1/1'] }],
    everything: [{ system: 'both', full: true }, { linux: ALL_SURFACES, windows: ALL_WINDOWS, self_tests: 'true', extras: 'true' }],
    'one surface with its self-tests': [{ surface: 'acp', full: true }, { linux: 'acp', self_tests: 'true', extras: 'false' }],
    'chosen cases': [{ cases: ` ${file}  self-test/send.spec.ts:12 `, system: 'both' }, {
      linux: ALL_SURFACES, windows: ['tui 1/1', 'acp 1/1', 'desktop 1/1', 'web 1/1'], self_tests: 'true', extras: 'false',
      cases: `${file} self-test/send.spec.ts:12`, filter: `--pass-with-no-tests ${file} self-test/send.spec.ts:12`,
    }],
    'one surface on macOS': [{ surface: 'web', macos: true }, { macos: 'true', macos_jobs: ['web 1/2', 'web 2/2'] }],
    'the nightly checks': [{ notify: true, surface: 'web', cases: file }, { linux: ALL_SURFACES, windows: ALL_WINDOWS, self_tests: 'true', extras: 'true', filter: '' }],
  })) {
    const actual = scope(t, 'workflow_dispatch', inputs);
    for (const [key, value] of Object.entries(expected)) assert.deepEqual(actual[key], value, `${name}: ${key}`);
  }
  for (const event of ['schedule', 'push']) {
    const { linux, windows, extras, filter } = scope(t, event);
    assert.deepEqual([linux, windows, extras, filter], [ALL_SURFACES, ALL_WINDOWS, String(event === 'schedule'), ''], event);
  }
  for (const cases of ['$(id)', 'a.spec.ts;id', '--grep=x', "a'b", '*']) assert.throws(() => scope(t, 'workflow_dispatch', { cases }), cases);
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
  function starts(event, { build = 'success', windows = '[{}]', inputs, ...changed } = {}) {
    const needs = { gate: { result: 'success', outputs: { windows } }, build: { result: build } };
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
    ['a push to main', neither, 'push'],
    ['a red manual run', neither, 'workflow_dispatch', { tui: 'failure' }],
    ['a manual run on Windows only', afterLinux, 'workflow_dispatch', leftOut],
    ['a manual run on Linux only', neither, 'workflow_dispatch', { windows: '[]' }],
    ['a green night', atOnce, 'schedule'],
    ['a red night', atOnce, 'schedule', { acp: 'failure' }],
    ['a red manual run of the nightly checks', atOnce, 'workflow_dispatch', { acp: 'failure', inputs: { notify: true } }],
    ['a night without a build', neither, 'schedule', { build: 'failure' }],
  ]) assert.deepEqual(starts(...run), expected, name);
});

const SMOKE = jobs.gate.steps.find(step => step.id === 'decide').env.SMOKE_CASES.split(' ');

await test('a pull request runs only the cases its files can break, and its label runs everything', t => {
  const scenario = 'scenarios/turn/steer-queue-stop-and-continue.spec.ts';
  const selfTest = 'self-test/send.spec.ts';
  const inSuite = file => `tests/e2e/${file}`;
  const documents = [
    'tests/e2e/README.md', 'tests/e2e/AGENTS.md', 'tests/e2e/scenarios/turn/README.md', 'tests/e2e/scenarios/cache/catalog.yaml',
    'tests/e2e/feature-map/scenarios.json', 'tests/e2e/feature-map/features/engine.json',
  ];
  const many = Array.from({ length: 21 }, (_, index) => inSuite(`scenarios/turn/case-${index}.spec.ts`));
  const nothing = ['false', 'true', undefined];
  const chosen = (...cases) => ['true', String(cases.includes(selfTest)), cases.toSorted((a, b) => (a < b ? -1 : 1)).join(' ')];
  for (const [name, files, expected] of [
    ['product and documents', ['packages/kap-server/src/index.ts', ...documents], nothing],
    ['a scenario with its documents', [inSuite(scenario), ...documents], chosen(scenario)],
    ['a deleted scenario', [{ filename: inSuite(scenario), status: 'removed' }, ...documents], nothing],
    ['a renamed scenario', [{ filename: inSuite(scenario), status: 'renamed', previous_filename: inSuite('scenarios/turn/old.spec.ts') }], chosen(scenario)],
    ['twenty scenarios', many.slice(1), chosen(...many.slice(1).map(file => file.slice('tests/e2e/'.length)))],
    ['more scenarios than one shard should take', many, ['true', 'false', undefined]],
    ['as many files with a self-test', [...many, inSuite(selfTest)], ['true', 'true', undefined]],
    ['a driver with documents', [...documents, 'tests/e2e/surfaces/web.ts'], chosen(...SMOKE)],
    ['a driver and its own check', ['tests/e2e/surfaces/tui.ts', 'tests/e2e/surfaces/tui-pty.spec.ts'], chosen('surfaces/tui-pty.spec.ts', ...SMOKE)],
    ['a scenario and a self-test', [inSuite(scenario), inSuite(selfTest)], chosen(scenario, selfTest, ...SMOKE)],
    ['a deleted self-test', [{ filename: inSuite(selfTest), status: 'removed' }], chosen(...SMOKE)],
    ['a file moved from the drivers to the scenarios', [{ filename: inSuite(scenario), status: 'renamed', previous_filename: 'tests/e2e/support/helper.ts' }], chosen(scenario, ...SMOKE)],
    ['a scenario that is already in the smoke set, and testkit', [inSuite(SMOKE[0]), 'packages/testkit/src/model/index.ts'], chosen(...SMOKE)],
    ['the configuration', ['tests/e2e/playwright.config.ts'], chosen(...SMOKE)],
    ['another Markdown file', ['tests/e2e/support/fixture.md'], chosen(...SMOKE)],
    ['another data file', ['tests/e2e/support/fixture.yaml'], chosen(...SMOKE)],
  ]) {
    const { run, self_tests: selfTests, cases } = pullRequestGate(t, files);
    assert.deepEqual([run, selfTests, cases], expected, name);
  }
  for (const files of [[inSuite(scenario)], documents]) {
    const { run, self_tests: selfTests, cases } = pullRequestGate(t, files, { HAS_LABEL: 'true' });
    assert.deepEqual([run, selfTests, cases], ['true', 'true', undefined]);
  }
  const { summary } = pullRequestGate(t, [inSuite(scenario)]);
  assert.match(summary, /只改了场景.*`e2e` 标签/);
  assert.ok(summary.includes(`- \`${scenario}\``));
});

await test('the cases a pull request chooses take one shard for each surface, and a path that is more than a path stops the run', t => {
  const cases = SMOKE.join(' ');
  const actual = scope(t, 'pull_request', {}, cases);
  assert.deepEqual([actual.linux, actual.cases, actual.filter, actual.extras], [ALL_SURFACES, cases, `--pass-with-no-tests ${cases}`, 'false']);
  assert.deepEqual(actual.windows, ['tui 1/1', 'acp 1/1', 'desktop 1/1', 'web 1/1']);
  const labelled = scope(t, 'pull_request');
  assert.deepEqual([labelled.linux, labelled.cases, labelled.windows], [ALL_SURFACES, '', ALL_WINDOWS]);
  for (const name of ['scenarios/$(id).spec.ts', 'scenarios/a;id.spec.ts', '--grep=x']) assert.throws(() => scope(t, 'pull_request', {}, name), name);
  assert.equal(jobs.gate.steps.find(step => step.id === 'scope').env.PR_CASES, '${{ steps.decide.outputs.cases }}');
});

await test('every smoke case exists', () => {
  assert.ok(SMOKE.length > 0);
  for (const file of SMOKE) assert.ok(existsSync(new URL(`../../tests/e2e/${file}`, import.meta.url)), file);
});

await test('a run of chosen cases expects only those cases, from the reports its jobs upload', () => {
  const reports = reportPlan({ macos: false, chosen: true });
  assert.deepEqual(reports.map(({ source }) => source), [
    'e2e-results-tui', 'e2e-results-tui-kitty', 'e2e-results-tui-regular', 'e2e-results-tui-dom', 'e2e-results-acp', 'e2e-results-desktop-1', 'e2e-results-web-1',
    'e2e-results-windows-tui', 'e2e-results-windows-acp', 'e2e-results-windows-desktop', 'e2e-results-windows-web',
  ]);
  assert.ok(reports.every(({ shard }) => shard === null));
  for (const name of ['desktop', 'web']) assert.equal(jobs[name].steps.find(step => step.id === 'suite').env.E2E_PROGRESS_SOURCE, `e2e-results-${name}-\${{ matrix.shard }}`);

  const entry = (file, project) => ({ file, title: 'works', kind: 'scenario', platforms: {}, projects: [{ project, runs: true }] });
  const catalog = {
    runId: '42', commit: 'head', chosen: ['scenarios/a.spec.ts'], cases: [entry('scenarios/a.spec.ts', 'acp'), entry('scenarios/b.spec.ts', 'acp')],
    reports: [{ source: 'e2e-results-acp', platform: 'linux', projects: ['acp'], shard: null }, { source: 'e2e-results-tui', platform: 'linux', projects: ['tui'], shard: null }],
  };
  const report = (source, cases) => ({ source, runId: '42', attempt: 1, shardSource: source, commit: 'head', platform: 'linux', repeatEach: 1, status: 'passed', errors: [], failures: [], shard: null, cases });
  const audit = checked => checkExecution({ run: { id: '42', attempt: 1, sha: 'head' }, results: [report('e2e-results-acp', checked), report('e2e-results-tui', [])] }, catalog);
  const ran = file => ({ file, title: 'works', projectName: 'acp', status: 'passed', repeat: 0 });
  const complete = audit([ran('scenarios/a.spec.ts')]);
  assert.deepEqual([complete.complete, complete.groups.scenario.expected, complete.problems], [true, 1, []]);
  assert.equal(audit([]).complete, false);
  assert.equal(audit([ran('scenarios/a.spec.ts'), ran('scenarios/b.spec.ts')]).complete, false);
  assert.match(expectedCases({ ...catalog, chosen: ['scenarios/none.spec.ts'] }).problems.join(), /都不适用/);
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
    assert.ok(steps.every(step => (step.env?.E2E_SCENARIOS_ONLY ?? flag) === flag), name);
  }
  const linux = options => reportPlan(options).filter(report => report.platform === 'linux');
  const projects = plan => new Set(plan.flatMap(report => report.projects));
  assert.deepEqual(projects(linux({ selfTests: false })), projects(linux()));
  const windows = options => reportPlan(options).filter(report => report.platform === 'win32');
  assert.deepEqual(windows({ selfTests: false }), windows());
  const names = (plan, surface) => plan.flatMap(({ push }) => (push.name.startsWith(surface) ? [push.name] : []));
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
  function read(report, download = 'success', upstreamFailed = false, windows = 'success') {
    const summary = join(dir, 'summary');
    writeFileSync(summary, '');
    const path = join(reportDir, 'e2e-results.json');
    if (report === undefined) rmSync(path, { force: true });
    else writeFileSync(path, JSON.stringify(report));
    execFileSync('bash', ['-c', command], {
      cwd: new URL('../../', import.meta.url),
      env: { ...process.env, RUNNER_TEMP: dir, GITHUB_STEP_SUMMARY: summary, RESULTS_DOWNLOAD: download, UPSTREAM_FAILED: String(upstreamFailed), WINDOWS_RESULT: windows,
        GITHUB_RUN_ID: '42', GITHUB_RUN_ATTEMPT: '1', E2E_COMMIT: 'head' },
    });
    return readFileSync(summary, 'utf8');
  }
  assert.match(read(result), /应跑和实跑数量未知/);
  writeFileSync(join(catalogDir, 'catalog.json'), JSON.stringify(catalog));
  assert.match(read(result), /全部通过[\s\S]*适用 2 项，已核实结束 2 项/);
  assert.match(jobs['pr-summary'].steps.at(-1).env.UPSTREAM_FAILED, /needs\.\*\.result/);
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
  assert.doesNotMatch(red, /private details/);
  assert.match(read(), /缺报 1 片[\s\S]*e2e-results-acp/);
  assert.match(read({}), /无法读取 1 份/);
  assert.match(read({ ...result, cases: cases.map(c => ({ ...c, status: 'skipped' })) }), /证据不足[\s\S]*意外跳过 2 项/);
  assert.match(read(result, 'failure'), /证据不足[\s\S]*下载失败/);
  for (const change of [{ attempt: 2 }, { commit: 'old' }, { runId: '41' }, { shardSource: 'other' }]) {
    assert.match(read({ ...result, ...change }), /证据不足[\s\S]*已核实结束 0 项/);
  }
});
