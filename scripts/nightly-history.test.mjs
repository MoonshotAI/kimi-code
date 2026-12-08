import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { crossNight, downloadHistory, markText, nightIndex, nightRecord, readHistory, RECORD_FILE, statusOn } from './nightly-history.mjs';

const FILE = 'scenarios/conversation/example.spec.ts';

function e2e(platform, cases, failures = cases.filter(entry => entry.status !== 'passed' && entry.status !== 'skipped')) {
  return {
    schema: 2,
    platform,
    shard: null,
    repeatEach: 1,
    status: failures.length === 0 ? 'passed' : 'failed',
    errors: [],
    failures: failures.map(entry => ({ project: entry.projectName.toUpperCase(), projectName: entry.projectName, file: entry.file, title: entry.title, status: entry.status, note: 'boom' })),
    cases,
  };
}

function entry(title, status, projectName = 'tui', repeat = 0) {
  return { projectName, file: FILE, title, repeat, status, duration: 1000 };
}

function night(id, createdAt, results, jobs = [{ name: 'TUI (optional)', conclusion: 'success' }]) {
  return { schema: 1, run: { id, attempt: 1, sha: `sha${id}`, event: 'schedule', createdAt, url: `https://github.com/example/repo/actions/runs/${id}` }, jobs, results };
}

function failureOf(result, title) {
  const failure = result.failures.find(item => item.title === title);
  assert.ok(failure, `no failure titled ${title}`);
  return failure;
}

await test('keeps the run, the finished jobs and the readable results files of a night, and leaves out the running notify job', () => {
  const run = { id: 7, run_attempt: 2, head_sha: 'abc', event: 'schedule', created_at: '2026-12-08T20:07:00Z', html_url: 'https://github.com/example/repo/actions/runs/7' };
  const jobs = [
    { name: 'TUI (optional)', status: 'completed', conclusion: 'failure' },
    { name: 'Notify Feishu about nightly failures', status: 'in_progress', conclusion: null },
  ];
  const tui = e2e('linux', [entry('works', 'failed')]);
  assert.deepEqual(nightRecord({ run, jobs, results: [tui, { unreadable: 'broken.json：Unexpected token' }] }), {
    schema: 1,
    run: { id: 7, attempt: 2, sha: 'abc', event: 'schedule', createdAt: '2026-12-08T20:07:00Z', url: 'https://github.com/example/repo/actions/runs/7' },
    jobs: [{ name: 'TUI (optional)', conclusion: 'failure' }],
    results: [tui],
  });
});

await test('marks a case that failed the last three nights as red three nights in a row, counting tonight', () => {
  const tonight = e2e('linux', [entry('keeps failing', 'failed')]);
  const earlier = [
    night(3, '2026-12-07T20:07:00Z', [e2e('linux', [entry('keeps failing', 'timedOut')])]),
    night(2, '2026-12-06T20:07:00Z', [e2e('linux', [entry('keeps failing', 'failed')])]),
    night(1, '2026-12-05T20:07:00Z', [e2e('linux', [entry('keeps failing', 'passed')])]),
  ];
  const mark = crossNight(earlier.map(nightIndex), tonight, failureOf(tonight, 'keeps failing'));
  assert.deepEqual(mark, { kind: 'persistent', streak: 3, failedNights: 3, ranNights: 4 });
  assert.equal(markText(mark), '连红 3 晚');
});

await test('marks a case that passed the night before and never failed earlier as new, and one that failed some earlier night as flaky', () => {
  const tonight = e2e('linux', [entry('fresh', 'failed'), entry('wobbly', 'failed')]);
  const earlier = [
    night(4, '2026-12-07T20:07:00Z', [e2e('linux', [entry('fresh', 'passed'), entry('wobbly', 'passed')])]),
    night(3, '2026-12-06T20:07:00Z', [e2e('linux', [entry('fresh', 'passed'), entry('wobbly', 'failed')])]),
    night(2, '2026-12-05T20:07:00Z', [e2e('linux', [entry('fresh', 'passed'), entry('wobbly', 'passed')])]),
  ].map(nightIndex);
  const fresh = crossNight(earlier, tonight, failureOf(tonight, 'fresh'));
  const wobbly = crossNight(earlier, tonight, failureOf(tonight, 'wobbly'));
  assert.deepEqual(fresh, { kind: 'new', streak: 1, failedNights: 1, ranNights: 4 });
  assert.equal(markText(fresh), '近 4 晚里新出现');
  assert.deepEqual(wobbly, { kind: 'flaky', streak: 1, failedNights: 2, ranNights: 4 });
  assert.equal(markText(wobbly), '偶发：近 4 晚红 2 晚');
});

await test('treats a night whose results lack the case as not run: it neither breaks a red streak nor counts as a pass', () => {
  const tonight = e2e('linux', [entry('red', 'failed')]);
  const earlier = [
    night(3, '2026-12-07T20:07:00Z', [], [{ name: 'TUI (optional)', conclusion: 'cancelled' }]),
    night(2, '2026-12-06T20:07:00Z', [e2e('linux', [entry('red', 'failed')])]),
    night(1, '2026-12-05T20:07:00Z', [e2e('linux', [entry('red', 'passed')])]),
  ].map(nightIndex);
  assert.deepEqual(crossNight(earlier, tonight, failureOf(tonight, 'red')), { kind: 'persistent', streak: 2, failedNights: 2, ranNights: 3 });
  assert.deepEqual(crossNight([], tonight, failureOf(tonight, 'red')), { kind: 'unknown', streak: 1, failedNights: 1, ranNights: 1 });
  assert.equal(markText({ kind: 'unknown' }), '之前几晚没有它的记录');
});

await test('keeps platforms and projects apart: a pass on another platform or project is not a pass of this case', () => {
  const tonight = e2e('win32', [entry('works', 'failed', 'web')]);
  const earlier = [night(2, '2026-12-07T20:07:00Z', [e2e('linux', [entry('works', 'passed', 'web')]), e2e('win32', [entry('works', 'passed', 'tui')])])].map(nightIndex);
  assert.equal(statusOn(earlier[0], tonight, failureOf(tonight, 'works')), 'absent');
});

await test('counts a night as failed when any repeat of the case failed that night, even if another job ran it green', () => {
  const tonight = e2e('linux', [entry('racy', 'failed')]);
  const repeated = { ...e2e('linux', [entry('racy', 'passed', 'tui', 0), entry('racy', 'failed', 'tui', 1), entry('racy', 'passed', 'tui', 2)]), repeatEach: 3 };
  const earlier = [night(2, '2026-12-07T20:07:00Z', [e2e('linux', [entry('racy', 'passed')]), repeated])].map(nightIndex);
  assert.equal(statusOn(earlier[0], tonight, failureOf(tonight, 'racy')), 'failed');
});

await test('reads a unit test as passed on a night whose results list its file without failing it', () => {
  const unit = (failures, files) => ({ schema: 2, suite: 'unit', platform: 'win32', shard: { current: 1, total: 6 }, status: 'failed', errors: [], failures, files });
  const failing = { project: 'agent-core-v2', file: 'test/a.test.ts', title: 'test/a.test.ts > works', status: 'failed', note: 'boom' };
  const tonight = unit([failing], [{ project: 'agent-core-v2', file: 'test/a.test.ts', passed: 3, failed: 1, skipped: 0 }]);
  const earlier = [
    night(3, '2026-12-07T20:07:00Z', [unit([], [{ project: 'agent-core-v2', file: 'test/a.test.ts', passed: 4, failed: 0, skipped: 0 }])]),
    night(2, '2026-12-06T20:07:00Z', [unit([failing], [{ project: 'agent-core-v2', file: 'test/a.test.ts', passed: 3, failed: 1, skipped: 0 }])]),
    night(1, '2026-12-05T20:07:00Z', [unit([], [{ project: 'agent-core-v2', file: 'test/b.test.ts', passed: 1, failed: 0, skipped: 0 }])]),
  ].map(nightIndex);
  assert.deepEqual(crossNight(earlier, tonight, failing), { kind: 'flaky', streak: 1, failedNights: 2, ranNights: 3 });
});

await test('gives no mark to results that never record passes, such as the engine random sequences, whose seeds change every night', () => {
  const random = { platform: 'linux', shard: null, status: 'failed', errors: [], failures: [{ project: '引擎随机序列 · kimi', title: '种子 7，路径 x', status: 'failed', note: 'boom' }] };
  assert.equal(crossNight([], random, random.failures[0]), undefined);
});

await test('reads the records of earlier nights newest first, once each, and skips files that are not records', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nightly-history-'));
  try {
    const write = (folder, content) => {
      mkdirSync(join(dir, folder), { recursive: true });
      writeFileSync(join(dir, folder, RECORD_FILE), typeof content === 'string' ? content : JSON.stringify(content));
    };
    write('1', night(1, '2026-12-05T20:07:00Z', []));
    write('3', night(3, '2026-12-07T20:07:00Z', []));
    write('3-again', night(3, '2026-12-07T20:07:00Z', []));
    write('2', '{"not":"a record"}');
    write('4', 'not json');
    assert.deepEqual(
      readHistory(dir).map(record => record.run.id),
      [3, 1],
    );
    assert.deepEqual(readHistory(join(dir, 'missing')), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test('downloads the record of each nightly run before this one and goes on past runs that have none', async () => {
  const asked = [];
  const github = {
    recentRuns: async options => {
      asked.push(options);
      return [{ id: 11 }, { id: 10 }, { id: 9 }];
    },
  };
  const downloaded = [];
  const download = (id, target) => {
    if (id === 10) throw new Error('no valid artifacts found to download\nmore detail');
    downloaded.push([id, target]);
  };
  const run = { id: 12, workflow_id: 427, created_at: '2026-12-08T20:07:00Z' };
  const outcomes = await downloadHistory({ github, run, dir: '/history', download });
  assert.deepEqual(asked, [{ workflow: 427, event: 'schedule', currentRunId: 12, createdBefore: '2026-12-08T20:07:00Z', most: 14 }]);
  assert.deepEqual(downloaded, [
    [11, join('/history', '11')],
    [9, join('/history', '9')],
  ]);
  assert.deepEqual(outcomes, [
    { id: 11, downloaded: true },
    { id: 10, downloaded: false, reason: 'no valid artifacts found to download' },
    { id: 9, downloaded: true },
  ]);
});
