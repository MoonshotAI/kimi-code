import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { failureCard, readResults } from './e2e-nightly-notify.mjs';
import { resultPart } from './nightly-history.mjs';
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
