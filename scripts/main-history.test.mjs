import assert from 'node:assert/strict';
import { test } from 'node:test';

import { commitsBetween, isNightlyRun, newestMainArtifactRun, recentRuns } from './main-history.mjs';

function answering(responses) {
  const asked = [];
  const get = async path => {
    asked.push(path);
    if (!responses.has(path)) throw new Error(`GET ${path} failed with HTTP 404: Not Found`);
    return responses.get(path);
  };
  return { asked, get };
}

const runs = [
  { id: 9, event: 'push', head_sha: 'current', html_url: 'run-9' },
  { id: 8, event: 'workflow_dispatch', head_sha: 'manual', html_url: 'run-8' },
  { id: 7, event: 'schedule', head_sha: 'nightly', html_url: 'run-7' },
  { id: 6, event: 'push', head_sha: 'merged', html_url: 'run-6' },
];

await test('lists the newest runs of one event on main before a given time, leaving out the current run, with what reading their jobs needs', async () => {
  const path = `repos/o/r/actions/workflows/427/runs?branch=main&event=schedule&per_page=3&created=${encodeURIComponent('<2026-11-26T20:15:49Z')}`;
  const listed = [
    { id: 10, run_attempt: 1, status: 'completed', conclusion: 'success', event: 'schedule', head_sha: 'tonight', html_url: 'run-10', created_at: '2026-11-26T20:15:00Z' },
    { id: 7, run_attempt: 2, status: 'completed', conclusion: 'success', event: 'schedule', head_sha: 'nightly', html_url: 'run-7', created_at: '2026-11-25T20:15:00Z' },
    { id: 5, run_attempt: 1, status: 'in_progress', conclusion: null, event: 'schedule', head_sha: 'older', html_url: 'run-5', created_at: '2026-11-24T20:15:00Z' },
  ];
  const { asked, get } = answering(new Map([[path, { workflow_runs: listed }]]));
  assert.deepEqual(await recentRuns({ get, repo: 'o/r', workflow: 427, event: 'schedule', currentRunId: '10', createdBefore: '2026-11-26T20:15:49Z', most: 2 }), [
    { id: 7, attempt: 2, sha: 'nightly', url: 'run-7', event: 'schedule', createdAt: '2026-11-25T20:15:00Z', completed: true, conclusion: 'success' },
    { id: 5, attempt: 1, sha: 'older', url: 'run-5', event: 'schedule', createdAt: '2026-11-24T20:15:00Z', completed: false, conclusion: null },
  ]);
  assert.deepEqual(asked, [path]);
});

await test('asks only for passing runs when told to, and keeps no more than asked for', async () => {
  const path = 'repos/o/r/actions/workflows/e2e.yml/runs?branch=main&event=push&per_page=2&status=success';
  const { get } = answering(new Map([[path, { workflow_runs: [runs[0], runs[3]].map(entry => ({ ...entry, run_attempt: 1, created_at: 'x' })) }]]));
  assert.deepEqual((await recentRuns({ get, repo: 'o/r', workflow: 'e2e.yml', event: 'push', status: 'success', currentRunId: '1', most: 1 })).map(entry => entry.id), [9]);
});

await test('lists the commits between two shas with their first line, and how many there are in all', async () => {
  const { get } = answering(
    new Map([
      [
        'repos/o/r/compare/aaa...bbb',
        {
          status: 'ahead',
          total_commits: 300,
          commits: [
            { sha: 'c1', author: { login: 'octocat' }, commit: { message: 'fix: one (#11)\n\nmore detail', author: { name: 'Octo Cat' } } },
            { sha: 'c2', author: null, commit: { message: 'feat: two', author: { name: 'Mona' } } },
          ],
        },
      ],
      ['repos/o/r/compare/bbb...bbb', { status: 'identical', total_commits: 0, commits: [] }],
      ['repos/o/r/compare/old...new', { commits: [{ sha: 'c3', author: null, commit: { message: 'docs: three', author: { name: 'Mona' } } }] }],
    ]),
  );
  assert.deepEqual(await commitsBetween({ get, repo: 'o/r', base: 'aaa', head: 'bbb' }), {
    status: 'ahead',
    total: 300,
    commits: [
      { sha: 'c1', subject: 'fix: one (#11)', author: 'octocat' },
      { sha: 'c2', subject: 'feat: two', author: 'Mona' },
    ],
  });
  assert.deepEqual(await commitsBetween({ get, repo: 'o/r', base: 'bbb', head: 'bbb' }), { status: 'identical', total: 0, commits: [] });
  assert.deepEqual(await commitsBetween({ get, repo: 'o/r', base: 'old', head: 'new' }), { status: undefined, total: 1, commits: [{ sha: 'c3', subject: 'docs: three', author: 'Mona' }] });
  await assert.rejects(commitsBetween({ get, repo: 'o/r', base: 'x', head: 'y' }), /GET repos\/o\/r\/compare\/x\.\.\.y failed with HTTP 404/);
});

await test('finds the run on main that kept an artifact last, not an expired one or one from a fork whose branch is called main', async () => {
  const kept = (id, createdAt, changes = {}) => ({ expired: false, created_at: createdAt, workflow_run: { id, head_branch: 'main', repository_id: 1, head_repository_id: 1, ...changes.run }, ...changes.artifact });
  const { get } = answering(new Map([
    ['repos/o/r/actions/artifacts?name=state&per_page=20', { artifacts: [
      kept(1, '2026-12-01T00:00:00Z'),
      kept(2, '2026-12-02T00:00:00Z'),
      kept(3, '2026-12-03T00:00:00Z', { run: { head_repository_id: 2 } }),
      kept(4, '2026-12-03T00:00:00Z', { run: { head_branch: 'topic' } }),
      kept(5, '2026-12-03T00:00:00Z', { artifact: { expired: true } }),
    ] }],
    ['repos/o/r/actions/artifacts?name=none&per_page=20', { artifacts: [] }],
  ]));
  assert.equal(await newestMainArtifactRun({ get, repo: 'o/r', name: 'state' }), 2);
  assert.equal(await newestMainArtifactRun({ get, repo: 'o/r', name: 'none' }), undefined);
});

await test('filters schedule runs by the nightly window before taking the newest most entries', async () => {
  assert.equal(isNightlyRun({ createdAt: '2026-12-23T20:07:00Z' }), true);
  assert.equal(isNightlyRun({ createdAt: '2026-12-23T20:14:45Z' }), true);
  assert.equal(isNightlyRun({ createdAt: '2026-12-24T05:35:00Z' }), false);
  assert.equal(isNightlyRun({ createdAt: '2026-12-24T10:35:00Z' }), false);

  const apiRuns = [
    { id: 106, run_attempt: 1, status: 'completed', conclusion: 'success', event: 'schedule', head_sha: 'day-1835', created_at: '2026-12-24T10:36:00Z' },
    { id: 105, run_attempt: 1, status: 'completed', conclusion: 'success', event: 'schedule', head_sha: 'day-1335', created_at: '2026-12-24T05:40:00Z' },
    { id: 104, run_attempt: 1, status: 'completed', conclusion: 'success', event: 'schedule', head_sha: 'night2', created_at: '2026-12-23T20:12:00Z' },
    { id: 103, run_attempt: 1, status: 'completed', conclusion: 'success', event: 'schedule', head_sha: 'day-1835-prev', created_at: '2026-12-22T10:36:00Z' },
    { id: 102, run_attempt: 1, status: 'completed', conclusion: 'failure', event: 'schedule', head_sha: 'night1', created_at: '2026-12-22T20:09:00Z' },
  ];
  const asked = [];
  const get = async path => {
    asked.push(path);
    return { workflow_runs: apiRuns };
  };
  const nights = await recentRuns({ get, repo: 'o/r', workflow: 'e2e.yml', event: 'schedule', most: 2, match: isNightlyRun });
  assert.deepEqual(nights.map(run => run.sha), ['night2', 'night1']);
  assert.match(asked[0], /per_page=100/);
});
