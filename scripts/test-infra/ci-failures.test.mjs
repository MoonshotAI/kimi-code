import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { caseId, outcomes, sample } from '../vitest-ci-evidence.mjs';
import { annotations } from './ci-annotations.mjs';
import { classify } from './ci-failures.mjs';
import { select } from './select.mjs';

const title = '[fixture] cases.test.mjs > group > example';
const first = {
  title, jobId: 20, job: 'test (1)', runId: 10, attempt: 1, latestAttempt: 2,
  branch: 'feature', event: 'pull_request', sha: 'a'.repeat(40),
  message: 'expected 42 to equal 7', path: 'cases.test.mjs', line: 4,
};
const id = caseId(title);
const failure = {
  schema: 1, runId: 10, attempt: 1, shard: 1, shards: 5, sha: 'b'.repeat(40), samples: [],
  results: { failed: [id], passed: [], reason: 'failed', timings: { [id]: [100, 4500] } },
};
const success = {
  ...failure, attempt: 2, results: { passed: [id], failed: [], reason: 'passed' },
};

await test('diagnosis keeps job errors separate from missing, duplicate and incomplete case annotations', () => {
  const diagnose = (results, rows = [first]) => classify(rows, [{ ...failure, results }]).jobs[0];
  assert.match(diagnose(undefined).evidence, /缺少用例结果/);
  const crash = diagnose({ ...success.results, unhandled: 2, exitCode: 1, counts: { failed: 0 } });
  assert.equal(crash.diagnostics, 'conflict');
  assert.match(crash.evidence, /未记录失败用例 · 未处理异常 2 个 · 进程退出 1/);
  assert.match(diagnose(success.results).evidence, /请查作业日志/);
  const partial = diagnose({ ...failure.results, failed: [id, caseId('other')], counts: { failed: 3 } }, [first, first]);
  assert.match(partial.evidence, /用例失败 3 项，其中 1 项无独立标识 · 1 个失败用例 ID 没有匹配注解/);
  assert.doesNotMatch(partial.evidence, /fixture|example|other/);
});

await test('a workflow or PR head going green cannot stand in for a rerun of the same case', () => {
  for (const other of [
    { ...success, sha: first.sha }, { ...success, shard: 2 }, { ...success, runId: 12 },
    { ...success, shards: 3 }, { ...success, results: undefined },
    { ...success, results: { ...success.results, passed: [caseId(title + ' sibling')] } },
  ]) {
    const { summary } = classify([first], [failure, other]);
    assert.equal(summary.withCaseComparison, 0);
    assert.equal(summary.withCaseFlip, 0);
  }
  assert.equal(classify([first], [success]).summary.withCaseFlip, 0);
  const unchanged = classify([first], [failure, { ...failure, attempt: 2 }]);
  assert.equal(unchanged.summary.withCaseComparison, 1);
  assert.equal(unchanged.summary.withCaseFlip, 0);
});

await test('a case can pass on an interrupted attempt without counting the whole job as green', () => {
  const interrupted = { ...success, results: { ...success.results, reason: 'interrupted' } };
  const { summary, jobs } = classify([first, first], [failure, interrupted]);
  assert.equal(summary.failedJobs, 1);
  assert.equal(summary.withCaseFlip, 1);
  assert.deepEqual(jobs[0].failures[0].passedOn, [2]);
  assert.equal(jobs[0].category, 'case-flip');
});

await test('a repeated main failure groups affected jobs without labelling other assertions in that case', () => {
  const main = { ...first, event: 'push', branch: 'main', jobId: 21, runId: 11 };
  const later = { ...main, jobId: 22, runId: 12, sha: 'c'.repeat(40) };
  const other = { ...first, jobId: 23, runId: 13, message: 'expected 42 to equal 8' };
  const moved = { ...first, jobId: 24, runId: 14, line: 14 };
  const { clusters, summary } = classify([main, main, first, later, other, moved]);
  assert.equal(summary.failedJobs, 5);
  assert.deepEqual(summary.byCategory, { 'main-cluster': 3, 'pr-only': 2 });
  assert.equal(summary.withCaseFlip, 0);
  assert.equal(clusters.length, 3);
  assert.equal(clusters[0].jobIds.length, 3);
  assert.equal(classify([main, main]).jobs[0].category, 'unknown');
});

await test('shared branch failures, missing annotations and partial diagnostics retain uncertainty', () => {
  const related = { ...first, branch: 'child', jobId: 21, runId: 11 };
  const unknown = { ...related, jobId: 22, title: null, message: null };
  const { summary } = classify([first, related, unknown], [{ ...failure, results: undefined }]);
  assert.deepEqual(summary.byCategory, { 'cross-branch': 2, unknown: 1 });
  assert.equal(summary.partialDiagnostics, 1);
  assert.equal(summary.withoutSignature, 1);
  assert.equal(summary.withCaseFlip, 0);
});

await test('runner pressure needs both a timeout and an overlapping sample', () => {
  const samples = [{ time: 0, ioWaitUs: 10 }, { time: 5000, ioWaitUs: 3000010 }];
  const timedOut = { ...first, message: 'Test timed out in 5000ms' };
  const measured = { ...failure, samples };
  const [job] = classify([timedOut], [measured]).jobs;
  assert.equal(job.category, 'environment-suspect');
  assert.deepEqual(job.failures[0].signals, ['ioWaitUs']);
  assert.equal(classify([first], [measured]).jobs[0].category, 'pr-only');
  const after = samples.map(s => ({ ...s, time: s.time + 6000 }));
  assert.equal(classify([timedOut], [{ ...failure, samples: after }]).jobs[0].category, 'pr-only');
});

await test('unavailable counters stay null and duplicate or skipped identities cannot create a flip', () => {
  const data = sample(path => {
    if (path.endsWith('meminfo')) return 'MemAvailable:  12345 kB';
    if (path.endsWith('io')) return 'some avg10=0.0 total=123\nfull avg10=0 total=4';
    throw new Error('unavailable');
  }, () => null);
  assert.equal(data.ioWaitUs, 123);
  assert.equal(data.availableKiB, 12345);
  assert.equal(data.memoryWaitUs, null);
  assert.throws(() => classify([first], [failure, failure]), /duplicate/);
  assert.throws(() => classify([first], [{ ...failure, results: { ...failure.results, passed: [id] } }]), /Ambiguous/);
  const task = state => ({ fullName: 'example', result: () => ({ state }) });
  const children = { allTests: () => [task('passed'), task('skipped')] };
  assert.deepEqual(outcomes([{ project: { name: 'p' }, relativeModuleId: 't', children }]),
    { passed: [], failed: [], timings: {}, ambiguous: 1 });
});

await test('colliding case titles drop timings as well as outcomes and identify the affected file once', () => {
  const task = state => ({ fullName: 'same', result: () => ({ state }), diagnostic: () => ({ startTime: 100, duration: 4 }) });
  const module = (relativeModuleId, ...states) => ({
    project: { name: 'p' }, relativeModuleId, children: { allTests: () => states.map(task) },
  });
  const files = [];
  const single = caseId('[p] single.test.ts > same');
  const results = outcomes([
    module('first.test.ts', 'failed', 'passed', 'failed'),
    module('second.test.ts', 'skipped', 'failed'),
    module('single.test.ts', 'failed'),
  ], file => files.push(file));
  assert.deepEqual(results, { passed: [], failed: [single], timings: { [single]: [100, 4] }, ambiguous: 2 });
  assert.deepEqual(files, ['first.test.ts', 'second.test.ts']);
});

await test('a real Vitest run matches Actions titles, omits test data and preserves exit codes', t => {
  assert.ok(select(['scripts/vitest-ci-evidence.mjs']).drivers);
  const root = mkdtempSync(join(tmpdir(), 'ci-evidence-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = join(root, 'vitest.config.mjs');
  writeFileSync(config, "export default { test: { globals: true, name: 'fixture' } };");
  writeFileSync(join(root, 'cases.test.mjs'), `
    describe('group', () => {
      test('example', () => { if (process.env.GITHUB_RUN_ATTEMPT === '1') throw new Error('private-test-message'); });
      test.skip('not executed', () => {});
    });
  `);
  const reporter = fileURLToPath(new URL('../vitest-ci-evidence.mjs', import.meta.url));
  const vitest = join(dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');
  function run(attempt, writable) {
    const file = join(root, writable ? 'results.json' : 'missing/results.json');
    const child = spawnSync(process.execPath, [vitest, 'run', '--root', root, '--config', config,
      '--shard=1/1', '--reporter=default', '--reporter=github-actions', `--reporter=${reporter}`], {
      env: { ...process.env, CI_TEST_EVIDENCE: file, GITHUB_RUN_ID: '10', GITHUB_RUN_ATTEMPT: String(attempt) },
      encoding: 'utf8', timeout: 30000,
    });
    assert.equal(child.status, attempt === 1 ? 1 : 0, child.stdout + child.stderr);
    if (!writable) {
      assert.match(child.stderr, /diagnostics unavailable/);
      return;
    }
    const text = readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /private-test-message|example|not executed/);
    const report = JSON.parse(text);
    assert.ok(report.samples.length >= 2);
    assert.equal(report.results.failed.length + report.results.passed.length, 1);
    return report;
  }
  const { summary } = classify([first], [run(1, true), run(2, true)]);
  assert.equal(summary.withCaseFlip, 1);
  run(2, false);
});

await test('a green rerun does not hide failed attempts, missing annotations or later pages', () => {
  const run = { id: 8, path: '.github/workflows/ci.yml', status: 'completed', run_attempt: 2, conclusion: 'success' };
  const job = { id: 101, name: 'test (3)', conclusion: 'failure' };
  const api = path => {
    if (path === 'actions/runs/8') return [run];
    if (path.includes('/attempts/1/')) return [{ jobs: [{ ...job, name: 'lint' }] }, { jobs: [job, { ...job, id: 102 }] }];
    if (path.includes('/attempts/2/')) return [{ jobs: [{ ...job, conclusion: 'success' }] }];
    if (path.includes('check-runs/101/')) return [[], [{ annotation_level: 'failure', title, path: 'test.ts', start_line: 12 }]];
    if (path.includes('check-runs/102/')) return [[{ annotation_level: 'failure', path: '.github' }]];
    throw new Error(path);
  };
  const rows = annotations('8', api);
  assert.deepEqual(rows.map(row => [row.jobId, row.attempt, row.title, row.line]), [[101, 1, title, 12], [102, 1, null, null]]);
  assert.equal(classify(rows).summary.withLaterRunAttempt, 2);
  assert.throws(() => annotations('8', () => [{ ...run, status: 'in_progress' }]), /completed CI run/);
});

await test('a failed job cannot be diagnosed as passed from an old empty result', () => {
  const empty = { ...failure, results: { passed: [], failed: [], reason: 'passed', unhandled: 0 } };
  const { summary, jobs: [job] } = classify([{ ...first, title: null, message: null }], [empty, success]);
  assert.equal(job.diagnostics, 'conflict');
  assert.equal(job.reportedReason, 'passed');
  assert.equal(job.category, 'unknown');
  assert.equal(job.comparableReports, 0);
  assert.equal(summary.conflictingDiagnostics, 1);
  assert.equal(summary.withCaseComparison, 0);
  assert.equal(summary.withCaseFlip, 0);
});

await test('missing and empty rerun data cannot stand in for a comparable report', () => {
  for (const results of [undefined, { passed: [], failed: [], reason: 'passed' }]) {
    const { jobs: [job] } = classify([first], [failure, { ...success, results }]);
    assert.equal(job.rerunReports, 1);
    assert.equal(job.comparableReports, 0);
    assert.equal(job.failures[0].observed, true);
    assert.deepEqual(job.failures[0].comparedOn, []);
  }
});

await test('a later process failure cannot erase the observed pass of a specific case', () => {
  const late = { ...success, results: { ...success.results, reason: 'failed', vitestReason: 'passed', exitCode: 7 } };
  const { summary, jobs: [job] } = classify([first], [failure, late]);
  assert.equal(summary.withCaseFlip, 1);
  assert.equal(job.comparableReports, 1);
  assert.deepEqual(job.failures[0].passedOn, [2]);
});

await test('PR summaries count repeated titles and excluded results without publishing titles or changing exits', t => {
  const root = mkdtempSync(join(tmpdir(), 'ci-summary-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = join(root, 'vitest.config.mjs');
  writeFileSync(config, "export default { test: { globals: true, name: 'fixture' } };");
  writeFileSync(join(root, 'cases.test.mjs'), `
    test.each([1, 2, 3])('private-title', n => {
      if (n === 2 && process.env.FAIL_CASE === 'yes') throw new Error('secret-message');
    });
    test('other-private-title', () => {});
    test.skip('other-private-title', () => {});
    test('unique', () => {});
  `);
  const reporter = fileURLToPath(new URL('../vitest-ci-evidence.mjs', import.meta.url));
  const vitest = join(dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');
  const summary = join(root, 'summary.md');
  const evidence = join(root, 'evidence.json');
  function run(enabled, fail, destination = summary) {
    const child = spawnSync(process.execPath, [vitest, 'run', '--root', root, '--config', config,
      '--shard=1/1', '--reporter=default', `--reporter=${reporter}`], {
      env: {
        ...process.env, CI_TEST_EVIDENCE: evidence, CI_TEST_SUMMARY: String(enabled),
        GITHUB_STEP_SUMMARY: destination, FAIL_CASE: fail ? 'yes' : 'no',
        GITHUB_RUN_ID: '1', GITHUB_RUN_ATTEMPT: '1',
      },
      encoding: 'utf8', timeout: 30000,
    });
    assert.equal(child.status, fail ? 1 : 0, child.stdout + child.stderr);
    const { results } = JSON.parse(readFileSync(evidence, 'utf8'));
    assert.equal(results.ambiguous, 2);
    assert.equal(results.passed.length, 1);
    assert.equal(results.failed.length, 0);
    assert.equal(results.counts.failed, fail ? 1 : 0);
    assert.equal(results.exitCode, child.status);
    return child;
  }
  writeFileSync(summary, 'earlier results\n');
  run(false, false);
  assert.equal(readFileSync(summary, 'utf8'), 'earlier results\n');
  run(true, true);
  const output = readFileSync(summary, 'utf8');
  assert.match(output, /^earlier results\n/);
  assert.match(output, /fixture.*cases\.test\.mjs.*\| 2 \| 5 \| 4 \|/);
  assert.doesNotMatch(output, /private-title|secret-message|unique/);
  assert.match(run(true, false, join(root, 'missing', 'report')).stderr, /summary unavailable/);
});
