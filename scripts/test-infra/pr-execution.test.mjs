import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { parse } from 'yaml';

const { jobs } = parse(readFileSync(new URL('../../.github/workflows/e2e.yml', import.meta.url), 'utf8'));

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'pr-execution-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

await test('the actual gate distinguishes zero execution, suite selection and labels without changing its outputs', t => {
  const gate = jobs.gate.steps.find(step => step.id === 'decide');
  for (const [files, label, run, macos, message] of [
    ['apps/desktop/packages/app-client/src/index.ts', '', false, false, /仅选测，实际执行 0 项/],
    ['packages/testkit/test/fixture.test.ts', '', false, false, /实际执行 0 项/],
    ['.github/workflows/e2e.yml', '', true, false, /已选中.*工作流/],
    ['tests/e2e/old.spec.ts', '', true, false, /已选中/],
    ['', 'e2e', true, false, /标签 e2e/],
    ['', 'e2e-macos', true, true, /标签 e2e-macos/],
    ['', 'e2e-recordings', true, false, /标签 e2e-recordings/],
  ]) {
    const dir = temp(t);
    const output = join(dir, 'output');
    const summary = join(dir, 'summary');
    execFileSync('bash', ['-c', 'gh() { echo "$FILES"; }\n' + gate.run], {
      env: {
        PATH: process.env.PATH, REPO: 'example/repo', EVENT: 'pull_request', PR: '1', FILES: files,
        GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, NOTIFY_RUN_ID: '', MACOS_INPUT: '',
        HAS_LABEL: String(label === 'e2e'), HAS_MACOS_LABEL: String(label === 'e2e-macos'),
        HAS_RECORDINGS_LABEL: String(label === 'e2e-recordings'),
      },
    });
    const values = Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').map(line => line.split('=')));
    assert.equal(values.run, String(run));
    assert.equal(values.macos, String(macos));
    assert.match(readFileSync(summary, 'utf8'), message);
  }
});

await test('only selected PRs aggregate regular results, and PR reporting cannot block the original jobs', () => {
  const summary = jobs['pr-summary'];
  assert.match(summary.if, /!cancelled\(\).*github.event_name == 'pull_request'.*needs.gate.outputs.run == 'true'/);
  assert.equal(summary['continue-on-error'], true);
  for (const name of ['tui', 'acp', 'desktop', 'web', 'windows', 'macos']) {
    assert.ok(summary.needs.includes(name));
    const steps = jobs[name].steps;
    const upload = steps.find(step => step.with?.name?.startsWith('e2e-results-'));
    assert.match(upload.if, /'pull_request'.*'schedule'.*inputs.notify/);
    assert.equal(upload['continue-on-error'], "${{ github.event_name == 'pull_request' }}");
    assert.equal(upload.with.path, steps.find(step => step.id === 'suite').env.E2E_RESULTS_FILE);
  }
});

await test('a PR summary counts first results, rejects stale reports and distinguishes an absent catalog from zero tests', t => {
  const dir = temp(t);
  const source = 'e2e-results-acp';
  const reportDir = join(dir, 'e2e-results', source);
  const catalogDir = join(dir, 'e2e-catalog');
  mkdirSync(reportDir, { recursive: true });
  mkdirSync(catalogDir);
  const file = 'scenarios/example.spec.ts';
  const titles = ['start', 'finish'];
  const catalog = {
    schema: 1, runId: '42', commit: 'head', reports: [{ source, platform: 'linux', projects: ['acp'], shard: null }],
    cases: titles.map(title => ({ file, title, kind: 'scenario', platforms: {}, projects: [{ project: 'acp', runs: true }] })),
  };
  const cases = titles.map(title => ({ file, title, projectName: 'acp', status: 'passed', repeat: 0 }));
  const result = {
    runId: '42', attempt: 1, shardSource: source, commit: 'head', platform: 'linux', repeatEach: 1,
    status: 'passed', errors: [], failures: [], cases, shard: null,
  };
  const command = jobs['pr-summary'].steps.at(-1).run;
  function read(report, download = 'success', upstreamFailed = false) {
    const summary = join(dir, 'summary');
    writeFileSync(summary, '');
    const path = join(reportDir, 'e2e-results.json');
    if (report === undefined) rmSync(path, { force: true });
    else writeFileSync(path, JSON.stringify(report));
    execFileSync('bash', ['-c', command], {
      cwd: new URL('../../', import.meta.url),
      env: { ...process.env, RUNNER_TEMP: dir, GITHUB_STEP_SUMMARY: summary, RESULTS_DOWNLOAD: download, UPSTREAM_FAILED: String(upstreamFailed),
        GITHUB_RUN_ID: '42', GITHUB_RUN_ATTEMPT: '1', E2E_COMMIT: 'head' },
    });
    return readFileSync(summary, 'utf8');
  }
  assert.match(read(result), /应跑和实跑数量未知/);
  writeFileSync(join(catalogDir, 'catalog.json'), JSON.stringify(catalog));
  assert.match(read(result), /全部通过[\s\S]*适用 2 项，已核实结束 2 项/);
  assert.match(jobs['pr-summary'].steps.at(-1).env.UPSTREAM_FAILED, /needs\.\*\.result/);
  assert.match(read(result, 'success', true), /用例通过，作业未成功/);
  const excluded = { ...cases[0], title: 'other platform', status: 'skipped' };
  assert.match(read({ ...result, cases: [...cases, excluded] }), /意外跳过 0 项.*1 条适用范围外/);
  assert.match(read({ ...result, cases: [...cases, cases[0]] }), /证据不足/);
  const failed = { ...cases[0], status: 'failed' };
  const red = read({ ...result, status: 'failed', failures: [{ ...failed, note: 'private details' }], cases: [failed, cases[1]] });
  assert.match(red, /有失败[\s\S]*其中失败 1 项/);
  assert.doesNotMatch(red, /private details/);
  assert.match(read(), /缺报 1 片[\s\S]*e2e-results-acp/);
  assert.match(read({}), /无法读取 1 份/);
  assert.match(read({ ...result, cases: cases.map(c => ({ ...c, status: 'skipped' })) }), /证据不足[\s\S]*意外跳过 2 项/);
  assert.match(read(result, 'failure'), /证据不足[\s\S]*下载失败/);
  for (const change of [{ attempt: 2 }, { commit: 'old' }, { runId: '41' }, { shardSource: 'other' }]) {
    assert.match(read({ ...result, ...change }), /证据不足[\s\S]*已核实结束 0 项/);
  }
});
