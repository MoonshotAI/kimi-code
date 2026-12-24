import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatReport, pickCiRun, pickMainRuns } from './pr-failures.mjs';

const CI = '.github/workflows/ci.yml';
const sha = 'a'.repeat(40);
const ciRun = (id, extra = {}) => ({
  id, path: CI, head_sha: sha, status: 'completed', conclusion: 'failure', run_attempt: 1,
  html_url: `https://github.com/MoonshotAI/kimi-code/actions/runs/${id}`, ...extra,
});
const row = (title, extra = {}) => ({
  title, message: 'AssertionError: expected 1 to be 2', jobId: 20, job: 'test (2)', ...extra,
});

await test('pickCiRun takes the newest CI run of the PR head commit', () => {
  const runs = [
    ciRun(11),
    ciRun(13, { path: '.github/workflows/e2e.yml' }),
    ciRun(14, { head_sha: 'b'.repeat(40) }),
    ciRun(12),
  ];
  assert.equal(pickCiRun(runs, sha).id, 12);
});

await test('pickMainRuns keeps completed failing CI runs, newest first, up to the limit', () => {
  const runs = [
    ciRun(21),
    ciRun(22, { conclusion: 'success' }),
    ciRun(23, { status: 'in_progress', conclusion: null }),
    ciRun(24, { path: '.github/workflows/e2e.yml' }),
    ciRun(25),
    ciRun(26),
  ];
  assert.deepEqual(pickMainRuns(runs, 2).map(run => run.id), [26, 25]);
});

await test('formatReport lists each failing shard with its cases and marks the ones main also fails', () => {
  const shared = row('[app] a.test.ts > suite > shared failure', { message: '\x1b[31mAssertionError: main breaks too\x1b[39m' });
  const own = row('[app] b.test.ts > suite > own failure', { jobId: 30, job: 'test (3)' });
  const report = formatReport({
    pr: { number: 6994 },
    run: ciRun(100),
    rows: [shared, own],
    mainRows: [row(shared.title, { message: 'AssertionError: main breaks too', jobId: 99, job: 'test (1)' })],
  });
  assert.match(report, /PR #6994 · CI run 100（第 1 次尝试）/);
  assert.match(report, /2 个失败分片，2 条失败用例/);
  assert.match(report, /1 条在 main 上也失败，1 条仅本 PR 出现/);
  assert.match(report, /test \(2\) {2}https:\/\/github\.com\/MoonshotAI\/kimi-code\/actions\/runs\/100\/job\/20/);
  assert.match(report, /1\. \[app\] a\.test\.ts > suite > shared failure {2}\[main 也失败\]\n {5}AssertionError: main breaks too/);
  assert.match(report, /1\. \[app\] b\.test\.ts > suite > own failure {2}\[仅本 PR\]/);
});

await test('formatReport reports a running CI run and a shard that failed without case annotations', () => {
  assert.match(
    formatReport({ pr: { number: 1 }, run: ciRun(100, { status: 'in_progress' }), rows: [] }),
    /CI 还在运行中（in_progress）/,
  );
  const crashed = formatReport({
    pr: { number: 1 },
    run: ciRun(100),
    rows: [row(null, { message: null })],
  });
  assert.match(crashed, /1 个失败分片，0 条失败用例/);
  assert.match(crashed, /无失败注解，可能是进程崩溃或超时/);
});
