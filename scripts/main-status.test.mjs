import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

import { parse } from 'yaml';

import { errorsIn, failedJobs, report, surfacesOf, WATCHED } from './main-status.mjs';

const REPOSITORY = 'https://github.com/example/repo';
const LINT = 'lint';

function jobsOf(id, attempt, conclusions) {
  return Object.entries(conclusions).map(([name, conclusion]) => ({ id: `${id}-${attempt}-${name}`, name, conclusion, started_at: `run ${id} attempt ${attempt}`, steps: [{}] }));
}

function push(id, ...attempts) {
  return { id, attempts: attempts.map((conclusions, index) => jobsOf(id, index + 1, conclusions)), sha: `${String(id).padStart(2, '0')}c0ffee0123456789`, url: `${REPOSITORY}/actions/runs/${id}`, createdAt: `2026-12-01T00:${String(id).padStart(2, '0')}:00Z` };
}

function running(id) {
  return { ...push(id, {}), unfinished: true };
}

function repeated(run, conclusions) {
  const [first] = run.attempts;
  const again = jobsOf(run.id, 2, conclusions);
  return { ...run, attempts: [first, first.map(job => again.find(({ name }) => name === job.name) ?? job)] };
}

function lints(...conclusions) {
  return conclusions.map((conclusion, index) => push(index + 1, { [LINT]: conclusion }));
}

function world(watched = WATCHED.CI, { details = async () => [], commits = async () => ({ status: 'ahead', total: 1, commits: [{ sha: 'abc', subject: 'fix: retry the request (#77)', author: 'octocat' }] }) } = {}) {
  const posted = [];
  const reruns = [];
  const compared = [];
  const queried = [];
  let state;
  const visit = async (runs, options = {}) => {
    const listed = run => ({ id: run.id, attempt: run.attempts.length, event: 'push', sha: run.sha, url: run.url, createdAt: run.createdAt, completed: run.unfinished !== true, conclusion: run.conclusion });
    const outcome = await report({
      watched,
      github: {
        recentRuns: async ({ workflow, most }) => {
          queried.push(workflow);
          return workflow === 'ci.yml' ? runs.toReversed().slice(0, most).map(listed) : [];
        },
        mainHead: async () => runs.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1).sha,
        jobs: async (id, attempt) => runs.find(run => run.id === id).attempts[attempt - 1],
        commitsBetween: async (base, head) => {
          compared.push([base, head]);
          return commits();
        },
        ...options.github,
      },
      repository: REPOSITORY,
      loadState: async () => state,
      loadDetails: details,
      post: async card => {
        posted.push(card);
      },
      repeatFailedJobs: async ({ id }) => {
        reruns.push(id);
      },
      ...options.report,
    });
    state = JSON.parse(JSON.stringify(outcome.state));
    return outcome;
  };
  return { visit, reruns, compared, posted, queried, titles: () => posted.map(card => card.header.title.content) };
}

function textOf(card) {
  return JSON.stringify(card);
}

await test('treats the shards of a job as one, a shard that failed or ran out of time as red, and one that never started as no result', () => {
  const jobs = jobsOf(1, 1, { 'test (1)': 'success', 'test (2)': 'cancelled', 'test (3)': 'timed_out', 'e2e (1)': 'skipped', lint: 'success' });
  const surfaces = surfacesOf([...jobs, { name: 'typecheck', conclusion: 'cancelled', steps: [] }]);
  assert.deepEqual([...surfaces].map(([name, { outcome }]) => [name, outcome]), [['test', 'red'], ['lint', 'green']]);
});

await test('reruns the failed jobs of the first red CI run when no newer push is waiting, and sends nothing yet', async () => {
  for (const conclusion of ['failure', 'cancelled', 'timed_out']) {
    const { visit, reruns, posted } = world();
    await visit(lints('success', conclusion));
    assert.deepEqual(reruns, [2]);
    assert.deepEqual(posted, []);
  }
});

await test('leaves the verdict to a newer CI push that is queued or running, and does not rerun', async () => {
  const { visit, reruns, titles } = world();
  await visit([...lints('success', 'failure'), running(3)]);
  assert.deepEqual([reruns, titles()], [[], []]);
  await visit(lints('success', 'failure', 'failure'));
  assert.deepEqual([reruns, titles()], [[], ['主线 CI 没通过 · lint']]);
});

await test('announces CI red after the rerun, and says it still failed on rerun', async () => {
  const { visit, reruns, posted, compared } = world();
  const [green, red] = lints('success', 'failure');
  await visit([green, red]);
  await visit([green, repeated(red, { [LINT]: 'failure' })]);
  assert.deepEqual(reruns, [2]);
  assert.equal(posted.length, 1);
  assert.equal(posted[0].header.title.content, '主线 CI 没通过 · lint');
  assert.match(textOf(posted[0]), /lint：自动重跑后仍没通过（失败）/);
  assert.deepEqual(compared, [[green.sha, red.sha]]);
});

await test('sends nothing when the CI rerun or the next push is green', async () => {
  const { visit, posted, reruns } = world();
  const [green, red] = lints('success', 'failure');
  await visit([green, red]);
  await visit([green, repeated(red, { [LINT]: 'success' })]);
  const { visit: visitNext, posted: postedNext } = world();
  await visitNext([green, red, running(3)]);
  await visitNext(lints('success', 'failure', 'success'));
  assert.deepEqual([posted, postedNext, reruns], [[], [], [2]]);
});

await test('counts only the jobs that ran again in a rerun, so results carried over from the first attempt are not a second red or green', async () => {
  const { visit, posted } = world();
  const carried = push(2, { [LINT]: 'failure', 'test (1)': 'failure' });
  const { suspects } = await visit([push(1, { [LINT]: 'success', 'test (1)': 'success' }), repeated(carried, { 'test (1)': 'success' })]);
  assert.deepEqual(suspects.map(({ surface }) => surface), ['lint']);
  assert.deepEqual(posted, []);
});

await test('reruns a CI push only once, and does not touch an older push once a newer one has results', async () => {
  const twice = world();
  await twice.visit([push(1, { build: 'failure', [LINT]: 'skipped' }, { build: 'success', [LINT]: 'failure' })]);
  const older = world();
  await older.visit([push(1, { build: 'success', [LINT]: 'failure' }), push(2, { build: 'success', [LINT]: 'skipped' })]);
  assert.deepEqual([twice.reruns, older.reruns], [[], []]);
});

await test('waits for a CI rerun in progress, and still remembers that the first attempt was red', async () => {
  const { visit, reruns, titles } = world();
  const [green, red, next] = lints('success', 'failure', 'failure');
  const rerunning = { ...repeated(red, { [LINT]: 'failure' }), unfinished: true };
  await visit([green, rerunning]);
  assert.deepEqual([reruns, titles()], [[], []]);
  await visit([green, rerunning, next]);
  assert.deepEqual([reruns, titles()], [[], ['主线 CI 没通过 · lint']]);
});

await test('ignores the CI runs that a newer push pushed out of the queue', async () => {
  const { visit, reruns, titles } = world();
  await visit([push(1, { lint: 'success' }), push(2, { lint: 'failure' }), push(3, {}), running(4)]);
  assert.deepEqual([reruns, titles()], [[], []]);
  await visit([push(1, { lint: 'success' }), push(2, { lint: 'failure' }), push(3, {})]);
  assert.deepEqual([reruns, titles()], [[2], []]);
});

await test('orders CI runs by when they were pushed, so an older run that finishes late does not reopen a fixed job', async () => {
  const { visit, posted, reruns } = world();
  await visit(lints('failure', 'failure', 'success').toReversed());
  assert.deepEqual([posted, reruns], [[], []]);
});

await test('announces a red CI spell once, tells what failed and which commits came before it, and recovers after one green run', async () => {
  const { visit, posted, compared, titles } = world(WATCHED.CI, { details: async () => ['· lint：eslint failed'] });
  const runs = lints('success', 'failure', 'failure', 'failure', 'success', 'failure', 'success', 'success');
  const sent = [];
  for (let visible = 1; visible <= runs.length; visible += 1) {
    await visit(runs.slice(0, visible), { report: { triage: 'triage-bot' } });
    sent.push(posted.length);
  }
  assert.deepEqual(titles(), ['主线 CI 没通过 · lint', '主线 CI 恢复了 · lint']);
  assert.deepEqual(sent, [0, 0, 1, 1, 2, 2, 2, 2]);
  const [red, green] = posted;
  assert.equal(red.header.template, 'red');
  assert.match(textOf(red), /lint：连续 2 次合入都没通过（失败）/);
  assert.match(textOf(red), /· lint：eslint failed/);
  assert.match(textOf(red), /#77 fix: retry the request（octocat）/);
  assert.match(textOf(red), /@triage-bot /);
  assert.deepEqual(compared, [[runs[0].sha, runs[1].sha]]);
  assert.equal(green.header.template, 'green');
  assert.match(textOf(green), /lint：从 12\/1 08:02 的提交开始没通过，现在通过了/);
});

await test('announces CI under its own name and as recovered after one green run', async () => {
  const { visit, posted, titles } = world(WATCHED.CI);
  const runs = ['success', 'failure', 'failure', 'success'].map((conclusion, index) => push(index + 1, { lint: conclusion, 'test (1)': 'success' }));
  for (let visible = 1; visible <= runs.length; visible += 1) await visit(runs.slice(0, visible));
  assert.deepEqual(titles(), ['主线 CI 没通过 · lint', '主线 CI 恢复了 · lint']);
  assert.match(textOf(posted[1]), /现在通过了/);
});

await test('announces another CI job that breaks during a red spell, and the recovery only once every job is green', async () => {
  const runs = [['success', 'success'], ['failure', 'success'], ['failure', 'failure'], ['failure', 'failure'], ['success', 'failure'], ['success', 'success'], ['success', 'success']].map(([lint, typecheck], index) => push(index + 1, { lint, typecheck }));
  const { visit, posted, titles } = world();
  for (let visible = 1; visible <= runs.length; visible += 1) await visit(runs.slice(0, visible));
  assert.deepEqual(titles(), ['主线 CI 没通过 · lint', '主线 CI 没通过 · typecheck', '主线 CI 恢复了 · lint、typecheck']);
  assert.match(textOf(posted[1]), /还没恢复：lint/);
  const { visit: visitBoth, posted: both } = world();
  await visitBoth([...runs.slice(0, 2), push(3, { lint: 'failure', typecheck: 'failure' }), push(4, { lint: 'failure', typecheck: 'failure' })]);
  assert.equal(textOf(both[0]).match(/\*\*上次通过以来的提交\*\*/g).length, 1);
});

await test('forgets a CI job that no longer runs in later pushes, so it does not hold back the recovery of the others', async () => {
  const { visit, titles } = world();
  const both = [1, 2].map(id => push(id, { [LINT]: 'failure', 'removed-job': 'failure' }));
  await visit(both);
  await visit(Array.from({ length: 20 }, (_, index) => push(index + 3, { [LINT]: 'success' })));
  assert.deepEqual(titles(), ['主线 CI 没通过 · lint、removed-job', '主线 CI 恢复了 · lint']);
});

await test('uses the attempt that triggered it even when the list does not show that CI run, or its end, yet', async () => {
  const [green, red, next] = lints('success', 'failure', 'failure');
  const trigger = { id: '3', attempt: 1 };
  const missing = world();
  const run = async () => ({ id: 3, run_attempt: 1, status: 'in_progress', head_sha: next.sha, html_url: next.url, event: 'push', created_at: next.createdAt });
  await missing.visit([green, red], { report: { trigger }, github: { run, jobs: async (id, attempt) => [green, red, next].find(entry => entry.id === id).attempts[attempt - 1] } });
  const stale = world();
  await stale.visit([green, red, { ...next, unfinished: true }], { report: { trigger } });
  assert.deepEqual([missing.titles(), stale.titles()], [['主线 CI 没通过 · lint'], ['主线 CI 没通过 · lint']]);
});

await test('still sends the CI card without details or commits when they cannot be read', async () => {
  const fail = async () => {
    throw new Error('not available');
  };
  const { visit, posted } = world(WATCHED.CI, { details: fail, commits: fail });
  await visit(lints('success', 'failure', 'failure'));
  assert.match(textOf(posted[0]), /没有读到具体的失败/);
  assert.match(textOf(posted[0]), /没能读到候选提交：not available/);
  const { visit: visitRed, posted: red } = world();
  await visitRed(lints('failure', 'failure'));
  assert.match(textOf(red[0]), /最近 20 次合并后运行里没有通过的记录/);
});

await test('still sends the CI cards when GitHub refuses the rerun', async () => {
  const { visit, titles } = world();
  const runs = [['success', 'success'], ['failure', 'success'], ['failure', 'failure']].map(([lint, typecheck], index) => push(index + 1, { lint, typecheck }));
  const refuse = async () => {
    throw new Error('HTTP 403');
  };
  await visit(runs, { report: { repeatFailedJobs: refuse } });
  assert.deepEqual(titles(), ['主线 CI 没通过 · lint']);
});

await test('fails without a new state when the CI card is not accepted, so the next run sends it again', async () => {
  const { visit, posted } = world();
  const runs = lints('success', 'failure', 'failure');
  await assert.rejects(visit(runs, { report: { post: async () => { throw new Error('Feishu did not accept the message'); } } }), /did not accept/);
  await visit(runs);
  assert.equal(posted.length, 1);
});

await test('lists the errors in the logs of the failed CI jobs, and names a job whose log says nothing or cannot be read', async () => {
  const logs = {
    '1-1-lint': '﻿2026-12-01T00:00:00.0000000Z \u001B[31m✗ app-boundaries: new violations\u001B[39m\n2026-12-01T00:00:01.0000000Z ✓ guards: OK\n2026-12-01T00:00:01.0000000Z ##[error]Process completed with exit code 1.',
    '1-1-test (2)': '2026-12-01T00:00:00.0000000Z ✗ Startup failed.\n2026-12-01T00:00:01.0000000Z  FAIL  core  test/a.test.ts > adds\n2026-12-01T00:00:01.0000000Z AssertionError: expected 1 to be 2\n2026-12-01T00:00:01.0000000Z ##[error]AssertionError: expected 1 to be 2',
    '1-1-typecheck': '2026-12-01T00:00:00.0000000Z ✗ noise\n2026-12-01T00:00:01.0000000Z ##[error]a.ts(1,2): error TS2551: no such property',
    '1-1-build': '2026-12-01T00:00:00.0000000Z ✗ Startup failed.\n2026-12-01T00:00:01.0000000Z ##[error]Process completed with exit code 1.',
  };
  const jobLog = async id => {
    if (logs[id] === undefined) throw new Error('HTTP 404');
    return logs[id];
  };
  const latest = { jobs: jobsOf(1, 1, { lint: 'failure', build: 'failure', typecheck: 'failure', 'test (1)': 'failure', 'test (2)': 'failure', 'test (3)': 'success' }) };
  assert.deepEqual(await failedJobs(latest, { jobLog }), ['· lint：app-boundaries: new violations', '· build', '· typecheck：a.ts(1,2): error TS2551: no such property', '· test (1)：没能读到日志：HTTP 404', '· test (2)：core test/a.test.ts > adds：AssertionError: expected 1 to be 2']);
  assert.equal(errorsIn(Array.from({ length: 9 }, (_, index) => `2026-12-01T00:00:00Z ##[error]Error ${index}`).join('\n')).length, 3);
});

await test('watches CI main push runs only, keeps CI reruns and state unchanged, and never scans old E2E push runs', () => {
  const read = name => readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8');
  const statusText = read('main-status.yml');
  const status = parse(statusText);
  assert.deepEqual(status['on'].workflow_run.workflows, ['CI']);
  assert.deepEqual(Object.keys(WATCHED), ['CI']);
  assert.equal(WATCHED.CI.workflow, 'ci.yml');
  assert.equal(WATCHED.CI.state, 'main-status-ci');
  assert.match(statusText, /\n {2}actions: write\n/);
  assert.ok(statusText.includes(`--dry-run --workflow CI\n`));
  assert.ok(statusText.includes(`'${WATCHED.CI.state}'`) || statusText.includes('name: main-status-ci'));
  assert.doesNotMatch(statusText, /--workflow E2E|main-status-e2e/);

  const condition = status.jobs.status.if;
  const evaluate = workflowRun => runInNewContext(condition, { github: { event_name: 'workflow_run', event: { workflow_run: workflowRun } } });
  assert.equal(evaluate({ name: 'CI', event: 'push' }), true);
  assert.equal(evaluate({ name: 'CI', event: 'schedule' }), false);
  assert.equal(evaluate({ name: 'E2E', event: 'schedule' }), false);
});

await test('never queries or acts on E2E push runs even when old E2E failures exist on main', async () => {
  const { visit, reruns, titles } = world(WATCHED.CI, { details: async () => ['· lint：exit 1'] });
  const queried = [];
  const ciRuns = [push(1, { lint: 'failure' }), push(2, { lint: 'failure' })];
  const e2ePushRuns = [
    { id: 901, head_sha: 'old-e2e-sha', conclusion: 'failure', event: 'push', status: 'completed' },
  ];
  let e2eAsked = false;
  await visit(ciRuns, {
    github: {
      recentRuns: async ({ workflow }) => {
        queried.push(workflow);
        if (workflow !== 'ci.yml') e2eAsked = true;
        return ciRuns.map(run => ({ id: run.id, attempt: 1, sha: run.sha, url: run.url, event: 'push', createdAt: run.createdAt, completed: true }));
      },
      run: async () => ({ id: e2ePushRuns[0].id, run_attempt: 1, status: 'completed', conclusion: 'failure', head_sha: e2ePushRuns[0].head_sha, event: 'push', created_at: '2026-12-24T01:00:00Z' }),
    },
  });
  assert.equal(e2eAsked, false);
  assert.deepEqual(queried, ['ci.yml']);
  assert.ok(reruns.every(id => id <= 2));
  assert.deepEqual(titles(), ['主线 CI 没通过 · lint']);
  assert.ok(!titles().some(title => title.includes('E2E')));
});

await test('ignores CI runs cancelled by a newer push instead of rerunning or reporting them', async () => {
  const { visit, reruns, titles } = world();
  const outcome = await visit([
    { ...push(1, { [LINT]: 'success' }), conclusion: 'success' },
    { ...push(2, { lint: 'cancelled' }), conclusion: 'cancelled' },
    { ...push(3, { [LINT]: 'cancelled' }), conclusion: 'cancelled' },
    running(4),
  ]);
  assert.deepEqual([reruns, titles(), outcome.suspects, outcome.broken, outcome.state.red], [[], [], [], [], {}]);
});

await test('keeps CI red history continuous across a superseded cancellation without counting it as a failed push', async () => {
  const { visit, posted, titles } = world();
  await visit([
    { ...push(1, { [LINT]: 'failure' }), conclusion: 'failure' },
    { ...push(2, { [LINT]: 'cancelled' }), conclusion: 'cancelled' },
    { ...push(3, { [LINT]: 'failure' }), conclusion: 'failure' },
  ]);
  assert.deepEqual(titles(), ['主线 CI 没通过 · lint']);
  assert.match(textOf(posted[0]), /lint：连续 2 次合入都没通过（失败）/);
});

await test('keeps the first CI failure of a push whose rerun a newer push cancelled, and announces the second red push', async () => {
  const { visit, posted, reruns, titles } = world();
  const first = push(1, { [LINT]: 'failure' });
  await visit([{ ...first, conclusion: 'failure' }]);
  assert.deepEqual([reruns, titles()], [[1], []]);
  await visit([
    { ...repeated(first, { [LINT]: 'cancelled' }), conclusion: 'cancelled' },
    { ...push(2, { [LINT]: 'failure' }), conclusion: 'failure' },
  ]);
  assert.deepEqual([reruns, titles()], [[1], ['主线 CI 没通过 · lint']]);
  assert.match(textOf(posted[0]), /lint：连续 2 次合入都没通过（失败）/);
});

await test('does not announce CI when a newer push cancelled the rerun of the only red push and is green itself', async () => {
  const { visit, reruns, titles } = world();
  await visit([
    { ...repeated(push(1, { [LINT]: 'failure' }), { [LINT]: 'cancelled' }), conclusion: 'cancelled' },
    { ...push(2, { [LINT]: 'success' }), conclusion: 'success' },
  ]);
  assert.deepEqual([reruns, titles()], [[], []]);
});

await test('still judges the latest CI push cancellation and non-cancelled failures as red', async () => {
  const cancelled = world();
  await cancelled.visit([
    { ...push(1, { [LINT]: 'cancelled' }), conclusion: 'cancelled' },
    { ...push(2, { [LINT]: 'cancelled' }), conclusion: 'cancelled' },
  ]);
  assert.deepEqual([cancelled.reruns, cancelled.titles()], [[2], []]);

  const failures = world();
  await failures.visit([
    { ...push(1, { [LINT]: 'failure' }), conclusion: 'failure' },
    { ...push(2, { [LINT]: 'failure' }), conclusion: 'failure' },
    { ...push(3, { [LINT]: 'failure' }), conclusion: 'failure' },
  ]);
  assert.deepEqual(failures.titles(), ['主线 CI 没通过 · lint']);
  assert.match(textOf(failures.posted[0]), /连续 3 次合入都没通过/);
});

await test('ignores a superseded CI cancellation trigger run even when the recent run list omits it', async () => {
  const context = world();
  const earlier = push(1, {});
  const triggerRun = { ...push(2, { [LINT]: 'cancelled' }), conclusion: 'cancelled' };
  const newer = push(3, {});
  const all = [earlier, triggerRun, newer];
  const outcome = await context.visit([earlier, newer], {
    report: { trigger: { id: '2', attempt: 1 } },
    github: {
      run: async () => ({ id: 2, run_attempt: 1, status: 'completed', conclusion: 'cancelled', head_sha: triggerRun.sha, html_url: triggerRun.url, event: 'push', created_at: triggerRun.createdAt }),
      jobs: async (id, attempt) => all.find(run => run.id === id).attempts[attempt - 1],
    },
  });
  assert.deepEqual([context.reruns, outcome.suspects, outcome.broken], [[], [], []]);
});

await test('leaves the verdict to a newer push that the CI run list does not show yet', async () => {
  const { visit, reruns, titles } = world();
  const newest = push(4, {});
  const unlisted = { report: { trigger: { id: '3', attempt: 1 } }, github: { mainHead: async () => newest.sha } };
  const green = { ...push(1, { [LINT]: 'success' }), conclusion: 'success' };
  const red = { ...push(2, { [LINT]: 'failure' }), conclusion: 'failure' };
  const cancelled = { ...push(3, { [LINT]: 'cancelled' }), conclusion: 'cancelled' };
  const failed = { ...push(3, { [LINT]: 'failure' }), conclusion: 'failure' };

  await visit([green, cancelled], unlisted);
  await visit([green, red, cancelled], unlisted);
  await visit([green, failed], unlisted);
  assert.deepEqual([reruns, titles()], [[], []]);

  await visit([green, red, failed], unlisted);
  assert.deepEqual([reruns, titles()], [[], ['主线 CI 没通过 · lint']]);
});
