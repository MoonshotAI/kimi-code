import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { resultPart, unknownNight } from './nightly-history.mjs';
import { FINDER_JOBS, greenNight, readMetricDocuments, scorecard, scorecardMarkdown } from './nightly-scorecard.mjs';

const FILE = 'scenarios/conversation/example.spec.ts';

function entry(title, status, extra = {}) {
  return { projectName: 'web', file: FILE, title, repeat: 0, status, duration: 1000, ...extra };
}

function e2e(platform, cases) {
  const failures = cases.filter(item => item.status === 'failed' || item.status === 'timedOut').map(item => ({ project: 'Web', projectName: item.projectName, file: item.file, title: item.title, status: item.status, note: 'boom' }));
  return { schema: 2, platform, shard: null, repeatEach: 1, status: failures.length === 0 ? 'passed' : 'failed', errors: [], failures, cases };
}

function night(id, day, results, jobs) {
  return { schema: 1, run: { id, attempt: 1, sha: `sha${id}`, event: 'schedule', createdAt: `2026-12-0${day}T20:07:00Z`, url: `https://github.com/example/repo/actions/runs/${id}` }, jobs, results };
}

const green = [{ name: 'Web (optional, 1/4)', conclusion: 'success' }];
const red = [{ name: 'Web (optional, 1/4)', conclusion: 'failure' }];

function find(card, name, labels = {}) {
  const found = card.metrics.filter(item => item.name === name && Object.entries(labels).every(([key, value]) => item.labels[key] === value));
  assert.equal(found.length, 1, `expected one ${name} ${JSON.stringify(labels)}, found ${found.length}`);
  return found[0].value;
}

await test('counts a night green when every suite job passed or was skipped, whatever the finder jobs found', () => {
  assert.equal(greenNight(night(1, 1, [], [{ name: 'Web (optional, 1/4)', conclusion: 'success' }, { name: 'Windows acp (optional)', conclusion: 'skipped' }])), true);
  assert.equal(greenNight(night(1, 1, [], [{ name: 'Engine random sequences', conclusion: 'failure' }, { name: 'Repeat cases three times (optional, web)', conclusion: 'failure' }, { name: 'Performance (optional)', conclusion: 'failure' }])), true);
  assert.equal(greenNight(night(1, 1, [], [{ name: 'Windows unit tests / shard 2/6', conclusion: 'failure' }])), false);
  assert.equal(greenNight(night(1, 1, [], [{ name: 'Build (optional)', conclusion: 'cancelled' }])), false);
});

await test('matches the names the E2E workflow gives the jobs that only look for new problems', () => {
  const workflow = readFileSync(new URL('../.github/workflows/e2e.yml', import.meta.url), 'utf8');
  const names = [...workflow.matchAll(/^ {4}name: (.+)$/gm)].map(match => match[1]);
  for (const finder of FINDER_JOBS) assert.ok(names.some(name => name.startsWith(finder)), `no job in e2e.yml is named ${finder}`);
});

await test('scores tonight against the earlier nights: green nights, the red streak, pass rates per platform and cases that went both ways', () => {
  const record = night(5, 8, [e2e('linux', [entry('a', 'passed'), entry('b', 'failed'), entry('c', 'skipped')]), e2e('win32', [entry('a', 'passed'), entry('b', 'passed')])], red);
  const history = [
    night(4, 7, [e2e('linux', [entry('a', 'passed'), entry('b', 'failed')])], red),
    night(3, 6, [e2e('linux', [entry('a', 'failed'), entry('b', 'passed')])], green),
    night(2, 5, [e2e('linux', [entry('a', 'passed'), entry('b', 'passed')])], green),
  ];
  const card = scorecard({ record, history });
  assert.equal(find(card, 'nightly.green'), 0);
  assert.equal(find(card, 'nightly.green_nights'), 2);
  assert.equal(find(card, 'nightly.green_rate'), 0.5);
  assert.equal(find(card, 'nightly.red_streak'), 2);
  assert.equal(find(card, 'e2e.cases.ran', { platform: 'linux' }), 2);
  assert.equal(find(card, 'e2e.cases.failed', { platform: 'linux' }), 1);
  assert.equal(find(card, 'e2e.cases.pass_rate', { platform: 'linux' }), 0.5);
  assert.equal(find(card, 'e2e.cases.pass_rate', { platform: 'win32' }), 1);
  assert.equal(find(card, 'e2e.cases.unstable'), 2);
  assert.equal(find(card, 'e2e.cases.unstable_rate'), 2 / 4);
  assert.equal(find(card, 'nightly.failures', { mark: 'persistent' }), 1);
  assert.equal(find(card, 'nightly.failures', { mark: 'new' }), 0);
  assert.equal(card.headline, '记分卡：近 4 晚全绿 2 晚（目标 80%）；已连红 2 晚；今晚 E2E 用例通过率 Linux 50%、Windows 100%；近 4 晚时红时绿的用例 2 条');
  assert.deepEqual(
    card.nights.map(item => [item.id, item.green]),
    [
      [5, false],
      [4, false],
      [3, true],
      [2, true],
    ],
  );
});

await test('keeps the repeat jobs out of the pass rates and the cases that went both ways, and counts what they found apart', () => {
  const timing = value => ({ metrics: [{ name: 'startup.web.ready', value, unit: 'ms', kind: 'wallclock', baseline: null, labels: {} }] });
  const suite = e2e('linux', [entry('racy', 'passed', timing(900)), entry('calm', 'passed')]);
  const repeated = { ...e2e('linux', [entry('racy', 'passed', timing(950)), entry('racy', 'failed', { repeat: 1 }), entry('racy', 'passed', { repeat: 2 }), entry('calm', 'passed'), entry('calm', 'passed', { repeat: 1 }), entry('calm', 'passed', { repeat: 2 })]), repeatEach: 3 };
  const history = [night(4, 7, [e2e('linux', [entry('racy', 'passed'), entry('calm', 'passed')])], green)];
  const card = scorecard({ record: night(5, 8, [suite, repeated], green), history });
  assert.equal(find(card, 'e2e.cases.ran', { platform: 'linux' }), 2);
  assert.equal(find(card, 'e2e.cases.failed', { platform: 'linux' }), 0);
  assert.equal(find(card, 'e2e.cases.pass_rate', { platform: 'linux' }), 1);
  assert.equal(find(card, 'e2e.cases.unstable'), 0);
  assert.equal(find(card, 'e2e.repeat.cases.ran', { platform: 'linux' }), 2);
  assert.equal(find(card, 'e2e.repeat.cases.failed', { platform: 'linux' }), 1);
  assert.deepEqual(
    card.metrics.filter(item => item.name === 'startup.web.ready').map(item => [item.value, item.labels.part]),
    [
      [900, 'e2e'],
      [950, 'repeat'],
    ],
  );
});

await test('puts each result in one part of the card, and counts the suite pass rate and the unit tests only from their own parts', () => {
  const unit = { schema: 2, suite: 'unit', platform: 'win32', shard: null, status: 'passed', errors: [], failures: [], files: [] };
  assert.equal(resultPart(unit), 'unit');
  assert.equal(resultPart({ ...unit, suite: 'perf', platform: 'linux' }), 'perf');
  assert.equal(resultPart({ ...e2e('linux', []), repeatEach: 3 }), 'repeat');
  assert.equal(resultPart(e2e('linux', [])), 'e2e');
  assert.equal(resultPart({ platform: 'linux', shard: null, errors: [], failures: [] }), 'e2e');
});

await test('puts what the release artifact jobs ran in a part of its own, out of the E2E pass rates and the unit test counts', () => {
  const smoke = { suite: 'artifacts', platform: 'linux', shard: null, status: 'failed', errors: [], failures: [{ project: 'cli-packed', file: 'kimi-code.tgz', title: 'starts', status: 'failed', note: 'boom' }] };
  const installed = { ...e2e('linux', [entry('a', 'failed')]), source: 'e2e-results-artifacts-linux' };
  const released = { schema: 2, suite: 'unit', platform: 'linux', shard: null, status: 'failed', errors: [], failures: [], files: [{ project: 'scenarios', file: 'tests/scenarios/released-sessions.test.ts', passed: 6, failed: 1, skipped: 0 }], source: 'e2e-results-artifacts-linux' };
  assert.deepEqual(
    [smoke, installed, released].map(result => resultPart(result)),
    ['artifacts', 'artifacts', 'artifacts'],
  );
  assert.equal(resultPart({ ...e2e('linux', []), source: 'e2e-results-tui' }), 'e2e');
  const card = scorecard({ record: night(5, 8, [e2e('linux', [entry('a', 'passed')]), smoke, installed, released], red), history: [] });
  assert.equal(find(card, 'e2e.cases.ran', { platform: 'linux' }), 1);
  assert.equal(find(card, 'e2e.cases.failed', { platform: 'linux' }), 0);
  assert.deepEqual(
    card.metrics.filter(item => item.name.startsWith('unit.')),
    [],
  );
});

await test('leaves a night whose record could not be read out of the green rate, and ends the red streak there', () => {
  const lost = unknownNight({ id: 3, attempt: 1, sha: 'sha3', event: 'schedule', createdAt: '2026-12-06T20:07:00Z', url: 'https://github.com/example/repo/actions/runs/3' });
  const record = night(5, 8, [e2e('linux', [entry('a', 'failed')])], red);
  const history = [night(4, 7, [e2e('linux', [entry('a', 'failed')])], red), lost, night(2, 5, [e2e('linux', [entry('a', 'failed')])], red)];
  const card = scorecard({ record, history, problems: ['前 3 次定时运行里有 1 次的记录没读到：下载超时'] });
  assert.equal(find(card, 'nightly.green_nights', { nights: '3' }), 0);
  assert.equal(find(card, 'nightly.green_rate', { nights: '3' }), 0);
  assert.equal(find(card, 'nightly.red_streak'), 2);
  assert.equal(find(card, 'nightly.failures', { mark: 'persistent' }), 1);
  assert.deepEqual(
    card.nights.map(item => [item.id, item.green]),
    [
      [5, false],
      [4, false],
      [3, null],
      [2, false],
    ],
  );
  assert.equal(card.headline, '记分卡：近 3 晚全绿 0 晚（目标 80%）；已连红 2 晚；今晚 E2E 用例通过率 Linux 0%；近 3 晚时红时绿的用例 0 条；1 次历史记录缺失');
  assert.match(scorecardMarkdown(card), /\n前几晚：2026-12-08 红，2026-12-07 红，2026-12-06 没有记录，2026-12-05 红\n/);
});

await test('looks at no more than fourteen nights, tonight included', () => {
  const history = Array.from({ length: 20 }, (_, index) => night(100 - index, 1, [], green));
  const card = scorecard({ record: night(200, 8, [], red), history });
  assert.equal(card.nights.length, 14);
  assert.equal(find(card, 'nightly.green_nights'), 13);
});

await test('counts the Windows unit tests by file, and carries the metrics that cases and other jobs hand in', () => {
  const unit = { schema: 2, suite: 'unit', platform: 'win32', shard: { current: 1, total: 6 }, status: 'failed', errors: [], failures: [], files: [{ project: 'core', file: 'test/a.test.ts', passed: 5, failed: 1, skipped: 2 }, { project: 'core', file: 'test/b.test.ts', passed: 3, failed: 0, skipped: 0 }] };
  const timed = e2e('linux', [entry('a', 'passed', { metrics: [{ name: 'startup.tui.ready', value: 1.4, unit: 'ratio', kind: 'ratio', baseline: 1, labels: { against: '2.9.1' } }] })]);
  const coverage = { schema: 1, source: 'unit-coverage', commit: 'sha5', platform: 'linux', metrics: [{ name: 'unit.coverage.lines', value: 0.61, unit: 'ratio', kind: 'ratio', baseline: null, labels: { package: 'packages/core' } }] };
  const perf = { schema: 2, suite: 'perf', platform: 'linux', shard: null, status: 'passed', errors: [], failures: [], files: [{ project: 'scenarios-perf', file: 'long-session.perf.ts', passed: 2, failed: 0, skipped: 0 }] };
  const card = scorecard({ record: night(5, 8, [unit, timed, perf], green), history: [], metricDocuments: [coverage], problems: ['broken.json：不是 schema 1 的指标文件'] });
  assert.equal(find(card, 'unit.files.ran', { platform: 'win32' }), 2);
  assert.deepEqual(card.metrics.filter(item => item.name === 'unit.files.ran').map(item => item.labels.platform), ['win32']);
  assert.equal(find(card, 'unit.tests.ran', { platform: 'win32' }), 9);
  assert.equal(find(card, 'unit.tests.failed', { platform: 'win32' }), 1);
  assert.deepEqual(
    card.metrics.find(item => item.name === 'startup.tui.ready'),
    { name: 'startup.tui.ready', value: 1.4, unit: 'ratio', kind: 'ratio', baseline: 1, labels: { against: '2.9.1', platform: 'linux', project: 'web', file: FILE, title: 'a', repeat: '0', part: 'e2e' } },
  );
  assert.deepEqual(card.metrics.find(item => item.name === 'unit.coverage.lines').labels, { package: 'packages/core', source: 'unit-coverage', platform: 'linux' });
  const markdown = scorecardMarkdown(card);
  assert.match(markdown, /^## 每晚记分卡\n/);
  assert.match(markdown, /\| `unit\.tests\.failed` \| platform=win32 \| 1 tests \|/);
  assert.match(markdown, /- e2e · startup\.tui\.ready：1 条/);
  assert.match(markdown, /- unit-coverage · unit\.coverage\.lines：1 条/);
  assert.match(markdown, /没读全的数据：\n\n- broken\.json：不是 schema 1 的指标文件/);
  assert.match(card.headline, /；有 1 项数据没读全，见运行页摘要$/);
});

await test('reads the metric files jobs upload, and reports files and metrics that do not follow the format instead of dropping them silently', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nightly-scorecard-'));
  try {
    const write = (name, content) => {
      mkdirSync(join(dir, name.split('/')[0]), { recursive: true });
      writeFileSync(join(dir, name), typeof content === 'string' ? content : JSON.stringify(content));
    };
    const good = { schema: 1, source: 'unit-coverage', commit: 'abc', platform: 'linux', metrics: [{ name: 'unit.coverage.lines', value: 0.5, unit: 'ratio', kind: 'ratio', baseline: null, labels: {} }] };
    write('nightly-metrics-unit-coverage/metrics.json', good);
    write('nightly-metrics-perf/metrics.json', {
      ...good,
      source: 'perf',
      metrics: [
        { name: 'Startup', value: 1, unit: 'ms', kind: 'wallclock', baseline: null, labels: {} },
        { name: 'startup.tui.ready', value: 1, unit: '', kind: 'wallclock', baseline: null, labels: {} },
      ],
    });
    write('nightly-metrics-smoke/metrics.json', 'not json');
    write('nightly-metrics-old/metrics.json', { schema: 0, metrics: [] });
    write('nightly-metrics-nowhere/metrics.json', { ...good, source: 'nowhere', platform: undefined });
    const { documents, problems } = readMetricDocuments(dir);
    assert.deepEqual(documents, [good]);
    assert.equal(problems.length, 4);
    assert.match(problems[0], /^nightly-metrics-nowhere[/\\]metrics\.json：不是 schema 1 的指标文件$/);
    assert.match(problems[1], /^nightly-metrics-old[/\\]metrics\.json：不是 schema 1 的指标文件$/);
    assert.match(problems[2], /^nightly-metrics-perf[/\\]metrics\.json：2 条指标的字段不对/);
    assert.match(problems[3], /^nightly-metrics-smoke[/\\]metrics\.json：/);
    assert.deepEqual(readMetricDocuments(join(dir, 'missing')), { documents: [], problems: [] });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test('instrumented failures remain visible even when the ordinary checks and the coverage job passed', () => {
  const record = night(7, 7, [e2e('linux', [entry('a', 'passed')])], green);
  const metricDocuments = [{
    source: 'unit-coverage', platform: 'linux', commit: record.run.sha,
    metrics: [{ name: 'unit.coverage.tests_failed', kind: 'count', unit: 'tests', value: 15, labels: {}, baseline: null }],
  }];
  const card = scorecard({ record, history: [], metricDocuments });
  assert.match(card.headline, /插桩单测 15 条失败/);
  assert.match(scorecardMarkdown(card), /unit\.coverage\.tests_failed/);
  assert.equal(card.nights[0].green, true);
});

await test('the scorecard groups matching fixture warnings without changing the unit verdict', () => {
  const unit = { suite: 'unit', files: [], errors: [], failures: [], missingServices: { 'wire → logService': 3 } };
  const record = night(6, 6, ['win32', 'linux'].map(platform => ({ ...unit, platform })), green);
  record.results[0].files = [{ project: 'engine', file: 'test/wire.test.ts', passed: 1, failed: 0, skipped: 0, missingServices: ['wire → logService'] }];
  const card = scorecard({ record, history: [] });
  assert.match(scorecardMarkdown(card), /wire → logService \| 6/);
  assert.match(scorecardMarkdown(card), /engine\/test\/wire.test.ts/);
  assert.equal(card.nights[0].green, true);
});

await test('separates the installed Desktop builds when a canary is published mid-run', () => {
  const metricDocuments = ['linux', 'darwin'].map((platform, index) => ({
    platform, source: 'release-artifacts-' + platform, commit: 'sha1',
    metrics: [{ name: 'artifacts.checks.ran', labels: { artifact: 'desktop', version: 'canary-' + index }, value: 3 }],
  }));
  const markdown = scorecardMarkdown(scorecard({ record: night(1, 1, [], green), history: [], metricDocuments }));
  assert.match(markdown, /linux · canary-0/);
  assert.match(markdown, /darwin · canary-1/);
  assert.match(markdown, /canary 版本不同/);
});

await test('only a single control for the same SHA and failure count can explain the instrumented failures', async () => {
  const { controlDocument } = await import('./unit-coverage-control.mjs');
  const record = night(8, 8, [], green);
  const original = {
    source: 'unit-coverage', platform: 'linux', commit: record.run.sha,
    metrics: [{ name: 'unit.coverage.tests_failed', value: 16, unit: 'tests', kind: 'count', labels: {}, baseline: null }],
  };
  const read = (...docs) => scorecard({ record, history: [], metricDocuments: [original, ...docs] });
  const counts = { passed: 16, failed: 0, unknown: 0 };
  const control = controlDocument(counts, true, record.run.sha);
  const verified = read(control);
  assert.match(verified.headline, /插桩单测 16 条失败，同机未插桩对照中 16 条通过，0 条仍失败，0 条证据不足/);
  assert.equal(find(verified, 'unit.coverage.tests_failed'), 16);
  for (const card of [read(), read(control, control), read({ ...control, commit: 'older' })]) {
    assert.match(card.headline, /对照缺失或无法核对/);
  }
  assert.match(read(controlDocument({ ...counts, passed: 15 }, true, record.run.sha)).headline, /计数不一致/);
  const incomplete = controlDocument({ passed: 10, failed: 4, unknown: 2 }, false, record.run.sha);
  assert.match(read(incomplete).headline, /10 条通过，4 条仍失败，2 条证据不足，对照命令未通过/);
});

await test('shows incomplete code coverage without changing the verdict or counts of regular E2E', () => {
  const record = night(3, 8, [e2e('linux', [entry('regular', 'passed')])], green);
  const coverage = {
    schema: 1, source: 'e2e-code-coverage', commit: record.run.sha, platform: 'linux',
    metrics: [['jobs_missing', 2], ['jobs_partial', 1], ['tests_failed', 16]].map(([key, value]) => ({
      name: 'e2e.code_coverage.' + key, value, unit: 'count', kind: 'count', labels: {}, baseline: null,
    })),
  };
  const withCoverage = doc => scorecard({ record, history: [], metricDocuments: [doc] });
  const card = withCoverage(coverage);
  assert.match(scorecardMarkdown(card), /代码覆盖率不完整，2 个作业缺少完整结果，其中 1 个已恢复部分批次/);
  assert.equal(find(card, 'e2e.cases.ran', { platform: 'linux' }), 1);
  assert.equal(find(card, 'e2e.cases.failed', { platform: 'linux' }), 0);
  assert.equal(find(card, 'nightly.green'), 1);
  assert.deepEqual(withCoverage({ ...coverage, commit: 'different' }).problems, []);
});
