import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { failureCard, readResults } from './e2e-nightly-notify.mjs';
import { crossNight, nightIndex, resultPart, statusOn } from './nightly-history.mjs';
import { nightlyResults, RESULTS_FILE, RESULTS_SUITE, runEnvironment } from './vitest-nightly-results.mjs';

const REPORTER = fileURLToPath(new URL('./vitest-nightly-results.mjs', import.meta.url));
const VITEST = join(dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');

const FIXTURE = {
  'vitest.config.mjs': "export default { test: { globals: true, name: 'fixture' } };\n",
  'cases.test.mjs': [
    "test('passes', () => {});",
    "describe('group', () => { test('fails', () => { expect(1).toBe(2); }); });",
    "describe('hooked', () => { beforeAll(() => { throw new Error('setup broke'); }); test('never runs', () => {}); });",
    "test('leaks', () => { Promise.reject(new Error('stray rejection')); });",
    '',
  ].join('\n'),
  'broken.test.mjs': "throw new Error('import broke');\n",
};

const run = {
  head_branch: 'main',
  head_sha: 'd5263af02c0ffee0123456789abcdef012345678',
  event: 'schedule',
  html_url: 'https://github.com/example/repo/actions/runs/42',
  created_at: '2026-12-07T19:07:29Z',
  repository: { html_url: 'https://github.com/example/repo' },
};

function vitestRun(args, env = {}, fixture = FIXTURE) {
  const root = mkdtempSync(join(tmpdir(), 'vitest-nightly-results-'));
  try {
    for (const [name, content] of Object.entries(fixture)) writeFileSync(join(root, name), content);
    const results = join(root, 'results', 'windows-1.json');
    const child = spawnSync(process.execPath, [VITEST, 'run', '--root', root, '--config', join(root, 'vitest.config.mjs'), `--reporter=${REPORTER}`, ...args], {
      env: { ...process.env, [RESULTS_FILE]: results, ...env },
      encoding: 'utf8',
    });
    assert.equal(child.status, 1, child.stdout + child.stderr);
    return { written: JSON.parse(readFileSync(results, 'utf8')), read: readResults(dirname(results)) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

await test('writes the failed cases, hook and import errors and unhandled errors of a real Vitest run in the shape the Feishu card reads', () => {
  const { written, read } = vitestRun([]);
  assert.deepEqual(written, {
    schema: 2,
    suite: 'unit',
    platform: process.platform,
    shard: null,
    status: 'failed',
    environment: runEnvironment(),
    errors: ['fixture broken.test.mjs：Error: import broke', 'fixture cases.test.mjs > hooked：Error: setup broke', '用例以外的未处理错误：Error: stray rejection'],
    failures: [{ project: 'fixture', file: 'cases.test.mjs', title: 'cases.test.mjs > group > fails', status: 'failed', note: 'AssertionError: expected 1 to be 2 // Object.is equality' }],
    files: [
      { project: 'fixture', file: 'broken.test.mjs', passed: 0, failed: 0, skipped: 0 },
      { project: 'fixture', file: 'cases.test.mjs', passed: 2, failed: 1, skipped: 1 },
    ],
  });
  assert.deepEqual(read, [written]);
  const card = JSON.stringify(failureCard({ run, jobs: [], results: read }));
  assert.match(card, /【单元测试】/);
  assert.match(card, /cases\.test\.mjs > group > fails：AssertionError: expected 1 to be 2/);
  assert.match(card, /用例以外的未处理错误：Error: stray rejection/);
});

await test('records the shard of a split run', () => {
  assert.deepEqual(vitestRun(['--shard=2/2']).written.shard, { current: 2, total: 2 });
});

await test('records a run of one shard as not split, and an interrupted run as an error', () => {
  const environment = { node: 'v24.16.0', arch: 'x64', image: 'win25 20251201.1' };
  const results = nightlyResults({ modules: [], unhandledErrors: [], reason: 'interrupted', shard: { index: 1, count: 1 }, platform: 'win32', environment });
  assert.deepEqual(results, { schema: 2, suite: 'unit', platform: 'win32', shard: null, status: 'failed', environment, errors: ['运行被中断，有些用例可能没跑'], failures: [], files: [] });
});

await test('names the suite the job sets, so the card puts the performance tests apart from the unit tests, and refuses a suite it does not know', () => {
  assert.equal(vitestRun([], { [RESULTS_SUITE]: 'perf' }).written.suite, 'perf');
  const environment = { node: 'v24.16.0', arch: 'x64', image: null };
  const results = nightlyResults({ modules: [], unhandledErrors: [], reason: 'passed', shard: undefined, suite: 'perf', platform: 'linux', environment });
  assert.equal(resultPart(results), 'perf');
  assert.throws(() => nightlyResults({ modules: [], unhandledErrors: [], reason: 'passed', shard: undefined, suite: 'perff', platform: 'linux', environment }), /NIGHTLY_RESULTS_SUITE must be one of unit, perf, not perff/);
});

await test('names the runner image only when GitHub sets both of its variables, and the Node version and architecture always', () => {
  assert.deepEqual(runEnvironment({ ImageOS: 'ubuntu24', ImageVersion: '20251201.1' }), { node: process.version, arch: process.arch, image: 'ubuntu24 20251201.1' });
  assert.deepEqual(runEnvironment({}), { node: process.version, arch: process.arch, image: null });
});

await test('the reporter counts explicit missing dependency pairs without storing free-form console text', async () => {
  const { default: Reporter } = await import('./vitest-nightly-results.mjs');
  const reporter = new Reporter();
  const warning = '[createInstance] eventDispatcher depends on logService which is NOT registered.';
  reporter.onUserConsoleLog({ type: 'stderr', content: `${warning}\nexample ${warning}\n${warning}\n` });
  reporter.onUserConsoleLog({ type: 'stdout', content: warning });
  assert.deepEqual([...reporter.missingServices], [['eventDispatcher → logService', 2]]);
});

await test('attributes missing services to the owning Vitest file without retaining unrelated stderr', () => {
  const { written } = vitestRun([], {}, {
    ...FIXTURE,
    'services.test.mjs': "test('owner', () => { console.error('[createInstance] reader depends on logger which is NOT registered.'); console.error('private marker'); });",
  });
  const owner = written.files.find(file => file.file === 'services.test.mjs');
  assert.deepEqual(owner.missingServices, ['reader → logger']);
  assert.equal(written.files.filter(file => file.missingServices).length, 1);
  assert.deepEqual(written.missingServices, { 'reader → logger': 1 });
  assert.doesNotMatch(JSON.stringify(written), /private marker/);
});

const CI_REPORTER = fileURLToPath(new URL('./vitest-ci-evidence.mjs', import.meta.url));

function runWithBothReporters(t, { signal = null, cases = ["test('private-title', () => {})"], setup = '', args = [] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'vitest-exit-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = join(root, 'vitest.config.mjs');
  writeFileSync(config, "export default { test: { globals: true, name: 'fixture', globalSetup: './setup.mjs' } };");
  writeFileSync(join(root, 'setup.mjs'), `export default async function setup() { ${setup} }`);
  cases.forEach((body, i) => writeFileSync(join(root, `case-${i}.test.mjs`), body));
  const ci = join(root, 'ci.json');
  const nightly = join(root, 'nightly', 'result.json');
  mkdirSync(dirname(nightly));
  writeFileSync(nightly, JSON.stringify(nightlyResults({ modules: [], unhandledErrors: [], reason: 'passed' })));
  const child = spawnSync(process.execPath, [VITEST, 'run', '--root', root, '--config', config,
    `--reporter=${REPORTER}`, `--reporter=${CI_REPORTER}`, ...args], {
    env: { ...process.env, [RESULTS_FILE]: nightly, [RESULTS_SUITE]: 'unit', CI_TEST_EVIDENCE: ci, GITHUB_RUN_ID: '42', GITHUB_RUN_ATTEMPT: '1' },
    encoding: 'utf8', timeout: 30000,
  });
  assert.equal(child.signal, signal, child.stderr);
  const raw = readFileSync(ci, 'utf8');
  assert.doesNotMatch(raw, /private-title|private-error/);
  const [report] = readResults(dirname(nightly));
  const { results, samples } = JSON.parse(raw);
  assert.ok(samples.length > 0);
  return { exit: child.status, results, report };
}

for (const args of [[], ['--passWithNoTests']]) {
  await test(`global setup failure reaches both reports even without any case (${args[0] ?? 'strict'})`, t => {
    const { exit, results, report } = runWithBothReporters(t, { setup: "throw new Error('private-error')", args });
    assert.equal(exit, 1);
    assert.equal(report.status, 'failed');
    assert.equal(report.failures.length, 0);
    assert.equal(report.files.length, 0);
    assert.match(report.errors.join(' '), /Vitest/);
    assert.match(JSON.stringify(failureCard({ run, jobs: [], results: [report] })), /用例以外的错误/);
    assert.equal(results.reason, 'failed');
    assert.equal(results.exitCode, exit);
    assert.equal(results.counts.discovered, 1);
    assert.equal(results.counts.files, 0);
    assert.deepEqual(results.passed, []);
    assert.deepEqual(results.failed, []);
  });
}

await test('a nonzero exit after the run callback keeps a passed case but fails the process', t => {
  const { exit, results, report } = runWithBothReporters(t, { setup: 'return () => { process.exitCode = 7; }' });
  assert.equal(exit, 7);
  assert.equal(report.status, 'failed');
  assert.equal(report.files[0].passed, 1);
  assert.deepEqual(report.failures, []);
  assert.match(report.errors.join(' '), /退出码 7/);
  assert.equal(results.vitestReason, 'passed');
  assert.equal(results.exitCode, 7);
  assert.equal(results.reason, 'failed');
  assert.equal(results.passed.length, 1);
  assert.equal(results.failed.length, 0);
});

await test('a rejected promise outside the assertion is a run failure, not a failed case', t => {
  const { exit, results, report } = runWithBothReporters(t, {
    cases: ["test('private-title', () => { void Promise.reject(new Error('private-error')); })"],
  });
  assert.equal(exit, 1);
  assert.equal(results.reason, 'failed');
  assert.equal(results.unhandled, 1);
  assert.equal(results.passed.length, 1);
  assert.equal(report.status, 'failed');
  assert.equal(report.errors.length, 1);
  assert.equal(report.failures.length, 0);
});

await test('permitted empty selection, skipped tests and duplicate titles have different counts', t => {
  const empty = runWithBothReporters(t, { cases: [], args: ['--passWithNoTests'] });
  const skipped = runWithBothReporters(t, { cases: ["test.skip('private-title', () => {}); test.todo('later');"] });
  const repeated = runWithBothReporters(t, { cases: ["test.each([1, 2])('private-title', () => {});"] });
  for (const { results, report, exit } of [empty, skipped, repeated]) {
    assert.equal(exit, 0);
    assert.equal(results.exitCode, 0);
    assert.equal(results.reason, 'passed');
    assert.equal(report.status, 'passed');
    assert.deepEqual(results.passed, []);
    assert.deepEqual(results.failed, []);
  }
  assert.equal(empty.results.counts.discovered, 0);
  assert.equal(empty.results.counts.files, 0);
  assert.equal(skipped.results.counts.files, 1);
  assert.equal(skipped.results.counts.skipped, 2);
  assert.equal(repeated.results.counts.passed, 2);
  assert.equal(repeated.results.ambiguous, 1);
});

await test('a real split suite counts only files returned on this shard', t => {
  const { exit, results, report } = runWithBothReporters(t, {
    cases: Array(4).fill("test('private-title', () => {})"), args: ['--shard=2/2'],
  });
  assert.equal(exit, 0);
  assert.equal(results.reason, 'passed');
  assert.equal(results.counts.discovered, 4);
  assert.equal(results.counts.files, 2);
  assert.equal(results.passed.length, 2);
  assert.equal(report.status, 'passed');
  assert.equal(report.files.length, 2);
  assert.deepEqual(report.shard, { current: 2, total: 2 });
});

await test('an empty selection without the opt-in remains a process failure', t => {
  const { exit, results, report } = runWithBothReporters(t, { cases: [] });
  assert.equal(exit, 1);
  assert.equal(results.reason, 'failed');
  assert.equal(results.counts.discovered, 0);
  assert.equal(report.status, 'failed');
  assert.equal(report.errors.length, 1);
  assert.deepEqual(report.failures, []);
});

await test('a kill after the callback never publishes a successful run', { skip: process.platform === 'win32' }, t => {
  const { results, report } = runWithBothReporters(t, {
    setup: "return () => process.kill(process.pid, 'SIGKILL')", signal: 'SIGKILL',
  });
  assert.equal(results, undefined);
  assert.equal(report.files[0].passed, 1);
  assert.equal(report.status, 'failed');
  assert.match(report.errors.join(' '), /退出状态/);
  assert.equal(report.failures.length, 0);
});

await test('a process that dies during setup cannot leave an old successful nightly report behind', { skip: process.platform === 'win32' }, t => {
  const { results, report } = runWithBothReporters(t, {
    setup: "process.kill(process.pid, 'SIGKILL')", signal: 'SIGKILL',
  });
  assert.equal(results, undefined);
  assert.equal(report.status, 'failed');
  assert.match(report.errors.join(' '), /退出状态/);
  assert.deepEqual(report.files, []);
});

await test('nightly history identifies only the exact completed case, including in a mixed file', t => {
  const { exit, report, results } = runWithBothReporters(t, {
    cases: [
      "describe('group', () => { test('private-title', () => {}); test.skip('sibling', () => {}); });",
      "test('private-title', () => {})",
    ],
  });
  assert.equal(exit, 0);
  assert.doesNotMatch(JSON.stringify(report), /private-title|sibling/);
  const index = nightIndex({ results: [report] });
  const status = (i, name) => {
    const { project, file } = report.files[i];
    return statusOn(index, report, { project, file, title: file + ' > ' + name });
  };
  assert.equal(status(0, 'group > private-title'), 'passed');
  assert.equal(status(0, 'group > sibling'), 'absent');
  assert.equal(status(1, 'renamed'), 'absent');
  assert.equal(status(1, 'private-title'), 'passed');
  assert.deepEqual(report.files.flatMap(file => file.passedIds).toSorted(), results.passed.toSorted());
});

await test('an ambiguous title cannot establish a streak even if one of its cases failed', t => {
  const { exit, report, results } = runWithBothReporters(t, {
    cases: ["test.each([1, 2])('same', n => { expect(n).toBe(1); }); test('unique', () => {});"],
  });
  assert.equal(exit, 1);
  assert.equal(report.status, 'failed');
  assert.equal(report.failures.length, 1);
  assert.equal(results.ambiguous, 1);
  const index = nightIndex({ results: [report] });
  const [failure] = report.failures;
  assert.equal(statusOn(index, report, failure), 'unknown');
  assert.equal(crossNight([index], report, failure), undefined);
  assert.deepEqual(report.files[0].passedIds, results.passed);
  assert.equal(statusOn(index, report, { ...failure, title: failure.file + ' > unique' }), 'passed');
});
