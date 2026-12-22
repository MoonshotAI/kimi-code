import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { decide, report, STATE_ARTIFACT, surfacesOf } from './e2e-main-status.mjs';

const REPOSITORY = 'https://github.com/example/repo';

function run(id, jobs) {
  return { id, attempt: 1, event: 'push', sha: `${String(id).padStart(2, '0')}c0ffee0123456789`, url: `${REPOSITORY}/actions/runs/${id}`, createdAt: `2026-12-01T00:${String(id).padStart(2, '0')}:00Z`, jobs: Object.entries(jobs).map(([name, conclusion]) => ({ name, conclusion })) };
}

function acp(...conclusions) {
  return conclusions.map((conclusion, index) => run(index + 1, { 'ACP (optional)': conclusion }));
}

function brokenIn(runs, state) {
  return decide(runs, state).broken.map(({ surface }) => surface);
}

function world(runs, { results = async () => [], commits = async () => ({ status: 'ahead', total: 1, commits: [{ sha: 'abc', subject: 'feat: change the prompt (#77)' }] }) } = {}) {
  const posted = [];
  let state;
  const asked = [];
  return {
    posted,
    asked,
    visit: async (visible, options = {}) => {
      const outcome = await report({
        github: {
          recentRuns: async ({ most }) => runs.slice(0, visible).toReversed().slice(0, most),
          run: async id => {
            const found = runs.find(entry => String(entry.id) === String(id));
            return { id: found.id, run_attempt: 1, head_sha: found.sha, html_url: found.url, event: 'push', created_at: found.createdAt };
          },
          jobs: async id => runs.find(entry => entry.id === id).jobs,
          commitsBetween: async (base, head) => {
            asked.push([base, head]);
            return commits();
          },
        },
        workflow: 'e2e.yml',
        repository: REPOSITORY,
        loadState: async () => state,
        loadResults: results,
        post: async card => {
          posted.push(card);
        },
        ...options,
      });
      state = JSON.parse(JSON.stringify(outcome.state));
      return outcome;
    },
  };
}

function textOf(card) {
  return JSON.stringify(card);
}

await test('treats the shards of a surface as one, and one failed or timed out shard as red', () => {
  const surfaces = surfacesOf(run(1, { 'Web (optional, 1/4)': 'success', 'Web (optional, 2/4)': 'cancelled', 'TUI dom (optional)': 'success', 'Windows web (optional, 1/4)': 'skipped' }).jobs);
  assert.deepEqual([...surfaces].map(([name, { outcome }]) => [name, outcome]), [['Web', 'red'], ['TUI dom', 'green']]);
});

await test('stays silent for one red run and reports the second one in a row, whether it failed or ran out of time', () => {
  assert.deepEqual(brokenIn(acp('success', 'failure')), []);
  assert.deepEqual(brokenIn(acp('success', 'failure', 'success', 'failure')), []);
  assert.deepEqual(brokenIn(acp('success', 'failure', 'failure')), ['ACP']);
  assert.deepEqual(brokenIn(acp('success', 'cancelled', 'failure')), ['ACP']);
  assert.deepEqual(brokenIn(acp('success', 'timed_out', 'cancelled')), ['ACP']);
});

await test('counts only the runs in which the surface ran, so a broken build in between neither hides nor adds a red run', () => {
  assert.deepEqual(brokenIn(acp('failure', 'skipped', 'failure')), ['ACP']);
  assert.deepEqual(brokenIn(acp('success', 'failure', 'skipped')), []);
});

await test('orders runs by when they were pushed, so an older run that finishes late does not reopen a fixed surface', () => {
  assert.deepEqual(brokenIn([...acp('failure', 'failure', 'success')].toReversed()), []);
});

await test('announces a red spell once, tells which commits came before it, and announces the recovery after two green runs', async () => {
  const { visit, posted, asked } = world(acp('success', 'failure', 'failure', 'failure', 'success', 'failure', 'success', 'success', 'success'), {
    results: async () => [{ platform: 'linux', shard: null, errors: [], failures: [{ project: 'acp', title: 'answers the first prompt', note: 'expected a reply' }, { project: 'acp-bare', title: 'answers the first prompt', note: 'expected a reply' }] }],
  });
  const sent = [];
  for (let visible = 1; visible <= 9; visible += 1) {
    await visit(visible, { triage: 'triage-bot' });
    sent.push(posted.length);
  }
  assert.deepEqual(sent, [0, 0, 1, 1, 1, 1, 1, 2, 2]);
  const [red, green] = posted;
  assert.equal(red.header.template, 'red');
  assert.equal(red.header.title.content, '主线 E2E 连续没通过 · ACP');
  assert.match(textOf(red), /ACP：连续 2 次没通过（失败）/);
  assert.match(textOf(red), /answers the first prompt（acp、acp-bare）：expected a reply/);
  assert.match(textOf(red), /#77 feat: change the prompt/);
  assert.match(textOf(red), /@triage-bot /);
  assert.deepEqual(asked, [['01c0ffee0123456789', '02c0ffee0123456789']]);
  assert.equal(green.header.template, 'green');
  assert.match(textOf(green), /ACP：从 12\/1 08:02 的提交开始没通过，现在连续 2 次通过/);
});

await test('announces another surface that breaks during a red spell, and the recovery only once every surface is green', async () => {
  const runs = [['success', 'success'], ['failure', 'success'], ['failure', 'failure'], ['failure', 'failure'], ['success', 'failure'], ['success', 'success'], ['success', 'success']].map(([tui, web], index) => run(index + 1, { 'TUI (optional)': tui, 'Web (optional, 1/4)': web }));
  const { visit, posted } = world(runs);
  for (let visible = 1; visible <= runs.length; visible += 1) await visit(visible);
  assert.deepEqual(posted.map(card => card.header.title.content), ['主线 E2E 连续没通过 · TUI', '主线 E2E 连续没通过 · Web', '主线 E2E 恢复了 · TUI、Web']);
  assert.match(textOf(posted[1]), /还没恢复：TUI/);
});

await test('forgets a surface that no longer runs in builds that worked, so it does not hold back the recovery of the others', () => {
  const since = '2026-11-30T00:00:00Z';
  const green = [1, 2].map(id => run(id, { 'Build (optional)': 'success', 'ACP (optional)': 'success' }));
  const { recovered, state } = decide(green, { red: { ACP: { since }, 'Old surface': { since } }, recovered: [] });
  assert.deepEqual(recovered.map(({ surface }) => surface), ['ACP']);
  assert.deepEqual(state, { red: {}, recovered: [] });
});

await test('does not announce a red surface again after a build outage longer than the runs it reads', async () => {
  const jobs = (build, tests) => ({ 'Build (optional)': build, 'ACP (optional)': tests });
  const runs = [jobs('success', 'success'), jobs('success', 'failure'), jobs('success', 'failure'), ...Array.from({ length: 12 }, () => jobs('failure', 'skipped')), jobs('success', 'failure'), jobs('success', 'failure')].map((conclusions, index) => run(index + 1, conclusions));
  const { visit, posted } = world(runs);
  for (let visible = 1; visible <= runs.length; visible += 1) await visit(visible);
  assert.deepEqual(posted.map(card => card.header.title.content), ['主线 E2E 连续没通过 · ACP', '主线 E2E 连续没通过 · Build']);
});

await test('reads the run that triggered it even when the list does not show it yet', async () => {
  const { visit, posted } = world(acp('success', 'failure', 'failure'));
  await visit(2, { runId: '3' });
  assert.equal(posted.length, 1);
});

await test('still sends the card without cases or commits when they cannot be read', async () => {
  const fail = async () => {
    throw new Error('not available');
  };
  const { visit, posted } = world(acp('success', 'failure', 'failure'), { results: fail, commits: fail });
  await visit(3);
  assert.match(textOf(posted[0]), /没有读到用例级的结果/);
  assert.match(textOf(posted[0]), /没能读到候选提交：not available/);
  const { visit: visitRed, posted: red } = world(acp('failure', 'failure'));
  await visitRed(2);
  assert.match(textOf(red[0]), /最近 12 次合并后运行里没有通过的记录/);
});

await test('fails without a new state when the card is not accepted, so the next run sends it again', async () => {
  const { visit, posted } = world(acp('success', 'failure', 'failure'));
  await assert.rejects(visit(3, { post: async () => { throw new Error('Feishu did not accept the message'); } }), /did not accept/);
  await visit(3);
  assert.equal(posted.length, 1);
});

await test('listens to the E2E workflow by its name and keeps the state under the name the script reads', () => {
  const read = name => readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8');
  const [, e2e] = /^name: (.+)$/m.exec(read('e2e.yml'));
  const status = read('e2e-main-status.yml');
  assert.ok(status.includes(`workflows: [${e2e}]`));
  assert.ok(status.includes(`name: ${STATE_ARTIFACT}\n`));
  assert.match(read('e2e.yml'), /\n {2}build:\n {4}name: Build \(optional\)\n/);
  assert.equal(read('e2e.yml').match(/if: .*github\.event_name == 'push' && failure\(\).*\n.*\n {8}with:\n {10}name: e2e-results-/g)?.length, 4);
});
