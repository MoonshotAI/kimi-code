import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

import { SELF_TESTS_LEFT_OUT } from './main-history.mjs';
import { errorsIn, failedCases, failedJobs, report, surfacesOf, WATCHED } from './main-status.mjs';

const REPOSITORY = 'https://github.com/example/repo';
const ACP = 'ACP (optional)';
const BUILD = 'Build (optional)';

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

function acp(...conclusions) {
  return conclusions.map((conclusion, index) => push(index + 1, { [ACP]: conclusion }));
}

function world(watched = WATCHED.E2E, { details = async () => [], commits = async () => ({ status: 'ahead', total: 1, commits: [{ sha: 'abc', subject: 'feat: change the prompt (#77)', author: 'octocat' }] }) } = {}) {
  const posted = [];
  const reruns = [];
  const compared = [];
  let state;
  const visit = async (runs, options = {}) => {
    const listed = run => ({ id: run.id, attempt: run.attempts.length, event: 'push', sha: run.sha, url: run.url, createdAt: run.createdAt, completed: run.unfinished !== true, conclusion: run.conclusion });
    const outcome = await report({
      watched,
      github: {
        recentRuns: async ({ most }) => runs.toReversed().slice(0, most).map(listed),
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
  return { visit, reruns, compared, posted, titles: () => posted.map(card => card.header.title.content) };
}

function textOf(card) {
  return JSON.stringify(card);
}

await test('treats the shards of a surface as one, a shard that failed or ran out of time as red, and one that never started as no result', () => {
  const jobs = jobsOf(1, 1, { 'Web (optional, 1/4)': 'success', 'Web (optional, 2/4)': 'cancelled', 'TUI dom (optional)': 'success', 'Windows web (optional, 1/4)': 'skipped', 'test (1)': 'success', 'test (2)': 'timed_out', lint: 'success' });
  const surfaces = surfacesOf([...jobs, { name: 'typecheck', conclusion: 'cancelled', steps: [] }]);
  assert.deepEqual([...surfaces].map(([name, { outcome }]) => [name, outcome]), [['Web', 'red'], ['TUI dom', 'green'], ['test', 'red'], ['lint', 'green']]);
});

await test('reruns the failed jobs of the first red run when no newer push is waiting, and sends nothing yet', async () => {
  for (const conclusion of ['failure', 'cancelled', 'timed_out']) {
    const { visit, reruns, posted } = world();
    await visit(acp('success', conclusion));
    assert.deepEqual(reruns, [2]);
    assert.deepEqual(posted, []);
  }
});

await test('leaves the verdict to a newer push that is queued or running, and does not rerun', async () => {
  const { visit, reruns, titles } = world();
  await visit([...acp('success', 'failure'), running(3)]);
  assert.deepEqual([reruns, titles()], [[], []]);
  await visit(acp('success', 'failure', 'failure'));
  assert.deepEqual([reruns, titles()], [[], ['主线 E2E 没通过 · ACP']]);
});

await test('announces a surface that is red again after the rerun, and says so', async () => {
  const { visit, reruns, posted, compared } = world();
  const [green, red] = acp('success', 'failure');
  await visit([green, red]);
  await visit([green, repeated(red, { [ACP]: 'failure' })]);
  assert.deepEqual(reruns, [2]);
  assert.equal(posted.length, 1);
  assert.match(textOf(posted[0]), /ACP：自动重跑后仍没通过（失败）/);
  assert.deepEqual(compared, [[green.sha, red.sha]]);
});

await test('sends nothing when the rerun or the next push is green', async () => {
  const { visit, posted, reruns } = world();
  const [green, red] = acp('success', 'failure');
  await visit([green, red]);
  await visit([green, repeated(red, { [ACP]: 'success' })]);
  const { visit: visitNext, posted: postedNext } = world();
  await visitNext([green, red, running(3)]);
  await visitNext(acp('success', 'failure', 'success'));
  assert.deepEqual([posted, postedNext, reruns], [[], [], [2]]);
});

await test('counts only the jobs that ran again in a rerun, so the results carried over from the first attempt are not a second red or green', async () => {
  const { visit, posted } = world();
  const carried = push(2, { [ACP]: 'failure', 'TUI (optional)': 'failure' });
  const { suspects } = await visit([push(1, { [ACP]: 'success', 'TUI (optional)': 'success' }), repeated(carried, { 'TUI (optional)': 'success' })]);
  assert.deepEqual(suspects.map(({ surface }) => surface), ['ACP']);
  assert.deepEqual(posted, []);
});

await test('reruns a push only once, and does not touch an older push once a newer one has results', async () => {
  const twice = world();
  await twice.visit([push(1, { [BUILD]: 'failure', [ACP]: 'skipped' }, { [BUILD]: 'success', [ACP]: 'failure' })]);
  const older = world();
  await older.visit([push(1, { [BUILD]: 'success', [ACP]: 'failure' }), push(2, { [BUILD]: 'success', [ACP]: 'skipped' })]);
  assert.deepEqual([twice.reruns, older.reruns], [[], []]);
});

await test('waits for a rerun in progress, and still remembers that the first attempt was red', async () => {
  const { visit, reruns, titles } = world();
  const [green, red, next] = acp('success', 'failure', 'failure');
  const rerunning = { ...repeated(red, { [ACP]: 'failure' }), unfinished: true };
  await visit([green, rerunning]);
  assert.deepEqual([reruns, titles()], [[], []]);
  await visit([green, rerunning, next]);
  assert.deepEqual([reruns, titles()], [[], ['主线 E2E 没通过 · ACP']]);
});

await test('ignores the CI runs that a newer push pushed out of the queue', async () => {
  const { visit, reruns, titles } = world(WATCHED.CI);
  await visit([push(1, { lint: 'success' }), push(2, { lint: 'failure' }), push(3, {}), running(4)]);
  assert.deepEqual([reruns, titles()], [[], []]);
  await visit([push(1, { lint: 'success' }), push(2, { lint: 'failure' }), push(3, {})]);
  assert.deepEqual([reruns, titles()], [[2], []]);
});

await test('orders runs by when they were pushed, so an older run that finishes late does not reopen a fixed surface', async () => {
  const { visit, posted, reruns } = world();
  await visit(acp('failure', 'failure', 'success').toReversed());
  assert.deepEqual([posted, reruns], [[], []]);
});

await test('announces a red spell once, tells what failed and which commits came before it, and E2E as recovered after two green runs', async () => {
  const { visit, posted, compared } = world(WATCHED.E2E, { details: async () => ['· answers the first prompt（acp）：expected a reply'] });
  const runs = acp('success', 'failure', 'failure', 'failure', 'success', 'failure', 'success', 'success', 'success');
  const sent = [];
  for (let visible = 1; visible <= runs.length; visible += 1) {
    await visit(runs.slice(0, visible), { report: { triage: 'triage-bot' } });
    sent.push(posted.length);
  }
  assert.deepEqual(sent, [0, 0, 1, 1, 1, 1, 1, 2, 2]);
  const [red, green] = posted;
  assert.equal(red.header.template, 'red');
  assert.match(textOf(red), /ACP：连续 2 次合入都没通过（失败）/);
  assert.match(textOf(red), /answers the first prompt（acp）：expected a reply/);
  assert.match(textOf(red), /#77 feat: change the prompt（octocat）/);
  assert.match(textOf(red), /@triage-bot /);
  assert.deepEqual(compared, [[runs[0].sha, runs[1].sha]]);
  assert.equal(green.header.template, 'green');
  assert.match(textOf(green), /ACP：从 12\/1 08:02 的提交开始没通过，现在连续 2 次通过/);
});

await test('announces CI under its own name and as recovered after one green run', async () => {
  const { visit, posted, titles } = world(WATCHED.CI);
  const runs = ['success', 'failure', 'failure', 'success'].map((conclusion, index) => push(index + 1, { lint: conclusion, 'test (1)': 'success' }));
  for (let visible = 1; visible <= runs.length; visible += 1) await visit(runs.slice(0, visible));
  assert.deepEqual(titles(), ['主线 CI 没通过 · lint', '主线 CI 恢复了 · lint']);
  assert.match(textOf(posted[1]), /现在通过了/);
});

await test('announces another surface that breaks during a red spell, and the recovery only once every surface is green', async () => {
  const runs = [['success', 'success'], ['failure', 'success'], ['failure', 'failure'], ['failure', 'failure'], ['success', 'failure'], ['success', 'success'], ['success', 'success']].map(([tui, web], index) => push(index + 1, { 'TUI (optional)': tui, 'Web (optional, 1/4)': web }));
  const { visit, posted, titles } = world();
  for (let visible = 1; visible <= runs.length; visible += 1) await visit(runs.slice(0, visible));
  assert.deepEqual(titles(), ['主线 E2E 没通过 · TUI', '主线 E2E 没通过 · Web', '主线 E2E 恢复了 · TUI、Web']);
  assert.match(textOf(posted[1]), /还没恢复：TUI/);
  const { visit: visitBoth, posted: both } = world();
  await visitBoth([...runs.slice(0, 2), push(3, { 'TUI (optional)': 'failure', 'Web (optional, 1/4)': 'failure' }), push(4, { 'TUI (optional)': 'failure', 'Web (optional, 1/4)': 'failure' })]);
  assert.equal(textOf(both[0]).match(/\*\*上次通过以来的提交\*\*/g).length, 1);
});

function scenariosOnly(run) {
  return { ...run, attempts: run.attempts.map(jobs => [...jobs, { name: 'Decide whether E2E runs', conclusion: 'skipped', steps: [{ name: SELF_TESTS_LEFT_OUT, conclusion: 'success' }] }]) };
}

await test('does not take a push that ran no self-tests as proof that a surface broken by a push that ran them works again', async () => {
  const { visit, titles } = world();
  const [first, second, third, fourth, fifth, sixth] = acp('failure', 'failure', 'success', 'success', 'success', 'success');
  await visit([first, second]);
  await visit([first, second, scenariosOnly(third), scenariosOnly(fourth)]);
  assert.deepEqual(titles(), ['主线 E2E 没通过 · ACP']);
  await visit([first, second, scenariosOnly(third), scenariosOnly(fourth), fifth, scenariosOnly(sixth)]);
  assert.deepEqual(titles(), ['主线 E2E 没通过 · ACP', '主线 E2E 恢复了 · ACP']);
});

await test('announces and clears a surface whose scenarios break in pushes that ran no self-tests', async () => {
  const { visit, reruns, titles } = world();
  const runs = acp('success', 'failure', 'failure', 'success', 'success').map((run, index) => (index === 0 ? run : scenariosOnly(run)));
  await visit(runs.slice(0, 2));
  assert.deepEqual([reruns, titles()], [[2], []]);
  await visit(runs.slice(0, 3));
  await visit(runs);
  assert.deepEqual(titles(), ['主线 E2E 没通过 · ACP', '主线 E2E 恢复了 · ACP']);
});

await test('forgets a surface that no longer runs in builds that worked, so it does not hold back the recovery of the others', async () => {
  const { visit, titles } = world();
  const both = [1, 2].map(id => push(id, { [BUILD]: 'success', [ACP]: 'failure', 'Old (optional)': 'failure' }));
  await visit(both);
  await visit(Array.from({ length: 20 }, (_, index) => push(index + 3, { [BUILD]: 'success', [ACP]: 'success' })));
  assert.deepEqual(titles(), ['主线 E2E 没通过 · ACP、Old', '主线 E2E 恢复了 · ACP']);
});

await test('does not announce a red surface again after a build outage longer than the runs it reads', async () => {
  const jobs = (build, tests) => ({ [BUILD]: build, [ACP]: tests });
  const runs = [jobs('success', 'success'), jobs('success', 'failure'), jobs('success', 'failure'), ...Array.from({ length: 20 }, () => jobs('failure', 'skipped')), jobs('success', 'failure'), jobs('success', 'failure')].map((conclusions, index) => push(index + 1, conclusions));
  const { visit, titles } = world();
  for (let visible = 1; visible <= runs.length; visible += 1) await visit(runs.slice(0, visible));
  assert.deepEqual(titles(), ['主线 E2E 没通过 · ACP', '主线 E2E 没通过 · Build']);
});

await test('uses the attempt that triggered it even when the list does not show that run, or its end, yet', async () => {
  const [green, red, next] = acp('success', 'failure', 'failure');
  const trigger = { id: '3', attempt: 1 };
  const missing = world();
  const run = async () => ({ id: 3, run_attempt: 1, status: 'in_progress', head_sha: next.sha, html_url: next.url, event: 'push', created_at: next.createdAt });
  await missing.visit([green, red], { report: { trigger }, github: { run, jobs: async (id, attempt) => [green, red, next].find(entry => entry.id === id).attempts[attempt - 1] } });
  const stale = world();
  await stale.visit([green, red, { ...next, unfinished: true }], { report: { trigger } });
  assert.deepEqual([missing.titles(), stale.titles()], [['主线 E2E 没通过 · ACP'], ['主线 E2E 没通过 · ACP']]);
});

await test('still sends the card without failures or commits when they cannot be read', async () => {
  const fail = async () => {
    throw new Error('not available');
  };
  const { visit, posted } = world(WATCHED.E2E, { details: fail, commits: fail });
  await visit(acp('success', 'failure', 'failure'));
  assert.match(textOf(posted[0]), /没有读到具体的失败/);
  assert.match(textOf(posted[0]), /没能读到候选提交：not available/);
  const { visit: visitRed, posted: red } = world();
  await visitRed(acp('failure', 'failure'));
  assert.match(textOf(red[0]), /最近 20 次合并后运行里没有通过的记录/);
});

await test('still sends the cards when GitHub refuses the rerun', async () => {
  const { visit, titles } = world();
  const runs = [['success', 'success'], ['failure', 'success'], ['failure', 'failure']].map(([tui, web], index) => push(index + 1, { 'TUI (optional)': tui, 'Web (optional, 1/4)': web }));
  const refuse = async () => {
    throw new Error('HTTP 403');
  };
  await visit(runs, { report: { repeatFailedJobs: refuse } });
  assert.deepEqual(titles(), ['主线 E2E 没通过 · TUI']);
});

await test('fails without a new state when the card is not accepted, so the next run sends it again', async () => {
  const { visit, posted } = world();
  const runs = acp('success', 'failure', 'failure');
  await assert.rejects(visit(runs, { report: { post: async () => { throw new Error('Feishu did not accept the message'); } } }), /did not accept/);
  await visit(runs);
  assert.equal(posted.length, 1);
});

await test('lists the failed E2E cases of the last attempt only, once per case', async () => {
  const result = (attempt, project, title) => ({ platform: 'linux', shard: null, attempt, errors: [], failures: [{ project, title, note: 'expected a reply' }] });
  const lines = await failedCases({ run: { id: 2 }, attempt: 2 }, async () => [result(1, 'web', 'passed when rerun'), result(2, 'acp', 'answers the first prompt'), result(2, 'acp-bare', 'answers the first prompt')]);
  assert.deepEqual(lines, ['· answers the first prompt（acp、acp-bare）：expected a reply']);
});

await test('marks a case the suite limit cut short, so it does not read as a failure of its own', async () => {
  const errors = ['被整体时限停下'];
  const failures = [{ project: 'ACP', title: 'waits for the reply', status: 'interrupted', note: '' }];
  assert.deepEqual(await failedCases({ run: { id: 1 }, attempt: 1 }, async () => [{ attempt: 1, errors, failures }]), ['· waits for the reply（ACP）（被中断）', '· 用例以外的错误：被整体时限停下']);
});

await test('lists the errors in the logs of the failed CI jobs, and names a job whose log says nothing or cannot be read', async () => {
  const logs = {
    '1-1-lint': '\uFEFF2026-12-01T00:00:00.0000000Z \u001B[31m✗ app-boundaries: new violations\u001B[39m\n2026-12-01T00:00:01.0000000Z ✓ guards: OK\n2026-12-01T00:00:01.0000000Z ##[error]Process completed with exit code 1.',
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

await test('watches both workflows by their names, may rerun jobs, and keeps each state under the name the script reads', () => {
  const read = name => readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8');
  const status = read('main-status.yml');
  assert.ok(status.includes(`workflows: [${Object.keys(WATCHED).join(', ')}]`));
  assert.match(status, /\n {2}actions: write\n/);
  for (const [name, { workflow, state }] of Object.entries(WATCHED)) {
    assert.match(read(workflow), new RegExp(`^name: ${name}$`, 'm'));
    assert.ok(status.includes(`'${state}'`));
    assert.ok(status.includes(`--dry-run --workflow ${name}\n`));
  }
  assert.match(read('e2e.yml'), /\n {2}build:\n {4}name: Build \(optional\)\n/);
  assert.equal(read('e2e.yml').match(/if: .*github\.event_name == 'push' && failure\(\).*\n.*\n {8}with:\n {10}name: e2e-results-/g)?.length, 4);
});

function concurrencyOf(eventName, { sha = 'abc', runId = 1, number, action, label, notifyRunId = '', branch = 'main', headBranch, notify = false } = {}) {
  const text = readFileSync(new URL('../.github/workflows/e2e.yml', import.meta.url), 'utf8');
  const block = /\nconcurrency:\n {2}group: (.+)\n {2}cancel-in-progress: (.+)\n/.exec(text);
  assert.ok(block);
  const github = {
    event_name: eventName,
    ref: number === undefined ? `refs/heads/${branch}` : `refs/pull/${number}/merge`,
    ref_name: number === undefined ? branch : `${number}/merge`,
    sha,
    run_id: runId,
    event: { action, label: label === undefined ? undefined : { name: label }, pull_request: number === undefined ? undefined : { number, head: { ref: headBranch ?? `pr-${number}` } } },
  };
  const inputs = { notify_run_id: notifyRunId, notify };
  const evaluate = expression => runInNewContext(expression.replaceAll(/\b(github|inputs)((?:\.\w+)+)/g, (_, root, path) => `${root}${path.replaceAll('.', '?.')}`), { github, inputs });
  const group = block[1].replaceAll(/\$\{\{(.+?)\}\}/g, (_, expression) => evaluate(expression.trim()));
  const cancels = evaluate(/^\$\{\{(.+)\}\}$/.exec(block[2])[1].trim());
  return { group, cancels };
}

await test('shares one main push group that cancels superseded pushes and leaves other runs and pull request labels isolated', () => {
  const pushA = concurrencyOf('push', { sha: 'aaa', runId: 101 });
  const pushB = concurrencyOf('push', { sha: 'bbb', runId: 102 });
  assert.deepEqual([pushA.group, pushA.cancels, pushB.group, pushB.cancels], ['e2e-main-', true, 'e2e-main-', true]);

  const nightly = concurrencyOf('schedule', { sha: 'aaa', runId: 201 });
  assert.equal(nightly.cancels, false);
  assert.notEqual(nightly.group, pushA.group);

  const manual = concurrencyOf('workflow_dispatch', { sha: 'aaa', runId: 301 });
  const manualOther = concurrencyOf('workflow_dispatch', { sha: 'bbb', runId: 302 });
  const card = concurrencyOf('workflow_dispatch', { sha: 'aaa', runId: 401, notifyRunId: '201' });
  assert.deepEqual([manual.cancels, manualOther.cancels, card.cancels], [false, false, false]);
  for (const run of [manual, manualOther, card]) assert.notEqual(run.group, pushA.group);
  assert.equal(new Set([nightly.group, manual.group, manualOther.group, card.group]).size, 4);

  const sync = concurrencyOf('pull_request', { number: 7, action: 'synchronize', runId: 501 });
  const closed = concurrencyOf('pull_request', { number: 7, action: 'closed', runId: 502 });
  const labeled = concurrencyOf('pull_request', { number: 7, action: 'labeled', label: 'e2e', runId: 503 });
  for (const run of [sync, closed, labeled]) {
    assert.equal(run.cancels, true);
    assert.equal(run.group, sync.group);
  }
  const docsLabel = concurrencyOf('pull_request', { number: 7, action: 'labeled', label: 'docs', runId: 504 });
  assert.notEqual(docsLabel.group, sync.group);
  assert.notEqual(docsLabel.group, pushA.group);
});

await test('a manual run on a branch shares its group with pull requests on that branch only, and never cancels a run that reports to Feishu', () => {
  const manual = options => concurrencyOf('workflow_dispatch', { branch: 'fix/a', ...options });
  const older = manual({ runId: 1 });
  const newer = manual({ sha: 'new', runId: 2 });
  assert.deepEqual([newer.group, newer.cancels], [older.group, true]);
  const prOnSameBranch = concurrencyOf('pull_request', { number: 7, branch: 'fix/a', headBranch: 'fix/a', action: 'synchronize' });
  assert.equal(prOnSameBranch.group, older.group);
  assert.equal(prOnSameBranch.cancels, true);
  const others = [manual({ branch: 'fix/b', runId: 3 }), manual({ notify: true, runId: 4 }), manual({ notifyRunId: '9', runId: 5 }), concurrencyOf('workflow_dispatch', { runId: 6 }), concurrencyOf('push'), concurrencyOf('pull_request', { number: 7, action: 'synchronize' })];
  assert.equal(new Set([older, ...others].map(run => run.group)).size, others.length + 1);
  assert.deepEqual([others[1].cancels, others[2].cancels], [false, false]);
});

await test('ignores runs cancelled by a newer push instead of rerunning or reporting them', async () => {
  const { visit, reruns, titles } = world();
  const outcome = await visit([
    { ...push(1, { [ACP]: 'success' }), conclusion: 'success' },
    { ...push(2, { [BUILD]: 'success', [ACP]: 'cancelled' }), conclusion: 'cancelled' },
    { ...push(3, { [ACP]: 'cancelled' }), conclusion: 'cancelled' },
    running(4),
  ]);
  assert.deepEqual([reruns, titles(), outcome.suspects, outcome.broken, outcome.state.red], [[], [], [], [], {}]);
});

await test('keeps red history continuous across a superseded cancellation without counting it as a failed push', async () => {
  const { visit, posted, titles } = world();
  await visit([
    { ...push(1, { [ACP]: 'failure' }), conclusion: 'failure' },
    { ...push(2, { [ACP]: 'cancelled' }), conclusion: 'cancelled' },
    { ...push(3, { [ACP]: 'failure' }), conclusion: 'failure' },
  ]);
  assert.deepEqual(titles(), ['主线 E2E 没通过 · ACP']);
  assert.match(textOf(posted[0]), /ACP：连续 2 次合入都没通过（失败）/);
});

await test('still judges the latest push cancellation and non-cancelled failures as red', async () => {
  const cancelled = world();
  await cancelled.visit([
    { ...push(1, { [ACP]: 'cancelled' }), conclusion: 'cancelled' },
    { ...push(2, { [ACP]: 'cancelled' }), conclusion: 'cancelled' },
  ]);
  assert.deepEqual([cancelled.reruns, cancelled.titles()], [[2], []]);

  const failures = world();
  await failures.visit([
    { ...push(1, { [ACP]: 'failure' }), conclusion: 'failure' },
    { ...push(2, { [ACP]: 'failure' }), conclusion: 'failure' },
    { ...push(3, { [ACP]: 'failure' }), conclusion: 'failure' },
  ]);
  assert.deepEqual(failures.titles(), ['主线 E2E 没通过 · ACP']);
  assert.match(textOf(failures.posted[0]), /连续 3 次合入都没通过/);
});

await test('ignores a superseded cancelled trigger run even when the recent run list omits it', async () => {
  const context = world();
  const earlier = push(1, {});
  const triggerRun = { ...push(2, { [ACP]: 'cancelled' }), conclusion: 'cancelled' };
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
