import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { isNightlyRun } from './main-history.mjs';
import { crossNight, downloadHistory, markText, nightIndex, nightRecord, RECORD_FILE, statusOn, unknownNight } from './nightly-history.mjs';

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

await test('does not count a red streak across a night whose record could not be read, and says so when no night the case ran comes between it and tonight', () => {
  const tonight = e2e('linux', [entry('red', 'failed'), entry('stuck', 'failed')]);
  const lost = { id: 3, attempt: 1, sha: 'sha3', event: 'schedule', createdAt: '2026-12-07T20:07:00Z', url: 'https://github.com/example/repo/actions/runs/3' };
  const twoNightsAgo = night(2, '2026-12-06T20:07:00Z', [e2e('linux', [entry('red', 'failed'), entry('stuck', 'passed')])]);
  const gap = crossNight([unknownNight(lost), twoNightsAgo].map(nightIndex), tonight, failureOf(tonight, 'red'));
  assert.deepEqual(gap, { kind: 'gap', streak: 1, failedNights: 2, ranNights: 2 });
  assert.equal(markText(gap), '中间缺记录；再往前它跑过的 1 晚里红过 1 晚');
  const withoutIt = night(4, '2026-12-08T20:07:00Z', [e2e('linux', [entry('stuck', 'failed')])]);
  const skipped = crossNight([withoutIt, unknownNight(lost), twoNightsAgo].map(nightIndex), tonight, failureOf(tonight, 'red'));
  assert.deepEqual(skipped, gap);
  assert.equal(markText(skipped), '中间缺记录；再往前它跑过的 1 晚里红过 1 晚');
  const lastNight = night(4, '2026-12-08T20:07:00Z', [e2e('linux', [entry('red', 'failed'), entry('stuck', 'failed')])]);
  const cut = crossNight([lastNight, unknownNight(lost), twoNightsAgo].map(nightIndex), tonight, failureOf(tonight, 'red'));
  assert.deepEqual(cut, { kind: 'persistent', streak: 2, failedNights: 3, ranNights: 3 });
  assert.deepEqual(crossNight([unknownNight(lost)].map(nightIndex), tonight, failureOf(tonight, 'stuck')), { kind: 'unknown', streak: 1, failedNights: 1, ranNights: 1 });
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

function installed(result) {
  return { ...result, source: 'e2e-results-artifacts-linux' };
}

await test('compares a case the release artifact jobs ran on the installed package apart from the same case on the repository build, and a repeat run with the suite run', () => {
  const tonight = e2e('linux', [entry('packaging', 'failed'), entry('racy', 'failed')]);
  const tonightInstalled = installed(e2e('linux', [entry('packaging', 'failed')]));
  const repeated = { ...e2e('linux', [entry('racy', 'passed', 'tui', 0), entry('racy', 'failed', 'tui', 1), entry('racy', 'passed', 'tui', 2)]), repeatEach: 3 };
  const earlier = [
    night(3, '2026-12-07T20:07:00Z', [e2e('linux', [entry('packaging', 'passed'), entry('racy', 'passed')]), installed(e2e('linux', [entry('packaging', 'failed')])), repeated]),
    night(2, '2026-12-06T20:07:00Z', [e2e('linux', [entry('packaging', 'passed'), entry('racy', 'passed')]), installed(e2e('linux', [entry('packaging', 'failed')]))]),
  ].map(nightIndex);
  assert.deepEqual(crossNight(earlier, tonight, failureOf(tonight, 'packaging')), { kind: 'new', streak: 1, failedNights: 1, ranNights: 3 });
  assert.deepEqual(crossNight(earlier, tonightInstalled, failureOf(tonightInstalled, 'packaging')), { kind: 'persistent', streak: 3, failedNights: 3, ranNights: 3 });
  assert.deepEqual(crossNight(earlier, tonight, failureOf(tonight, 'racy')), { kind: 'persistent', streak: 2, failedNights: 2, ranNights: 3 });
});

await test('compares a unit test file the release artifact jobs ran on the installed package apart from the same file in the unit test jobs', () => {
  const failing = { project: 'scenarios', file: 'tests/scenarios/released-sessions.test.ts', title: 'tests/scenarios/released-sessions.test.ts > continues a released session', status: 'failed', note: 'boom' };
  const unit = (failures, counts) => ({ schema: 2, suite: 'unit', platform: 'linux', shard: null, status: failures.length === 0 ? 'passed' : 'failed', errors: [], failures, files: [{ project: 'scenarios', file: failing.file, ...counts }] });
  const tonight = unit([failing], { passed: 6, failed: 1, skipped: 0 });
  const tonightInstalled = installed(unit([failing], { passed: 6, failed: 1, skipped: 0 }));
  const earlier = [night(3, '2026-12-07T20:07:00Z', [unit([], { passed: 7, failed: 0, skipped: 0 }), installed(unit([failing], { passed: 6, failed: 1, skipped: 0 }))])].map(nightIndex);
  assert.deepEqual(crossNight(earlier, tonight, failing), { kind: 'new', streak: 1, failedNights: 1, ranNights: 2 });
  assert.deepEqual(crossNight(earlier, tonightInstalled, failing), { kind: 'persistent', streak: 2, failedNights: 2, ranNights: 2 });
});

await test('compares each release artifact job only with itself, so a first failure on the .nvmrc Node is new while the latest LTS Node keeps failing the case', () => {
  const onLts = result => ({ ...result, source: 'e2e-results-artifacts-linux-node-lts' });
  const tonight = installed(e2e('linux', [entry('replies', 'failed')]));
  const tonightOnLts = onLts(e2e('linux', [entry('replies', 'failed')]));
  const earlier = [
    night(3, '2026-12-07T20:07:00Z', [installed(e2e('linux', [entry('replies', 'passed')])), onLts(e2e('linux', [entry('replies', 'failed')]))]),
    night(2, '2026-12-06T20:07:00Z', [installed(e2e('linux', [entry('replies', 'passed')])), onLts(e2e('linux', [entry('replies', 'failed')]))]),
  ].map(nightIndex);
  assert.deepEqual(crossNight(earlier, tonight, failureOf(tonight, 'replies')), { kind: 'new', streak: 1, failedNights: 1, ranNights: 3 });
  assert.deepEqual(crossNight(earlier, tonightOnLts, failureOf(tonightOnLts, 'replies')), { kind: 'persistent', streak: 3, failedNights: 3, ranNights: 3 });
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

await test('does not read a unit test as passed on a night its file ran no test, such as when the file failed to import', () => {
  const unit = (failures, counts, errors = []) => ({ schema: 2, suite: 'unit', platform: 'win32', shard: { current: 1, total: 6 }, status: 'failed', errors, failures, files: [{ project: 'agent-core-v2', file: 'test/a.test.ts', ...counts }] });
  const failing = { project: 'agent-core-v2', file: 'test/a.test.ts', title: 'test/a.test.ts > works', status: 'failed', note: 'boom' };
  const tonight = unit([failing], { passed: 3, failed: 1, skipped: 0 });
  const earlier = [
    night(3, '2026-12-07T20:07:00Z', [unit([], { passed: 0, failed: 0, skipped: 0 }, ['agent-core-v2 test/a.test.ts：Error: import broke'])]),
    night(2, '2026-12-06T20:07:00Z', [unit([failing], { passed: 3, failed: 1, skipped: 0 })]),
  ].map(nightIndex);
  assert.equal(statusOn(earlier[0], tonight, failing), 'absent');
  const mark = crossNight(earlier, tonight, failing);
  assert.equal(mark.kind, 'persistent');
  assert.equal(mark.streak, 2);
});

await test('reads a performance test as passed on a night whose performance results list its file, and keeps it apart from the unit tests', () => {
  const vitest = (suite, failures, counts) => ({ schema: 2, suite, platform: 'linux', shard: null, status: failures.length === 0 ? 'passed' : 'failed', errors: [], failures, files: [{ project: 'scenarios-perf', file: 'long-session.perf.ts', ...counts }] });
  const failing = { project: 'scenarios-perf', file: 'long-session.perf.ts', title: 'long-session.perf.ts > long session performance > reopens quickly', status: 'failed', note: 'AssertionError: boom' };
  const tonight = vitest('perf', [failing], { passed: 1, failed: 1, skipped: 0 });
  const earlier = [
    night(3, '2026-12-07T20:07:00Z', [vitest('unit', [], { passed: 2, failed: 0, skipped: 0 })]),
    night(2, '2026-12-06T20:07:00Z', [vitest('perf', [], { passed: 2, failed: 0, skipped: 0 })]),
  ].map(nightIndex);
  assert.equal(statusOn(earlier[0], tonight, failing), 'absent');
  assert.equal(statusOn(earlier[1], tonight, failing), 'passed');
  assert.deepEqual(crossNight(earlier, tonight, failing), { kind: 'new', streak: 1, failedNights: 1, ranNights: 2 });
});

await test('gives no mark to results that never record passes, such as the engine random sequences, whose seeds change every night', () => {
  const random = { platform: 'linux', shard: null, status: 'failed', errors: [], failures: [{ project: '引擎随机序列 · kimi', title: '种子 7，路径 x', status: 'failed', note: 'boom' }] };
  assert.equal(crossNight([], random, random.failures[0]), undefined);
});

await test('downloads and reads the record of each nightly run before this one, and keeps a night it cannot read as unknown, with the reason', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nightly-history-'));
  try {
    const asked = [];
    const runs = [11, 10, 9, 8, 7].map(id => ({ id, attempt: 1, sha: `sha${id}`, event: 'schedule', createdAt: `2026-12-0${id - 6}T20:07:00Z`, url: `https://github.com/example/repo/actions/runs/${id}` }));
    const github = {
      recentRuns: async options => {
        asked.push(options);
        return runs;
      },
    };
    const download = (id, target) => {
      if (id === 10) throw Object.assign(new Error('Command failed: gh run download 10'), { status: 1, stderr: Buffer.from('no artifact matches any of the names or patterns provided\n') });
      if (id === 8) throw Object.assign(new Error('spawnSync gh ETIMEDOUT'), { code: 'ETIMEDOUT', stderr: Buffer.from('partial') });
      mkdirSync(target, { recursive: true });
      writeFileSync(join(target, RECORD_FILE), id === 9 ? 'not json' : JSON.stringify(night(id === 7 ? 6 : id, '2026-12-05T20:07:00Z', [])));
    };
    const run = { id: 12, workflow_id: 427, created_at: '2026-12-08T20:07:00Z' };
    const { nights, problems } = await downloadHistory({ github, run, dir, download });
    assert.deepEqual(asked, [{ workflow: 427, event: 'schedule', currentRunId: 12, createdBefore: '2026-12-08T20:07:00Z', most: 13, match: isNightlyRun }]);
    assert.deepEqual(nights[0], night(11, '2026-12-05T20:07:00Z', []));
    assert.deepEqual(nights.slice(1), runs.slice(1).map(unknownNight));
    assert.equal(problems.length, 1);
    assert.match(problems[0], /^前 5 次定时运行里有 4 次的记录没读到：no artifact matches any of the names or patterns provided；[^；]*JSON[^；]*；……$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test('reports nothing when every earlier record was read, and names a timeout or a record of another run as the reason', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nightly-history-'));
  try {
    const runs = [5, 4].map(id => ({ id, attempt: 1, sha: `sha${id}`, event: 'schedule', createdAt: `2026-12-0${id}T20:07:00Z`, url: `https://github.com/example/repo/actions/runs/${id}` }));
    const github = { recentRuns: async () => runs };
    const record = recorded => (id, target) => {
      mkdirSync(target, { recursive: true });
      writeFileSync(join(target, RECORD_FILE), JSON.stringify(night(recorded ?? id, '2026-12-05T20:07:00Z', [])));
    };
    const run = { id: 6, workflow_id: 427, created_at: '2026-12-06T20:07:00Z' };
    const clean = await downloadHistory({ github, run, dir: join(dir, 'clean'), download: record() });
    assert.deepEqual(clean.problems, []);
    assert.deepEqual(
      clean.nights.map(item => item.run.id),
      [5, 4],
    );
    const timeout = () => {
      throw Object.assign(new Error('spawnSync gh ETIMEDOUT'), { code: 'ETIMEDOUT' });
    };
    assert.deepEqual((await downloadHistory({ github, run, dir: join(dir, 'slow'), download: timeout })).problems, ['前 2 次定时运行里有 2 次的记录没读到：下载超时']);
    assert.deepEqual((await downloadHistory({ github, run, dir: join(dir, 'mixed'), download: record(3) })).problems, [
      '前 2 次定时运行里有 2 次的记录没读到：night.json 记的是运行 3，不是运行 5；night.json 记的是运行 3，不是运行 4',
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test('a sibling result cannot prove a unit test passed when its file has skips or the process failed outside a case', () => {
  const failure = { project: 'desktop', file: 'a.test.ts', title: 'a.test.ts > first', status: 'failed' };
  const unit = { suite: 'unit', platform: 'linux', failures: [failure], files: [], errors: [], status: 'failed' };
  const file = { project: 'desktop', file: 'a.test.ts', passed: 1, failed: 0, skipped: 0 };
  for (const previous of [
    { ...unit, failures: [], errors: ['Vitest exited abnormally'], files: [file] },
    { ...unit, status: 'passed', failures: [], files: [{ ...file, skipped: 1 }] },
    { ...unit, failures: [{ ...failure, title: 'a.test.ts > second' }], files: [{ ...file, passed: 0, failed: 1 }] },
  ]) {
    const index = nightIndex(night(1, '2026-12-15T20:07:00Z', [previous]));
    assert.equal(statusOn(index, unit, failure), 'unknown');
    assert.deepEqual(crossNight([index], unit, failure), { kind: 'unknown', streak: 1, failedNights: 1, ranNights: 1 });
  }
  const index = nightIndex(night(1, '2026-12-15T20:07:00Z', [{ ...unit, errors: ['late exit'], files: [{ ...file, failed: 1 }] }]));
  assert.equal(statusOn(index, unit, failure), 'failed');
});

await test('a unit run without modules breaks the streak only when the process failed', () => {
  const failure = { project: 'desktop', file: 'first.test.ts', title: 'first.test.ts > example', status: 'failed' };
  const unit = { suite: 'unit', platform: 'linux', failures: [], files: [], errors: [], status: 'passed' };
  const failed = { ...unit, status: 'failed', errors: ['Vitest process exited with code 1'] };
  const indexOf = (...reports) => nightIndex(night(1, '2026-12-15T20:07:00Z', reports));
  assert.equal(statusOn(indexOf(unit), unit, failure), 'absent');
  assert.equal(statusOn(indexOf(failed), unit, failure), 'unknown');
  assert.equal(statusOn(indexOf(failed), { ...unit, platform: 'win32' }, failure), 'absent');
  assert.equal(statusOn(indexOf(failed), { ...unit, suite: 'perf' }, failure), 'absent');
  const otherShard = { ...unit, files: [{ project: 'desktop', file: 'first.test.ts', passed: 1, failed: 0, skipped: 0 }] };
  assert.equal(statusOn(indexOf(failed, otherShard), unit, failure), 'passed');
});

await test('a new failure with a precise identity cannot use a legacy file count as proof it passed', () => {
  const failure = { project: 'desktop', file: 'a.test.ts', title: 'a.test.ts > added today', status: 'failed' };
  const counts = { project: 'desktop', file: 'a.test.ts', passed: 1, failed: 0, skipped: 0 };
  const legacy = { suite: 'perf', platform: 'linux', failures: [], files: [counts], errors: [], status: 'passed' };
  const current = { ...legacy, status: 'failed', failures: [failure], files: [{ ...counts, failed: 1, passed: 0, passedIds: [] }] };
  const earlier = nightIndex({ results: [legacy] });
  assert.equal(statusOn(earlier, current, failure), 'unknown');
  assert.equal(statusOn(nightIndex({ results: [current] }), current, failure), 'failed');
  assert.equal(crossNight([earlier], current, failure).kind, 'unknown');
});

await test('never downloads daytime schedule runs as nightly history, so daytime runs do not create missing nights', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nightly-history-mixed-'));
  try {
    const apiRuns = [];
    for (let day = 1; day <= 9; day += 1) {
      const d = String(day).padStart(2, '0');
      apiRuns.push({ id: day * 10 + 2, run_attempt: 1, status: 'completed', conclusion: 'success', event: 'schedule', head_sha: `day-evening-${day}`, html_url: `u${day}`, created_at: `2026-12-${d}T10:35:00Z` });
      apiRuns.push({ id: day * 10 + 1, run_attempt: 1, status: 'completed', conclusion: 'success', event: 'schedule', head_sha: `day-noon-${day}`, html_url: `u${day}`, created_at: `2026-12-${d}T05:35:00Z` });
      apiRuns.push({ id: day * 10, run_attempt: 1, status: 'completed', conclusion: 'success', event: 'schedule', head_sha: `sha${day * 10}`, html_url: `u${day}`, created_at: `2026-12-${d}T20:08:00Z` });
    }
    apiRuns.reverse();
    const downloaded = [];
    const github = {
      recentRuns: async options => apiRuns
        .filter(entry => entry.event === options.event && entry.created_at < options.createdBefore)
        .map(entry => ({ id: entry.id, attempt: 1, sha: entry.head_sha, url: entry.html_url, event: entry.event, createdAt: entry.created_at, completed: true, conclusion: entry.conclusion }))
        .filter(entry => (options.match === undefined || options.match(entry)))
        .slice(0, options.most),
    };
    const download = (id, target) => {
      downloaded.push(id);
      mkdirSync(target, { recursive: true });
      writeFileSync(join(target, RECORD_FILE), JSON.stringify(night(id, `2026-12-${String(Math.floor(id / 10)).padStart(2, '0')}T20:08:00Z`, [])));
    };
    const { nights, problems } = await downloadHistory({ github, run: { id: 999, workflow_id: 427, created_at: '2026-12-10T20:08:00Z' }, dir, download });
    assert.deepEqual(problems, []);
    assert.equal(nights.length, 9);
    assert.ok(nights.every(item => item.missing !== true));
    assert.ok(downloaded.every(id => id % 10 === 0));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
