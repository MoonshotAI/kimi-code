import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { notify } from '../e2e-nightly-notify.mjs';

const fromE2E = createRequire(new URL('../../tests/e2e/package.json', import.meta.url));
const source = 'e2e-results-acp';
const run = {
  id: 61, run_attempt: 2, event: 'schedule', head_branch: 'main', head_sha: 'b'.repeat(40),
  created_at: '2026-12-15T20:07:00Z', html_url: 'https://example.org/run/61',
};
const catalog = {
  commit: run.head_sha, runId: String(run.id),
  reports: [{ source, platform: process.platform, projects: ['acp'], shard: null }],
  cases: ['first', 'broken', 'started', 'last'].map(title => ({
    file: 'scenarios/example.spec.cjs', title, kind: 'scenario',
    platforms: {}, projects: [{ project: 'acp', runs: true }],
  })),
};

await test('actual Playwright results, interrupted progress and a stale artifact stay distinct through notify', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-evidence-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const resultsDir = join(dir, 'reports');
  mkdirSync(join(resultsDir, source), { recursive: true });
  mkdirSync(join(dir, 'scenarios'));
  const reporters = ['../../tests/e2e/support/run-summary.ts', './shard-progress.mjs']
    .map(path => [fileURLToPath(new URL(path, import.meta.url))]);
  const config = { reporter: reporters, workers: 1, projects: [{ name: 'acp' }] };
  writeFileSync(join(dir, 'playwright.config.cjs'), `module.exports = ${JSON.stringify(config)};`);
  writeFileSync(join(dir, 'scenarios/example.spec.cjs'), `
    const { test } = require(${JSON.stringify(fromE2E.resolve('@playwright/test'))});
    test('first', async () => {});
    test('broken', async () => { throw new Error('private fixture detail'); });
    test('started', async () => {});
    test('last', async () => {});
  `);
  const child = spawnSync(process.execPath, [fromE2E.resolve('@playwright/test/cli'), 'test'], {
    cwd: dir, encoding: 'utf8', timeout: 30000,
    env: {
      ...process.env, GITHUB_STEP_SUMMARY: '', GITHUB_RUN_ID: String(run.id), GITHUB_RUN_ATTEMPT: '2',
      E2E_PROGRESS_SOURCE: source, E2E_COMMIT: run.head_sha, E2E_RESULTS_FILE: join(resultsDir, source, 'e2e-results.json'),
    },
  });
  assert.equal(child.status, 1, child.stderr);
  const log = child.stdout.split('\n').filter(line => line.startsWith('E2E_SHARD_V1 '));
  assert.doesNotMatch(log.join(''), /private fixture detail|example.spec|broken/);
  const cut = log.map((line, i) => line.includes('"started":') ? i : -1).filter(i => i >= 0)[2];
  assert.ok(cut > 0, child.stdout + child.stderr);
  async function check(attempt, conclusion) {
    let saved;
    await notify({
      runId: String(run.id), resultsDir, catalog, write: value => { saved = value; }, post: async () => {},
      github: {
        run: async () => ({ ...run, run_attempt: attempt }),
        jobs: async () => [{ name: 'ACP (optional)', id: 2, status: 'completed', conclusion }],
        recentRuns: async () => [],
        jobLog: async () => log.slice(0, cut + 1).join('\n'),
      },
    });
    return saved.scorecard;
  }
  const first = await check(2, 'failure');
  assert.equal(first.execution.complete, true);
  assert.equal(first.execution.groups.scenario.failed, 1);
  const stale = await check(3, 'success');
  assert.equal(stale.execution.complete, false);
  assert.equal(stale.execution.groups.scenario.ran, 0);
  rmSync(resultsDir, { recursive: true });
  const cancelled = await check(2, 'cancelled');
  const [progress] = cancelled.interruptedShards;
  assert.deepEqual(progress.cases.map(c => c.status), ['passed', 'failed', 'unfinished', 'unconfirmed']);
  assert.equal(cancelled.execution.complete, false);
  assert.equal(cancelled.execution.groups.scenario.ran, 0);
  assert.ok(!cancelled.metrics.some(m => m.name === 'e2e.cases.pass_rate'));
});
