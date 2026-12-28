import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

import { scorecard, scorecardMarkdown } from './nightly-scorecard.mjs';
import { controlDocument } from './unit-coverage-control.mjs';
import { nodeResult } from './unit-coverage-node.mjs';

function run(cwd, args, variables = {}) {
  const env = { ...process.env, GITHUB_SHA: 'current', ...variables };
  delete env.GITHUB_STEP_SUMMARY;
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8' });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  return result;
}

function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'coverage-node-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pkg = join(dir, 'packages/pi-tui');
  const src = join(pkg, 'src/sample.mjs');
  mkdirSync(join(pkg, 'src'), { recursive: true });
  mkdirSync(join(pkg, 'test'));
  writeFileSync(src, 'export const value = 1;\n');
  const json = (file, data) => writeFileSync(join(dir, file), JSON.stringify(data));
  json('summary.json', { [src]: { lines: { covered: 0, total: 1 } } });
  json('detail.json', { [src]: { statementMap: { 0: { start: { line: 1 } } }, s: { 0: 0 } } });
  const report = join(dir, 'node.json');
  const lcov = join(dir, 'node.lcov');
  const reporter = new URL('./unit-coverage-node.mjs', import.meta.url).href;
  return {
    report,
    node(body) {
      writeFileSync(join(pkg, 'test/sample.test.mjs'), body);
      return run(pkg, ['--test', '--experimental-test-coverage', '--test-coverage-include=src/**/*.mjs',
        '--test-reporter=' + reporter, '--test-reporter-destination=stdout',
        '--test-reporter=lcov', '--test-reporter-destination=' + lcov, 'test/sample.test.mjs'],
      { PI_TUI_TEST_RESULTS: report });
    },
    summarize(outcome, vitestFailed = 0) {
      json('vitest.json', { numTotalTests: 1, numPassedTests: 1 - vitestFailed, numFailedTests: vitestFailed, testResults: [] });
      const step = run(dir, [fileURLToPath(new URL('./unit-coverage-summary.mjs', import.meta.url)),
        '--summary', 'summary.json', '--tests', 'vitest.json', '--detail', 'detail.json',
        '--node-lcov', 'packages/pi-tui=' + lcov, '--node-tests', report, '--node-outcome', outcome,
        '--metrics-out', 'metrics.json', '--list-out', 'unused.tsv', '--uncovered-out', 'lines.tsv']);
      assert.equal(step.status, 0, step.stderr);
      return { output: step.stdout, document: JSON.parse(readFileSync(join(dir, 'metrics.json'), 'utf8')) };
    },
  };
}

function night(...metricDocuments) {
  const run = { id: 1, sha: 'current', createdAt: '2026-12-27T01:00:00Z' };
  return scorecard({ record: { run, jobs: [{ name: 'Unit test coverage / Linux', conclusion: 'success' }], results: [] }, history: [], metricDocuments });
}

const nested = expected => `
  import { test, describe } from 'node:test';
  import assert from 'node:assert/strict';
  import { value } from '../src/sample.mjs';

  describe('group', () => {
    test('first', () => assert.equal(value, 1));
    test('parent', async t => {
      await t.test('selected leaf', () => assert.equal(value, ${expected}));
    });
    test.skip('not run', () => assert.fail());
    test.todo('not ready', () => assert.fail());
    test('skipped without a reason', t => t.skip(''));
    test('todo without a reason', t => t.todo(''));
  });
`;

await test('the coverage workflow uses the Node step outcome and keeps the Vitest comparison separate', () => {
  const workflow = parse(readFileSync(new URL('../.github/workflows/unit-coverage.yml', import.meta.url), 'utf8'));
  const { steps } = workflow.jobs.coverage;
  const node = steps.find(step => step.run?.startsWith('node --test '));
  const summary = steps.find(step => step.run?.startsWith('node scripts/unit-coverage-summary.mjs'));
  const control = steps.find(step => step.run?.startsWith('node scripts/unit-coverage-control.mjs'));
  assert.equal(node['continue-on-error'], true);
  assert.equal(node['working-directory'], 'packages/pi-tui');
  assert.match(node.run, /--test-reporter=\.\.\/\.\.\/scripts\/unit-coverage-node\.mjs --test-reporter-destination=stdout/);
  assert.match(node.run, /--test-reporter=lcov/);
  const destination = node.env.PI_TUI_TEST_RESULTS.replace('${{ runner.temp }}', '$RUNNER_TEMP');
  assert.ok(summary.run.includes(`--node-tests "${destination}"`));
  assert.ok(summary.run.includes('--node-outcome "${{ steps.' + node.id + '.outcome }}"'));
  assert.match(control.if, /steps\.instrumented\.outcome == 'failure'/);
});

await test('the node:test verdict survives a successful coverage step without including suite or parent failures', t => {
  const data = fixture(t);
  for (const expected of [1, 2]) {
    const result = data.node(nested(expected));
    const failed = expected - 1;
    assert.equal(result.status, failed, result.stderr);
    assert.doesNotMatch(result.stderr, /MaxListenersExceededWarning/);
    if (failed) assert.match(result.stdout + result.stderr, /selected leaf/);
    const { output, document } = data.summarize(failed ? 'failure' : 'success');
    const value = name => document.metrics.find(m => m.name === 'unit.coverage.' + name && !m.labels.package)?.value;
    assert.equal(value('lines'), 1);
    assert.equal(value('tests_ran'), 1);
    assert.equal(value('tests_failed'), 0);
    assert.equal(value('pi_tui.ran'), 2);
    assert.equal(value('pi_tui.failed'), failed);
    assert.equal(value('pi_tui.command_failed'), failed);
    assert.equal(value('pi_tui.complete'), 1);
    const card = night(document);
    assert.equal(card.nights[0].green, true);
    assert.match(scorecardMarkdown(card), /unit\.coverage\.pi_tui\.failed/);
    if (failed) {
      assert.match(output, /sample\.test\.mjs:\d+ › selected leaf/);
      assert.doesNotMatch(output, /› parent|› group|› not ready/);
      assert.match(card.headline, /pi-tui 插桩 1 条失败/);
    } else {
      assert.doesNotMatch(card.headline, /pi-tui/);
    }
  }
});

await test('the uninstrumented Vitest comparison only explains the Vitest failures', t => {
  const data = fixture(t);
  assert.equal(data.node(nested(2)).status, 1);
  const { document } = data.summarize('failure', 1);
  const control = controlDocument({ passed: 1, failed: 0, unknown: 0 }, true, 'current');
  const card = night(document, control);
  assert.match(card.headline, /Vitest 插桩单测 1 条失败，同机未插桩对照中 1 条通过/);
  assert.match(card.headline, /pi-tui 插桩 1 条失败，未做同机对照/);
  assert.match(night(document, document).headline, /pi-tui 插桩证据不足/);
  assert.match(night({ ...document, commit: 'old' }).headline, /pi-tui 插桩证据不足/);
  assert.doesNotMatch(night({ ...document, metrics: document.metrics.filter(m => !m.name.includes('.pi_tui.')) }).headline, /pi-tui/);
});

await test('a missing or unusable report cannot turn a failed command into zero failures', t => {
  const data = fixture(t);
  assert.equal(data.node(nested(1)).status, 0);
  const check = () => {
    const { document, output } = data.summarize('failure');
    assert.equal(document.metrics.some(m => m.name === 'unit.coverage.pi_tui.failed'), false);
    assert.match(output, /pi-tui 插桩命令失败/);
    assert.match(night(document).headline, /pi-tui 插桩命令失败，计数证据不足/);
  };
  check();
  writeFileSync(data.report, '{');
  check();
  rmSync(data.report);
  check();
  assert.deepEqual(nodeResult(data.report, 'success'), { commandFailed: false });
  mkdirSync(data.report);
  const result = data.node(nested(1));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /未能写入/);
  assert.match(night(data.summarize('success').document).headline, /pi-tui 插桩证据不足/);
});

await test('empty files and errors outside leaf tests are not complete leaf runs', t => {
  const data = fixture(t);
  for (const [body, status] of [
    ['export const empty = true;', 0],
    ["import { test } from 'node:test'; test('only skipped', t => t.skip(''));", 0],
    ["import { test } from 'node:test'; test('only todo', t => t.todo(''));", 0],
    ["throw new Error('module load');", 1],
    ["import { before, test } from 'node:test'; before(() => { throw new Error('setup'); }); test('not reached', () => {});", 1],
    ["import { describe, after, it } from 'node:test'; describe('bad', () => { it('ok', () => {}); after(() => { throw new Error('hook'); }); });", 1],
    ["import { test } from 'node:test'; test('parent', async t => { await t.test('ok', () => {}); throw new Error('parent'); });", 1],
    ["import { test } from 'node:test'; test('parent', async t => { await t.test('leaf', () => { throw new Error('leaf'); }); throw new Error('parent'); });", 1],
  ]) {
    const child = data.node(body);
    assert.equal(child.status, status, child.stderr);
    assert.equal(nodeResult(data.report, status ? 'failure' : 'success').ran, undefined);
  }
});
