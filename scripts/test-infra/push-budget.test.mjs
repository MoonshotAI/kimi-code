import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { parse, stringify } from 'yaml';

import { SELF_TESTS_LEFT_OUT } from '../main-history.mjs';
import { reportPlan } from './plan.mjs';
import { budgetRows, collectBudget, pushHistory, rowsByScope, summary } from './push-budget.mjs';

const workflow = readFileSync(new URL('../../.github/workflows/e2e.yml', import.meta.url), 'utf8');
const { jobs } = parse(workflow);
const name = 'ACP (optional)';
const reports = [{ platform: 'linux', source: 'e2e-results-acp', push: { name, minutes: 15 } }];
function withLimit(name, limit) {
  return stringify({ jobs: { ...jobs, [name]: { ...jobs[name], 'timeout-minutes': limit } } });
}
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
  assert.equal(web.length, 4);
  for (const { push } of web) {
    const elapsedBeforeUpload = 46 + 1_151;
    const uploadAndCleanup = 12;
    assert.ok(push.minutes * 60 >= elapsedBeforeUpload + uploadAndCleanup, push.name);
  }
});

await test('every surface suite stops itself early enough for its job to keep the results', () => {
  const setupAndUploads = 15;
  const suites = Object.entries(jobs).filter(([, { steps }]) => steps?.some(step => step.env?.E2E_PROGRESS_SOURCE));
  assert.deepEqual(suites.map(([id]) => id), ['tui', 'acp', 'desktop', 'web', 'windows', 'windows-nightly', 'macos', 'webkit', 'repeat']);
  for (const [id, { steps, 'timeout-minutes': limit }] of suites) {
    const minutes = Number(steps.find(step => step.env?.E2E_PROGRESS_SOURCE).env.E2E_SUITE_MINUTES);
    const rerun = steps.find(step => step.run?.includes('e2e-rerun-failures.mjs'))?.['timeout-minutes'] ?? 0;
    const [nightly, ordinary = nightly] = String(limit).match(/\d+/g).slice(-2).map(Number);
    assert.ok(minutes > 0, id);
    assert.ok(ordinary >= minutes + setupAndUploads, `${id} has ${ordinary} minutes for a ${minutes}-minute suite`);
    assert.ok(nightly >= minutes + rerun + 5, `${id} has ${nightly} minutes at night`);
  }
});

await test('a suite limit below the job limit is the one the timing report compares with', () => {
  const capped = structuredClone(jobs);
  capped.acp.steps.find(step => step.id === 'suite').env.E2E_SUITE_MINUTES = '16';
  const acp = reportPlan({ yaml: stringify({ jobs: capped }) }).find(row => row.push?.name === name);
  assert.equal(acp.push.minutes, 16);
});

await test('read ordinary Linux job limits separately from nightly and recording budgets', () => {
  const plan = reportPlan();
  const rows = budgetRows(plan, []);
  assert.equal(rows.length, plan.filter(r => r.platform === 'linux' && r.source !== 'e2e-results-webkit').length);
  assert.ok(rows.every(row => row.name && row.minutes > 0));
  const changed = withLimit('web', 27);
  const web = budgetRows(reportPlan({ yaml: changed }), []).filter(row => row.name.startsWith('Web '));
  assert.equal(web.length, 4);
  assert.ok(web.every(row => row.minutes === 27));
  assert.ok(rows.some(row => row.name === 'TUI regular (optional)'));
  assert.ok(plan.filter(r => r.platform !== 'linux').every(r => !r.push));
  const unknown = withLimit('acp', "${{ github.event_name == 'push' && 20 || 35 }}");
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

await test('times pushes that ran only the scenarios apart from the ones that ran everything', () => {
  const marker = { name: 'Decide whether E2E runs', steps: [{ name: SELF_TESTS_LEFT_OUT, conclusion: 'success' }] };
  const partial = run(3, 'success', 300);
  const runs = [{ ...partial, jobs: [...partial.jobs, marker] }, run(2, 'success', 800), { id: 1, sha: 'commit' }];
  const rows = rowsByScope({ reports, scenarioPush: reports }, runs);
  assert.deepEqual(rows.map(row => [row.scope, row.p90, row.passed, row.missing]), [['all', 800, 1, 1], ['scenarios', 300, 1, 0]]);
  assert.deepEqual(rowsByScope({ reports }, runs).map(row => row.scope), ['all']);
});

const context = { runId: '42', attempt: 2, commit: 'commit' };
const catalog = { commit: context.commit, runId: context.runId, reports };
const current = async () => ({ id: 42, head_sha: context.commit, workflow_id: 7, created_at: '2026-12-16T03:00:00Z' });

await test('the archived window explains three upload interruptions, one interrupted suite and every missing sample', async () => {
  const cancelled = step => ({ steps: [{ name: 'Run the scenarios', conclusion: 'failure' }, { name: step, conclusion: 'cancelled' }] });
  const runs = [
    ...[10, 9, 8].map(id => run(id, 'cancelled', 1203, cancelled('Run actions/upload-artifact@v7'))),
    run(7, 'cancelled', 1216, cancelled('Run the scenarios and driver self-tests on the Web interface')),
    run(6, 'success', 850), run(5, 'success', 300), run(4, 'failure', 900),
    run(3, 'success', 440, { run_attempt: 2 }), run(2, 'success', 12, { started_at: null }), run(1, 'success', 440),
  ];
  const snapshot = await collectBudget({
    run: current,
    recentRuns: async () => runs.map(({ id, sha }) => ({ id, sha, attempt: 2 })),
    jobs: async id => {
      if (id === 1) throw new Error('private server response');
      return runs.find(item => item.id === id).jobs;
    },
  }, catalog, context);
  assert.equal(snapshot.status, 'partial');
  assert.deepEqual(snapshot.window, runs.map(({ id, sha }) => ({ id, sha, attempt: 1 })));
  const [row] = JSON.parse(JSON.stringify(snapshot)).rows;
  assert.deepEqual(row.samples.map(item => item.run), snapshot.window.map(item => item.id));
  assert.deepEqual(row.samples.slice(0, 4).map(item => item.interruption), ['upload', 'upload', 'upload', 'suite']);
  assert.deepEqual(row.samples.slice(-3).map(item => item.missing), ['wrong_identity', 'invalid_duration', 'jobs_unavailable']);
  assert.deepEqual([row.p90, row.passed, row.failed, row.interrupted, row.missing], [850, 2, 1, 4, 3]);
  assert.doesNotMatch(JSON.stringify(snapshot), /private server response|driver self-tests/);
  assert.match(summary(reports, runs, ''), /测试 1，上传 3/);
});

await test('an empty window is distinguishable from a failed lookup, and failed reads still have an archive', async () => {
  const github = { run: current, recentRuns: async () => [] };
  assert.equal((await collectBudget(github, catalog, context)).status, 'empty');
  assert.equal((await collectBudget(github, { ...catalog, commit: 'old' }, context)).reason, 'catalog_mismatch');
  const bad = await collectBudget({ run: current, recentRuns: async () => { throw new Error('read failed'); } }, catalog, context);
  assert.deepEqual([bad.status, bad.reason, bad.window], ['unavailable', 'history_unavailable', []]);
  const steps = jobs.notify.steps;
  const upload = steps.find(step => step.with?.name === 'e2e-push-budget');
  const collect = steps.find(step => step.run?.includes('push-budget.mjs'));
  assert.equal(collect.if, upload.if);
  assert.match(collect.run, /RUNNER_TEMP\/push-budget.json/);
  assert.match(upload.with.path, /runner.temp.*push-budget.json/);
  assert.ok(collect['continue-on-error'] && upload['continue-on-error']);
});
