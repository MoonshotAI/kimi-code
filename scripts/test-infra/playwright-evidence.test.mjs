import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { notify } from '../e2e-nightly-notify.mjs';
import { scorecardMarkdown } from '../nightly-scorecard.mjs';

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

function playwrightProject(t, body, { reportsAfterStop = false, ...options } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-evidence-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const resultsDir = join(dir, 'reports');
  mkdirSync(join(resultsDir, source), { recursive: true });
  mkdirSync(join(dir, 'scenarios'));
  const reporters = ['../../tests/e2e/support/run-summary.ts', './shard-progress.mjs']
    .map(path => [fileURLToPath(new URL(path, import.meta.url))]);
  const earlierReporter = join(dir, 'earlier-reporter.cjs');
  writeFileSync(earlierReporter, `module.exports = class {
    stopped = Promise.withResolvers();
    onTestEnd(_, { status }) { if (status === 'interrupted') this.stopped.resolve(); }
    async onEnd() { if (${reportsAfterStop}) await this.stopped.promise; }
  };`);
  const config = { reporter: [[earlierReporter], ...reporters], workers: 1, projects: [{ name: 'acp' }], ...options };
  writeFileSync(join(dir, 'playwright.config.cjs'), `module.exports = ${JSON.stringify(config)};`);
  writeFileSync(join(dir, 'scenarios/example.spec.cjs'), `const { test } = require(${JSON.stringify(fromE2E.resolve('@playwright/test'))});\n${body}`);
  const child = spawnSync(process.execPath, [fromE2E.resolve('@playwright/test/cli'), 'test'], {
    cwd: dir, encoding: 'utf8', timeout: 30000,
    env: {
      ...process.env, GITHUB_STEP_SUMMARY: '', GITHUB_RUN_ID: String(run.id), GITHUB_RUN_ATTEMPT: '2',
      E2E_PROGRESS_SOURCE: source, E2E_COMMIT: run.head_sha, E2E_RESULTS_FILE: join(resultsDir, source, 'e2e-results.json'),
    },
  });
  return { child, resultsDir };
}

await test('actual Playwright results, interrupted progress and a stale artifact stay distinct through notify', async t => {
  const { child, resultsDir } = playwrightProject(t, `
    test('first', async () => {});
    test('broken', async () => { throw new Error('private fixture detail'); });
    test('started', async () => {});
    test('last', async () => {});
  `);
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

await test('the note of a failed case names the cause below the closing headings or above a page dump, the compared values and the awaited element', async t => {
  const { child, resultsDir } = playwrightProject(t, `
    const { expect } = require(${JSON.stringify(fromE2E.resolve('@playwright/test'))});
    test('first', async () => {
      throw new Error('The scenario body passed, but the closing checks failed:\\n\\nThe product did not shut down cleanly:\\nThe picture went wrong (flash) at /sessions/session_4368a99c-03df-43ba-9350-6f94d2199253, 6867 ms after the page opened: "Compact context" was shown, then not for 126 ms. The frames up to it:\\n  6600 ms 2 messages');
    });
    test('broken', async () => { expect(['a', 'kept'], 'the reply is saved once').toEqual(['a', 'saved']); });
    test('started', async () => { expect(2, 'sent once').toBe(1); });
    test('last', async () => { throw new Error('locator.click: Timeout 10000ms exceeded.\\nCall log:\\n  - waiting for getByRole(\\'button\\')\\nPage:\\n- text: Projects'); });
    test('reply', async () => { throw new Error('expectReply() did not find "Noted." in an assistant reply. The turn ended and it shows:\\nPage:\\n- complementary:\\n  - img "Kimi Code"'); });
    test('list', async () => { throw new Error('openSession() found no session titled "Plans". It lists:\\n- Notes\\n- Ideas'); });
  `);
  assert.equal(child.status, 1, child.stderr);
  const { failures } = JSON.parse(readFileSync(join(resultsDir, source, 'e2e-results.json'), 'utf8'));
  assert.deepEqual(failures.map(failure => failure.note), [
    'The picture went wrong (flash) at /sessions/session_4368a99c…, 6867 ms after the page opened: "Compact context" was shown, then not for 126 ms. The frames up to it: 6600 ms 2 messages',
    'Error: the reply is saved once · - "saved", · + "kept",',
    'Error: sent once · Expected: 1 · Received: 2',
    "Error: locator.click: Timeout 10000ms exceeded. · - waiting for getByRole('button')",
    'Error: expectReply() did not find "Noted." in an assistant reply. The turn ended and it shows:',
    'Error: openSession() found no session titled "Plans". It lists: - Notes',
  ]);
});

const stuckCases = {
  'the case that stops before the report is written': { stuck: 'await new Promise(() => {});', reportsAfterStop: true },
  'the case that is still running when the report is written': { stuck: 'const end = Date.now() + 15000; while (Date.now() < end);', reportsAfterStop: false },
};
for (const [kind, { stuck, reportsAfterStop }] of Object.entries(stuckCases)) await test(`a suite that reaches its own time limit keeps what it finished and names ${kind}`, async t => {
  const { child, resultsDir } = playwrightProject(t, `
    test('first', async () => {});
    test('broken', async () => { throw new Error('a real failure'); });
    test('started', async () => { ${stuck} });
    test('last', async () => {});
  `, { timeout: 0, globalTimeout: 5000, reportsAfterStop });
  assert.equal(child.status, 1, child.stderr);
  let saved;
  let card;
  let summary = '';
  await notify({
    runId: String(run.id), resultsDir, catalog, write: value => { saved = value; }, post: async value => { card = JSON.stringify(value); },
    appendSummary: text => { summary += text; },
    github: {
      run: async () => run,
      jobs: async () => [{ name: 'ACP (optional)', id: 2, status: 'completed', conclusion: 'failure' }],
      recentRuns: async () => [],
    },
  });
  assert.equal(saved.scorecard.execution.complete, false);
  assert.match(summary, /共 4 条，跑完 2 条，1 条没开始，停下时正在跑：started/);
  assert.match(summary, /broken.*a real failure/);
  assert.doesNotMatch(summary, /Timed out waiting/);
  assert.ok(card.length < 2000);
  assert.doesNotMatch(card, /a real failure|Timed out waiting/);
});

await test('a real Playwright record keeps first-send evidence through the nightly report, including a failed send', async t => {
  const { child, resultsDir } = playwrightProject(t, `
    const observe = firstSend => test.info().attach('e2e-record-data', {
      body: JSON.stringify({ firstSend, setup: { secret: 'private fixture text' } }), contentType: 'application/json',
    });
    test('first', async () => observe({ state: 'received', returnedMs: 8413, receivedMs: 30697, replyStartedMs: 30699 }));
    test('broken', async () => {
      await observe({ state: 'no-request', web: { enterMs: 57 } });
      throw new Error('no submitted message');
    });
    test('started', async () => observe({ state: 'unmatched', returnedMs: 102 }));
    test('last', async () => observe(null));
  `);
  assert.equal(child.status, 1, child.stderr);
  let saved;
  await notify({
    runId: String(run.id), resultsDir, catalog, write: value => { saved = value; }, post: async () => {},
    github: {
      run: async () => run,
      jobs: async () => [{ name: 'ACP (optional)', id: 2, status: 'completed', conclusion: 'failure' }],
      recentRuns: async () => [],
    },
  });
  const summary = scorecardMarkdown(saved.scorecard);
  assert.equal(saved.scorecard.execution.complete, true);
  assert.equal(saved.scorecard.execution.groups.scenario.failed, 1);
  assert.match(summary, /模型收件 30697.*发送返回后至收件 22284/);
  assert.match(summary, /发回车 57.*未见请求.*发送未完成/);
  assert.doesNotMatch(JSON.stringify(saved), /private fixture text/);
});
