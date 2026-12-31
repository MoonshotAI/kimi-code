import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import { coverageMarkdown, coverageReport, lcovLines, mergeNodeCoverage, neverExecutedList, packageOf, testCounts, uncoveredList } from './unit-coverage-summary.mjs';

const ROOT = join('/', 'repo');

function lines(total, covered) {
  return { lines: { total, covered, skipped: 0, pct: total === 0 ? 100 : (covered / total) * 100 } };
}

const SUMMARY = {
  total: lines(160, 70),
  [join(ROOT, 'packages/core/src/loop.ts')]: lines(100, 60),
  [join(ROOT, 'packages/core/src/unused.ts')]: lines(20, 0),
  [join(ROOT, 'packages/core/src/types.ts')]: lines(0, 0),
  [join(ROOT, 'apps/vis/web/src/App.tsx')]: lines(30, 10),
  [join(ROOT, 'apps/desktop/src/renderer/Panel.vue')]: lines(10, 0),
};

await test('groups files by workspace package, keeping the two vis apps apart', () => {
  assert.equal(packageOf('packages/agent-core-v2/src/a.ts'), 'packages/agent-core-v2');
  assert.equal(packageOf('apps/desktop/src/renderer/Panel.vue'), 'apps/desktop');
  assert.equal(packageOf('apps/vis/server/src/a.ts'), 'apps/vis/server');
  assert.equal(packageOf('scripts/a.ts'), 'other');
});

await test('reports line coverage overall and per package, and counts the files where no line ran, leaving out files with nothing to run', () => {
  const report = coverageReport({ summary: SUMMARY, root: ROOT, tests: { ran: 900, failed: 2 }, commit: 'abc' });
  assert.deepEqual(
    report.never.map(entry => entry.file),
    ['apps/desktop/src/renderer/Panel.vue', 'packages/core/src/unused.ts'],
  );
  assert.equal(report.document.source, 'unit-coverage');
  assert.equal(report.document.commit, 'abc');
  const value = (name, labels = {}) => report.document.metrics.find(item => item.name === name && JSON.stringify(item.labels) === JSON.stringify(labels))?.value;
  assert.equal(value('unit.coverage.lines'), 70 / 160);
  assert.equal(value('unit.coverage.files'), 4);
  assert.equal(value('unit.coverage.never_executed_files'), 2);
  assert.equal(value('unit.coverage.tests_failed'), 2);
  assert.equal(value('unit.coverage.lines', { package: 'packages/core' }), 60 / 120);
  assert.equal(value('unit.coverage.never_executed_files', { package: 'apps/desktop' }), 1);
  assert.equal(value('unit.coverage.never_executed_files', { package: 'apps/vis/web' }), 0);
  assert.equal(neverExecutedList(report.never), 'apps/desktop/src/renderer/Panel.vue\t10\npackages/core/src/unused.ts\t20\n');
  const markdown = coverageMarkdown(report, { ran: 900, failed: 2 });
  assert.match(markdown, /全部：43\.8%（70\/160 行）；一行都没执行过的文件 2 个/);
  assert.match(markdown, /\| `packages\/core` \| 50\.0% \| 2 \| 1 \|/);
  assert.match(markdown, /跑了 900 条测试，2 条没通过/);
});

await test('reads the test counts from a Vitest JSON report, and none from anything else', () => {
  assert.deepEqual(testCounts({ numTotalTests: 10, numPassedTests: 7, numFailedTests: 1, numPendingTests: 2 }), { ran: 8, failed: 1 });
  assert.equal(testCounts({}), undefined);
});

await test('counts the lines a node:test suite ran and lists only the lines no suite ran', () => {
  const path = join(ROOT, 'packages/pi-tui/src/editor.ts');
  const other = join(ROOT, 'packages/core/src/loop.ts');
  const entry = counts => ({
    statementMap: Object.fromEntries(counts.map(([line], id) => [id, { start: { line, column: 0 }, end: { line, column: 9 } }])),
    s: Object.fromEntries(counts.map(([, count], id) => [id, count])),
  });
  const detail = { [path]: entry([[3, 1], [4, 0], [5, 0], [8, 0], [9, 0], [12, 0]]), [other]: entry([[1, 2], [2, 0]]) };
  const summary = { total: lines(8, 2), [path]: lines(6, 1), [other]: lines(2, 1) };
  const lcov = 'TN:\nSF:src/editor.ts\nDA:1,1\nDA:3,0\nDA:4,7\nDA:5,0\nDA:8,2\nend_of_record\nSF:src/never-loaded-by-vitest.ts\nDA:1,1\nend_of_record\n';
  const merged = mergeNodeCoverage(summary, detail, lcovLines(lcov, join(ROOT, 'packages/pi-tui')));

  assert.deepEqual([merged.summary[path].lines.total, merged.summary[path].lines.covered], [6, 3]);
  assert.deepEqual(merged.summary[other], summary[other]);
  assert.equal(Object.keys(merged.summary).length, 3);
  assert.equal(uncoveredList(merged.counts, ROOT), 'packages/pi-tui/src/editor.ts\t6\t3\t5,9-12\npackages/core/src/loop.ts\t2\t1\t2\n');
});

await test('the control must contain the same test on all original projects before a failure can be attributed', async () => {
  const { compareFailures, failedFiles } = await import('./unit-coverage-control.mjs');
  const file = status => ({ name: join(process.cwd(), 'apps/kimi-code/test/cli/login.test.ts'), status, assertionResults: [{ fullName: 'same test', status }] });
  const original = { testResults: [file('failed'), file('passed')] };
  assert.deepEqual(failedFiles(original), ['apps/kimi-code/test/cli/login.test.ts']);
  assert.deepEqual(compareFailures(original, { testResults: [file('passed')] }), { passed: 0, failed: 0, unknown: 1 });
  assert.deepEqual(compareFailures(original, { testResults: [file('passed'), file('passed')] }), { passed: 1, failed: 0, unknown: 0 });
  assert.deepEqual(compareFailures(original, original), { passed: 0, failed: 0, unknown: 1 });
  assert.throws(() => failedFiles({ testResults: [{ ...file('failed'), name: '../bad.js' }] }), /Unexpected/);
});
