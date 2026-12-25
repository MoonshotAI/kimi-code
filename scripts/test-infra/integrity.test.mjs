import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { filePattern, repeatFiles, variantParts } from '../e2e-nightly-sample.mjs';
import { notify } from '../e2e-nightly-notify.mjs';
import { scorecard, scorecardMarkdown } from '../nightly-scorecard.mjs';
import { checkExecution } from './integrity.mjs';
import { expectedCases } from './plan.mjs';

function fixture(size = 3) {
  const run = { sha: 'current', id: 1, createdAt: '2026-12-13T00:00:00Z' };
  const reports = [1, 2].map(current => ({
    platform: 'win32', projects: ['web'], source: `e2e-results-windows-web-${current}`, shard: { current, total: 2 },
  }));
  const cases = Array.from({ length: size }, (_, i) => ({
    kind: 'scenario', file: 'scenarios/chat.spec.ts', title: `chat ${i}`, projects: [{ project: 'web', runs: true }], platforms: {},
  }));
  const catalog = { commit: run.sha, reports, cases, problems: [] };
  const results = reports.map(({ source, platform, shard }, index) => ({
    schema: 2, commit: run.sha, source, platform, shard: { ...shard }, repeatEach: 1, status: 'passed', failures: [], errors: [],
    cases: (index === 0 ? cases.slice(0, 1) : cases.slice(1)).map(({ file, title }) => ({
      file, title, projectName: 'web', status: 'passed', duration: 50, repeat: 0,
    })),
  }));
  return { record: { run, jobs: [], results }, catalog };
}

await test('a missing 153-case report is visible even if all jobs passed and the other reports are green', async t => {
  const { record, catalog } = fixture(154);
  const resultsDir = mkdtempSync(join(tmpdir(), 'infra-results-'));
  t.after(() => rmSync(resultsDir, { recursive: true, force: true }));
  for (const result of record.results) {
    const path = join(resultsDir, result.source);
    mkdirSync(path);
    writeFileSync(join(path, 'results.json'), JSON.stringify(result));
  }
  let saved;
  const check = () => notify({
    resultsDir, catalog, post: () => assert.fail('evidence checks must not send extra messages'),
    github: {
      run: async () => ({ id: 1, head_sha: record.run.sha, created_at: record.run.createdAt }),
      jobs: async () => record.results.map(report => ({ name: report.source, status: 'completed', conclusion: 'success' })),
    },
    write: output => { saved = output; },
  });
  assert.equal(await check(), 'passed');
  assert.equal(saved.scorecard.execution.groups.scenario.ran, 154);
  rmSync(join(resultsDir, record.results[1].source), { recursive: true });
  assert.equal(await check(), 'incomplete');
  assert.equal(saved.record.execution.complete, false);
  assert.equal(saved.scorecard.nights[0].green, false);
  assert.match(saved.scorecard.headline, /不完整/);
  assert.doesNotMatch(saved.scorecard.headline, /Windows 100%/);
  assert.match(scorecardMarkdown(saved.scorecard), /缺少报告 e2e-results-windows-web-2/);
  assert.match(scorecardMarkdown(saved.scorecard), /未执行 153 条/);
  assert.ok(!saved.scorecard.metrics.some(item => item.name === 'e2e.cases.pass_rate'));
});

await test('a normal Web result cannot stand in for the same case on an insecure origin', () => {
  const { record, catalog } = fixture();
  for (const report of catalog.reports) report.projects.push('web-insecure');
  catalog.cases[0].projects.push({ project: 'web-insecure', runs: true });
  const incomplete = checkExecution(record, catalog);
  assert.equal(incomplete.complete, false);
  assert.match(incomplete.problems.join(), /未执行 1 .*web-insecure/);

  record.results[1].cases.push({ ...record.results[0].cases[0], projectName: 'web-insecure' });
  const complete = checkExecution(record, catalog);
  assert.deepEqual(complete.problems, []);
  assert.equal(complete.groups.scenario.ran, 4);
});

await test('counts user scenarios, driver checks and self-tests separately, ignoring declared exclusions and repeats', () => {
  const { record, catalog } = fixture(5);
  const cases = record.results[1].cases;
  for (const [i, polarity] of ['positive', 'negative'].entries()) {
    const title = `send ${polarity}: case`;
    Object.assign(catalog.cases[i + 1], { kind: 'self-test', title });
    cases[i].title = title;
  }
  catalog.cases[3].kind = 'driver-test';
  catalog.cases[4].platforms.win32 = 'requires a POSIX terminal';
  cases[3].status = 'skipped';
  record.results.push({ ...record.results[0], source: 'e2e-results-repeat-web', repeatEach: 3 });
  const audit = checkExecution(record, catalog);
  assert.deepEqual(audit.problems, []);
  assert.equal(audit.combinations, 1);
  assert.equal(audit.groups['self-test'].ran, 2);
  assert.equal(audit.groups['driver-test'].ran, 1);
  assert.equal(audit.groups.scenario.ran, 1);
  cases[0].status = 'failed';
  const card = scorecard({ record, history: [], catalog });
  assert.match(scorecardMarkdown(card), /1 条驱动检查失败/);
  assert.equal(card.execution.groups.scenario.failed, 0);
  catalog.cases[1].projects[0].runs = false;
  assert.match(expectedCases(catalog).problems.join(), /缺少正例或反例/);
});

await test('expects only the scenarios of a project whose job leaves the self-tests out, and its self-tests elsewhere', () => {
  const entry = (kind, title) => ({ file: `${kind}.spec.ts`, title, kind, platforms: {}, projects: [{ project: 'tui-dom', runs: true }] });
  const catalog = {
    reports: [{ platform: 'win32', projects: ['tui-dom'], scenariosOnly: true }, { platform: 'linux', projects: ['tui-dom'] }],
    cases: [entry('scenario', 'reads a file'), entry('self-test', 'send positive: case'), entry('self-test', 'send negative: case')],
  };
  const { expected, problems } = expectedCases(catalog);
  assert.deepEqual(problems, []);
  const titles = platform => [...expected.keys()].map(key => JSON.parse(key)).filter(key => key[0] === platform).map(key => key[3]);
  assert.deepEqual(titles('win32'), ['reads a file']);
  assert.equal(titles('linux').length, 3);
});

for (const [name, mutate, reason] of [
  ['catalog from another revision', (_, c) => { c.commit = 'old'; }, /同一提交/],
  ['missing commit', ([r]) => { delete r.commit; }, /缺少提交号/],
  ['wrong commit', ([r]) => { r.commit = 'old'; }, /提交不匹配/],
  ['wrong shard', ([r]) => { r.shard.current++; }, /分片/],
  ['duplicate report', rows => rows.push(rows[0]), /重复报告/],
  ['duplicate case', rows => rows[1].cases.push(rows[0].cases[0]), /重复执行/],
  ['skipped suite', rows => { for (const r of rows) for (const entry of r.cases) entry.status = 'skipped'; }, /意外跳过 3/],
  ['interrupted case', ([r]) => { r.cases[0].status = 'interrupted'; }, /未执行/],
  ['empty report', ([r]) => { r.cases = []; }, /未执行/],
]) {
  await test(`reports incomplete evidence for ${String(name)}`, () => {
    const { record, catalog } = fixture();
    mutate(record.results, catalog);
    const audit = checkExecution(record, catalog);
    assert.equal(audit.complete, false);
    assert.match(audit.problems.join(), reason);
  });
}

await test('a passed rerun cannot erase the first failure or round a 2042/2043 result to 100%', () => {
  const { record, catalog } = fixture(2043);
  const first = record.results[0];
  first.status = 'failed';
  first.cases[0].status = 'failed';
  first.failures = [{ ...first.cases[0], rerun: { failed: 0, passed: 5 } }];
  record.jobs.push({ name: 'Windows web', conclusion: 'failure' });
  const card = scorecard({ record, history: [], catalog });
  assert.equal(card.execution.complete, true);
  assert.equal(card.execution.groups.scenario.failed, 1);
  assert.match(card.headline, /Windows <100%（2042\/2043）/);
  assert.equal(card.nights[0].green, false);
});

await test('a missing third attempt cannot be replaced by two records for the second', () => {
  const { catalog, record } = fixture(2);
  catalog.cases[1].platforms.linux = 'Windows only';
  const original = record.results[0].cases[0];
  const day = Array.from({ length: 7 }, (_, i) => i).find(i => repeatFiles([original.file], i).length);
  const source = 'e2e-results-repeat-web';
  catalog.repeat = { day, reports: [{ source, projects: ['web'] }] };
  const read = () => scorecard({ record, history: [], catalog });
  assert.match(read().problems.join(' '), /额外重复.*缺报/);
  const report = { ...record.results[0], source, platform: 'linux', repeatEach: 3, shard: null, cases: [0, 1, 2].map(repeat => ({ ...original, repeat })) };
  record.results.push(report);
  assert.deepEqual(read().repeatExecution, { expected: 3, ran: 3, problems: [] });
  report.cases[2].repeat = 1;
  assert.match(scorecardMarkdown(read()), /缺 1 次，多出或重复 1 次/);
  assert.equal(read().execution.complete, true);
  report.cases[2].repeat = 2;
  report.cases[0].status = 'skipped';
  assert.equal(read().repeatExecution.ran, 2);
  report.commit = 'old';
  assert.match(read().problems.join(' '), /元数据无效/);
  record.results.push({ ...report, source: 'e2e-results-repeat-extra' });
  assert.match(read().problems.join(' '), /计划外报告/);
  catalog.repeat.reports.push(null);
  assert.match(read().problems.join(' '), /计划无效/);
});

await test('each stable path gets one weekday even as earlier paths appear and disappear', () => {
  const files = ['scenarios/a[1].spec.ts', 'scenarios/b+(2).spec.ts', 'scenarios/子 目录/c.spec.ts'];
  const week = Array.from({ length: 7 }, (_, i) => 21000 + i);
  const actual = week.flatMap((day, i) => {
    const changing = ['scenarios/0.spec.ts', ...files].slice(i % 2);
    const selected = repeatFiles(changing, day).filter(file => files.includes(file));
    assert.deepEqual(selected, repeatFiles(files, day + 7));
    return selected;
  });
  assert.deepEqual(actual.toSorted((a, b) => a.localeCompare(b)), files.toSorted((a, b) => a.localeCompare(b)));
  for (const file of files) {
    const pattern = new RegExp(filePattern(file));
    assert.ok(pattern.test('/root/' + file));
    assert.equal(pattern.test('/root/' + file + '.bak'), false);
  }
  assert.throws(() => repeatFiles(files, NaN), /UTC/);
});

await test('one tenth per night visits each native variant partition exactly once in ten days', () => {
  const parts = Array.from({ length: 10 }, (_, i) => variantParts(20999 + i));
  assert.ok(parts.every(pair => pair.length === 2));
  assert.deepEqual(parts.flat().toSorted((a, b) => a - b), Array.from({ length: 20 }, (_, i) => i + 1));
  assert.throws(() => variantParts(-1), /UTC/);
});
