import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { parse } from 'yaml';

import { reportPlan } from './plan.mjs';
import { budgetRows, pushHistory, summary } from './push-budget.mjs';

const workflow = readFileSync(new URL('../../.github/workflows/e2e.yml', import.meta.url), 'utf8');
const { jobs } = parse(workflow);
const name = 'ACP (optional)';
const reports = [{ platform: 'linux', source: 'e2e-results-acp', push: { name, minutes: 15 } }];
function job(id, conclusion, seconds) {
  return {
    id: 100 + id, name, run_id: id, run_attempt: 1, head_sha: 'commit', status: 'completed', conclusion,
    started_at: new Date(0).toISOString(), completed_at: new Date(seconds * 1000).toISOString(),
  };
}
function run(id, conclusion, seconds, overrides) {
  return { id, sha: 'commit', jobs: [{ ...job(id, conclusion, seconds), ...overrides }] };
}

await test('the full successful ACP job in run 49548910440 fits with room for runner variation', () => {
  const plan = reportPlan();
  const [acp] = budgetRows(plan, [run(1, 'success', 880)]).filter(row => row.name === name);
  assert.equal(acp.slowest.seconds, 880);
  assert.equal(acp.close, 0, '880s already consumes at least 90% of the ordinary ACP job limit');
  assert.equal(budgetRows(reports, [run(1, 'success', 880)])[0].close, 1);
});

await test('ordinary Web jobs leave room to upload after the 1197s test finish in run 50003353056', () => {
  const web = reportPlan().filter(row => row.platform === 'linux' && row.source.startsWith('e2e-results-web-'));
  assert.equal(web.length, jobs.web.strategy.matrix.shard.length);
  for (const { push } of web) {
    const elapsedBeforeUpload = 46 + 1_151;
    const uploadAndCleanup = 12;
    assert.ok(push.minutes * 60 >= elapsedBeforeUpload + uploadAndCleanup, push.name);
  }
});

await test('read ordinary Linux job limits separately from nightly and recording budgets', () => {
  const plan = reportPlan();
  const rows = budgetRows(plan, []);
  assert.equal(rows.length, plan.filter(r => r.platform === 'linux').length);
  assert.ok(rows.every(row => row.name && row.minutes > 0));
  const changed = workflow.replaceAll(jobs.web['timeout-minutes'], 27);
  const web = budgetRows(reportPlan({ yaml: changed }), []).filter(row => row.name.startsWith('Web '));
  assert.equal(web.length, jobs.web.strategy.matrix.shard.length);
  assert.ok(web.every(row => row.minutes === 27));
  assert.ok(rows.some(row => row.name === 'TUI regular (optional)'));
  assert.ok(plan.filter(r => r.platform !== 'linux').every(r => !r.push));
  const unknown = workflow.replace(jobs.acp['timeout-minutes'], "${{ github.event_name == 'push' && 20 || 35 }}");
  const changedRows = budgetRows(reportPlan({ yaml: unknown }), [run(1, 'success', 850)]);
  const acp = changedRows.find(row => row.name === name);
  assert.deepEqual([acp.passed, acp.minutes, acp.close], [1, null, null]);
  assert.ok(changedRows.filter(row => row.name !== name).every(row => row.minutes > 0));
  assert.match(summary([...reports, ...reports], [run(2, 'success', 700)], ''), /作业名无法核对/);
});

await test('time only successes, count failures and interruptions separately and never turn missing evidence into headroom', () => {
  const runs = [
    run(10, 'cancelled', 12), run(9, 'timed_out', 915), run(8, 'failure', 901),
    run(7, 'success', 810), run(6, 'success', 809), run(5, 'success', 180, { started_at: null }),
    run(4, 'success', 810, { head_sha: 'other' }), run(3, 'success', 1, { run_attempt: 2 }),
    run(2, 'skipped', 0), { id: 1, sha: 'commit', jobs: [job(1, 'success', 90), job(1, 'success', 91)] },
  ];
  const [row] = budgetRows(reports, runs);
  assert.deepEqual([row.passed, row.close, row.failed, row.interrupted, row.missing, row.p90], [2, 1, 1, 2, 5, 810]);
  const output = summary(reports, runs, 'https://example.org/repo');
  assert.match(output, /\[810\]\(https:\/\/example.org\/repo\/actions\/runs\/7\/job\/107\)/);
  assert.match(output, /\[2\]\(.*runs\/10\/job\/110\)/);
  assert.equal(budgetRows(reports, runs.slice(0, 3))[0].p90, undefined);
  assert.match(summary(reports, [], ''), /没有可比较/);
});

await test('look up first attempts even for reruns and preserve gaps when individual lookups fail', async () => {
  const github = {
    recentRuns: async options => {
      assert.equal(options.status, 'completed');
      assert.equal(options.event, 'push');
      assert.equal(options.createdBefore, '2026-12-16T03:00:00Z');
      return [4, 3, 2, 1].map(id => ({ id, sha: 'commit', attempt: 2 }));
    },
    jobs: async (id, attempt) => {
      if (id === 3) throw new Error('unavailable');
      return [{ ...job(id, 'success', id * 10), run_attempt: attempt }];
    },
  };
  const runs = await pushHistory(github, { id: 5, created_at: '2026-12-16T03:00:00Z' });
  const [row] = budgetRows(reports, runs);
  assert.deepEqual([row.passed, row.missing, row.p90], [3, 1, 40]);
});
