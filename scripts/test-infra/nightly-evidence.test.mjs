import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { featureCoverage, featureCoverageMarkdown, loadRunMap } from '../e2e-feature-coverage.mjs';
import { interruptedShards } from '../e2e-nightly-notify.mjs';
import { repeatFiles } from '../e2e-nightly-sample.mjs';
import { scorecard, scorecardMarkdown } from '../nightly-scorecard.mjs';
import { journeyCatalog, withHistoricalCatalog } from './journey-history.mjs';
import ShardProgress, { partialEvidence } from './shard-progress.mjs';

const run = { id: 3, run_attempt: 1, head_sha: 'current' };
const source = 'e2e-results-web-1';
const shard = { current: 1, total: 4 };
const projectName = 'web';
const reports = [{ source, platform: process.platform, projects: [projectName], shard }];
function entry(name, kind = 'scenario') {
  return { file: `scenarios/${name}.spec.ts`, title: name, projects: [{ project: projectName, runs: true }], platforms: {}, kind };
}
const catalog = { commit: run.head_sha, reports, cases: [entry('early'), entry('later')] };
const map = {
  features: [], scenarios: [], journeys: [
    { id: 'J1', name: '会话', risk: 'P0', surfaces: ['web'], golden: ['early.spec.ts', 'later.spec.ts'] },
  ],
};
function night(sha, entries) {
  const cases = entries.map(([title, status]) => ({ projectName, file: entry(title).file, title, status, repeat: 0 }));
  const failures = cases.filter(c => c.status === 'failed');
  return {
    run: { id: sha === 'current' ? 3 : 2, sha, createdAt: '2026-12-16T00:00:00Z' }, jobs: [],
    results: [{ commit: sha, platform: process.platform, source, shard, repeatEach: 1, status: failures.length ? 'failed' : 'passed', errors: [], failures, cases }],
  };
}
const today = night('current', [['early', 'passed'], ['later', 'passed']]);
const old = night('old', [['early', 'passed']]);
const oldPlan = { ...catalog, commit: 'old', cases: [entry('early')] };
function review(previous, first = today) {
  const coverage = featureCoverage({ map, catalog, nights: [first, previous] });
  const cell = coverage.journeys[0].cells.find(c => c.platform === process.platform);
  return { cell, coverage };
}

await test('a new golden file changes the historical denominator only with matching evidence', () => {
  const previous = withHistoricalCatalog(old, () => oldPlan);
  const { cell, coverage } = review(previous);
  assert.equal(cell.state, 'covered');
  assert.equal(cell.passed, 2);
  assert.equal(cell.history[1].introducedLater, 1);
  assert.equal(cell.history[1].expected, 1);
  assert.match(featureCoverageMarkdown(coverage), /新增/);
  assert.equal(review({ ...old, historicalFiles: [entry('early').file] }).cell.state, 'covered');
  assert.equal(review({ ...old, historicalFiles: catalog.cases.map(c => c.file) }).cell.state, 'unknown');
  assert.equal(review(previous, night('current', [['early', 'passed']])).cell.state, 'partial');
  assert.equal(review({ ...previous, results: [] }).cell.state, 'partial');
  assert.equal(review({ ...previous, ...night('old', [['early', 'failed']]) }).cell.state, 'failing');
});

await test('old titles and old applicability are checked on their own commit', () => {
  const renamed = { ...entry('early'), title: 'original' };
  const prior = night('old', [['early', 'failed']]);
  prior.results[0].cases[0].title = 'original';
  const stored = { ...prior, journeyCatalog: journeyCatalog({ ...oldPlan, cases: [renamed] }) };
  assert.equal(review(stored).cell.state, 'failing');
  const excluded = { ...entry('early'), platforms: { [process.platform]: 'not supported' } };
  const { cell } = review({ ...old, results: [], journeyCatalog: journeyCatalog({ ...oldPlan, cases: [excluded] }) });
  assert.equal(cell.state, 'covered');
  assert.equal(cell.applicableNights, 1);
});

await test('skipped, unverified and stale reports cannot improve journey coverage', () => {
  const saved = journeyCatalog(oldPlan);
  const skipped = night('old', [['early', 'skipped']]);
  assert.equal(review({ ...skipped, journeyCatalog: saved }).cell.state, 'partial');
  for (const previous of [
    old,
    { ...old, journeyCatalog: journeyCatalog(catalog) },
    { ...old, journeyCatalog: { ...saved, cases: [] } },
    { ...old, journeyCatalog: saved, execution: { complete: false } },
    { ...old, journeyCatalog: saved, results: today.results },
  ]) {
    const { cell, coverage } = review(previous);
    assert.equal(cell.state, 'unknown');
    assert.ok(!coverage.metrics.some(m => m.name === 'e2e.journeys.coverage' && m.labels.risk === 'P0'));
  }
});

function logOf(plan, statuses, repeat = false, progressSource = source) {
  const lines = [];
  const reporter = new ShardProgress({
    env: { GITHUB_RUN_ID: '3', GITHUB_RUN_ATTEMPT: '1', E2E_COMMIT: run.head_sha, E2E_PROGRESS_SOURCE: progressSource },
    write: line => lines.push(`2026-12-15T02:03:04.0123456Z ${line}`),
  });
  const tests = plan.map(({ title, file }, index) => ({
    title, repeatEachIndex: repeat ? index : 0, titlePath: () => ['', projectName, file.replaceAll('/', '\\'), title],
  }));
  reporter.onBegin({ shard: repeat ? null : shard }, { allTests: () => tests });
  for (const [index, status] of statuses.entries()) reporter.onTestEnd(tests[index], { status, errors: ['private detail'] });
  const log = lines.join('');
  return repeat ? log.replace(`"platform":"${process.platform}"`, '"platform":"linux"') : log;
}

await test('an interrupted log separates declared exclusions, failures and unconfirmed cases', () => {
  const excluded = { ...entry('not supported'), platforms: { [process.platform]: 'unavailable' } };
  const cases = [...catalog.cases, entry('timeout'), entry('unexpected skip'), entry('lost'), excluded];
  const log = logOf(cases, ['passed', 'failed', 'timedOut', 'skipped']);
  assert.doesNotMatch(log, /early|private detail|scenarios/);
  const evidence = partialEvidence(log + 'E2E_SHARD_V1 {"id":', { ...catalog, cases }, run);
  assert.equal(evidence.complete, false);
  assert.equal(evidence.applicable, 5);
  assert.equal(evidence.passed, 1);
  assert.equal(evidence.failed, 2);
  assert.equal(evidence.unconfirmed, 2);
  assert.deepEqual(evidence.cases.map(c => c.status), ['passed', 'failed', 'timedOut', 'skipped', 'unconfirmed']);
});

await test('a recovered 147 of 159 never fills in for a cancelled shard or its pass rate', async () => {
  const cases = Array.from({ length: 159 }, (_, i) => entry(`case-${i}`));
  const plan = { ...catalog, cases };
  const log = logOf(cases, Array(147).fill('passed'));
  const jobs = [{ name: 'Web (optional, 1/4)', conclusion: 'cancelled', id: 8 }];
  const github = { jobLog: async () => log };
  const partial = await interruptedShards({ jobs, github, catalog: plan, run });
  assert.equal(partial[0].unconfirmed, 12);
  const record = { ...today, jobs, results: [], interruptedShards: partial };
  const card = scorecard({ record, catalog: plan, history: [] });
  assert.equal(card.execution.complete, false);
  assert.equal(card.execution.groups.scenario.ran, 0);
  assert.match(card.headline, /执行完整性：常规不完整/);
  assert.match(scorecardMarkdown(card), /通过 147，失败 0，未确认 12/);
  assert.ok(!card.metrics.some(m => m.name === 'e2e.cases.pass_rate'));
  const noLog = await interruptedShards({ jobs, github: { jobLog: async () => { throw new Error('private detail'); } }, catalog: plan, run });
  assert.deepEqual(noLog, [{ job: jobs[0].name, jobId: 8, complete: false }]);
});

await test('a complete-looking log remains partial and crossed or duplicated evidence is rejected', () => {
  const log = logOf(catalog.cases, ['passed', 'passed']);
  assert.equal(partialEvidence(log, catalog, run).complete, false);
  for (const other of [{ id: 4 }, { run_attempt: 2 }, { head_sha: 'old' }]) {
    assert.throws(() => partialEvidence(log, catalog, { ...run, ...other }));
  }
  assert.throws(() => partialEvidence(log + log, catalog, run));
  assert.throws(() => partialEvidence(log.replace('[1,4]', '[2,4]'), catalog, run));
  assert.throws(() => partialEvidence(log, oldPlan, run));
  assert.throws(() => partialEvidence(log, { ...catalog, cases: [] }, run));
});

await test('the repeat plan tracks each index separately', () => {
  const [item] = catalog.cases;
  const day = [0, 1, 2, 3, 4, 5, 6].find(d => repeatFiles([item.file], d).length);
  const plan = { ...catalog, reports: [], repeat: { day, reports: [{ source, projects: [projectName] }] } };
  const log = logOf([item, item, item], ['passed', 'passed'], true);
  assert.equal(partialEvidence(log, plan, run).unconfirmed, 1);
});

await test('each Desktop repeat job reads only the progress of its own engine process mode', () => {
  const [item] = catalog.cases;
  const day = [0, 1, 2, 3, 4, 5, 6].find(d => repeatFiles([item.file], d).length);
  const engineSource = 'e2e-results-repeat-desktop-inline-engine';
  const reports = [{ source: 'e2e-results-repeat-desktop', projects: [projectName] }, { source: engineSource, projects: [projectName] }];
  const plan = { ...catalog, reports: [], repeat: { day, reports } };
  const log = logOf([item, item, item], ['passed'], true, engineSource);
  assert.equal(partialEvidence(log, plan, run, 'Repeat cases three times (optional, desktop inline engine)').passed, 1);
  assert.throws(() => partialEvidence(log, plan, run, 'Repeat cases three times (optional, desktop)'));
});

await test('a driver failure does not become a product regression or erase the product count', () => {
  const plan = { ...catalog, cases: [entry('early'), entry('later', 'self-test')] };
  const record = night('current', [['early', 'passed'], ['later', 'failed']]);
  const card = scorecard({ record, catalog: plan, history: [] });
  assert.match(card.headline, /产品场景：1 条通过.*驱动检查：首跑失败 1 条.*执行完整性：常规齐全/);
  const workflow = readFileSync(new URL('../../.github/workflows/e2e.yml', import.meta.url), 'utf8');
  const sources = [...workflow.matchAll(/E2E_PROGRESS_SOURCE: (.+)/g)].map(m => m[1]);
  assert.equal(sources.length, 8);
  for (const name of sources) assert.ok(workflow.includes(`name: ${name}\n`));
});

await test('an old golden file still matters after a journey moves to another file and project', () => {
  const original = { ...entry('original'), projects: [{ project: 'web-insecure', runs: true }] };
  const previous = night('old', [['original', 'failed']]);
  previous.results[0].cases[0].projectName = 'web-insecure';
  previous.journeyCatalog = journeyCatalog({
    ...oldPlan, cases: [original],
    journeys: [{ id: 'J1', surfaces: ['web'], projects: { web: 'web-insecure' }, golden: ['original.spec.ts'] }],
  });
  assert.equal(review(previous).cell.state, 'failing');
  previous.results = [];
  assert.equal(review(previous).cell.state, 'partial');
  previous.journeyCatalog.journeys[0].golden = ['missing.spec.ts'];
  assert.equal(review(previous).cell.state, 'unknown');
});

await test('an old night without this journey is distinct from a missing report for an existing journey', () => {
  const previous = { ...old, journeyCatalog: journeyCatalog({ ...oldPlan, journeys: [] }) };
  const { cell } = review(previous);
  assert.equal(cell.history[1].status, 'not_introduced');
  assert.equal(cell.applicableNights, 1);
  assert.equal(cell.passed, 1);
  const plan = { ...oldPlan, journeys: [{ id: 'J1', surfaces: ['web'], golden: ['early.spec.ts'] }] };
  assert.equal(review({ ...old, results: [], journeyCatalog: journeyCatalog(plan) }).cell.state, 'partial');
});

await test('successful jobs cannot turn a verified first failure green, even after a passing rerun', () => {
  const record = night('current', [['early', 'passed'], ['later', 'failed']]);
  record.jobs = [{ name: 'Web (optional, 1/4)', conclusion: 'success' }];
  const [result] = record.results;
  result.status = 'failed';
  result.failures = [{ ...result.cases[1], rerun: { passed: 5, failed: 0 } }];
  const card = scorecard({ record, catalog, history: [] });
  assert.equal(card.execution.complete, true);
  assert.equal(card.nights[0].green, false);
  assert.equal(card.metrics.find(m => m.name === 'nightly.green').value, 0);
  result.status = 'passed';
  result.failures = [];
  const contradictory = scorecard({ record, catalog, history: [] });
  assert.equal(contradictory.execution.complete, false);
  assert.equal(contradictory.execution.groups.scenario.failed, 1);
  assert.equal(contradictory.nights[0].green, false);
});

await test('the same commit does not authenticate another workflow run, attempt or shard', () => {
  const record = structuredClone(today);
  record.run.attempt = 2;
  const plan = { ...catalog, runId: String(record.run.id) };
  const stamp = { runId: plan.runId, attempt: 2, shardSource: source };
  const read = (fields, directory = plan) => scorecard({
    record: { ...record, results: [{ ...record.results[0], ...fields }] }, catalog: directory, history: [],
  });
  assert.equal(read(stamp).execution.complete, true);
  assert.equal(read(stamp, { ...plan, runId: '400' }).execution.complete, false);
  for (const change of [{ runId: '400' }, { attempt: 1 }, { shardSource: 'e2e-results-web-2' }, { attempt: undefined }]) {
    const card = read({ ...stamp, ...change });
    assert.equal(card.execution.complete, false);
    assert.equal(card.execution.groups.scenario.ran, 0);
    assert.equal(card.nights[0].green, false);
    assert.ok(!card.metrics.some(m => m.name === 'e2e.cases.pass_rate'));
  }
});

await test('a bad case or an unplanned report cannot crash or pollute the verified counts', () => {
  const record = structuredClone(today);
  record.results[0].cases.push(null);
  record.results.push({ ...record.results[0], source: 'foreign', cases: [{ ...record.results[0].cases[0], title: 'ghost', status: 'failed' }] });
  const card = scorecard({ record, catalog, history: [], featureMap: map });
  assert.equal(card.execution.complete, false);
  assert.equal(card.execution.groups.scenario.ran, 2);
  assert.equal(card.execution.groups.scenario.failed, 0);
  assert.ok(!card.metrics.some(m => m.name === 'e2e.cases.failed' && m.value > 0));
  assert.ok(!card.metrics.some(m => m.name === 'e2e.cases.pass_rate'));
});

await test('another shard cannot donate a valid log, even from the same attempt', async () => {
  const log = logOf(catalog.cases, ['passed', 'passed']);
  const jobs = [{ name: 'Web (optional, 2/4)', conclusion: 'cancelled', id: 9 }];
  const github = { jobLog: async () => log };
  const [evidence] = await interruptedShards({ jobs, github, catalog, run });
  assert.equal(evidence.source, undefined);
  assert.equal(evidence.complete, false);
});

await test('streamed identities stay bound to their original attempt if only the header is replaced', () => {
  const log = logOf(catalog.cases, ['passed']).replace('"attempt":1', '"attempt":2');
  assert.throws(() => partialEvidence(log, catalog, { ...run, run_attempt: 2 }));
});

await test('dropping a whole non-golden scenario from discovery and results cannot shrink the denominator silently', () => {
  const featureMap = { ...map, scenarios: ['early', 'later', 'renew-token'].map(name => ({ file: `${name}.spec.ts`, features: [] })) };
  const card = scorecard({ record: today, catalog, featureMap, history: [] });
  assert.equal(card.execution.complete, false);
  assert.match(card.problems.join('\n'), /renew-token/);
  assert.ok(!card.metrics.some(item => item.name === 'e2e.cases.pass_rate'));
  const intact = { ...catalog, cases: [...catalog.cases, entry('renew-token')] };
  const record = night('current', [['early', 'passed'], ['later', 'passed'], ['renew-token', 'passed']]);
  assert.equal(scorecard({ record, catalog: intact, featureMap, history: [] }).execution.complete, true);
});

await test('rehearsing a previous run cannot apply future scenario requirements to it', () => {
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', cwd: import.meta.dirname }).trim();
  const current = loadRunMap(head);
  assert.equal(current.commit, head);
  assert.ok(current.scenarios.length && current.journeys.length);
  const newer = { ...map, commit: 'future', scenarios: [{ file: 'not-in-old-tree.spec.ts', features: [] }] };
  for (const featureMap of [newer, loadRunMap('0'.repeat(40))]) {
    const card = scorecard({ record: today, history: [], featureMap, catalog });
    assert.equal(card.execution.complete, true);
    assert.equal(card.featureCoverage, undefined);
    assert.match(card.problems.join(), /功能地图/);
    assert.doesNotMatch(card.problems.join(), /not-in-old-tree/);
  }
});

await test('an unrelated missing self-test and a missing golden case stay distinct on both sides of midnight', () => {
  const missing = { ...reports[0], source: 'e2e-results-web-2', shard: { current: 2, total: 4 } };
  const plan = { ...catalog, reports: [...reports, missing], cases: [...catalog.cases, entry('control', 'self-test')] };
  const featureMap = { ...map, scenarios: map.journeys[0].golden.map(file => ({ file, features: [] })) };
  const read = record => scorecard({ record, catalog: plan, featureMap, history: [] });
  for (const [outcomes, reason] of [
    [[['early', 'passed'], ['later', 'passed']], 'observed'],
    [[['early', 'passed']], 'missing'],
    [[['early', 'passed'], ['later', 'skipped']], 'skipped'],
    [[['early', 'passed'], ['early', 'passed']], 'duplicate'],
    [[['early', 'failed']], 'failed'],
  ]) {
    const record = night('current', outcomes);
    const card = read(record);
    const explanation = card.featureCoverage.diagnostics.find(item => item.platform === process.platform);
    assert.equal(explanation.reason ?? explanation.status, reason);
    assert.equal(card.execution.complete, false);
    assert.equal(card.featureCoverage.journeys[0].cells.find(c => c.platform === process.platform).state, 'unknown');
    assert.ok(!card.metrics.some(m => ['e2e.journeys.coverage', 'e2e.cases.pass_rate'].includes(m.name)));
    const previous = { ...record, execution: card.execution, journeyCatalog: journeyCatalog(plan) };
    const { cell, coverage } = review(previous);
    assert.equal(cell.state, reason === 'failed' ? 'failing' : 'unknown');
    assert.equal(cell.history[1].reason ?? cell.history[1].status, reason);
    if (reason === 'observed') {
      for (const md of [scorecardMarkdown(card), featureCoverageMarkdown(coverage)]) {
        assert.match(md, /目标逐项有通过记录，整晚证据不足 1 格/);
      }
    }
  }
});

await test('unknown journey evidence never borrows a pass from another run or an untrusted catalog', () => {
  const previous = { ...old, journeyCatalog: journeyCatalog(oldPlan), execution: { complete: false } };
  for (const [change, reason] of [[{ commit: 'future' }, 'commit'], [{ runId: '9', attempt: 1, shardSource: source }, 'identity']]) {
    const { cell } = review({ ...previous, results: [{ ...old.results[0], ...change }] });
    assert.equal(cell.history[1].reason, reason);
    assert.equal(cell.state, 'unknown');
  }
  assert.equal(review({ ...previous, journeyCatalog: journeyCatalog(catalog) }).cell.history[1].reason, 'catalog');
  const card = scorecard({ record: today, catalog: { ...catalog, runId: '9' }, featureMap: map, history: [] });
  assert.deepEqual(card.featureCoverage.diagnostics, []);
  assert.ok(!card.metrics.some(m => m.name === 'e2e.journeys.coverage'));
});

await test('an unrelated stale report cannot hide valid target evidence or donate results to it', () => {
  const current = { ...today.results[0], runId: '3', attempt: 2, shardSource: source };
  const other = { ...current, attempt: 1, cases: [{ ...current.cases[0], title: 'unrelated' }] };
  function reason(results) {
    const record = { ...today, run: { ...today.run, attempt: 2 }, results };
    const card = scorecard({ record, catalog: { ...catalog, runId: '3' }, history: [], featureMap: map });
    assert.equal(card.execution.complete, false);
    return card.featureCoverage.diagnostics.find(item => item.platform === process.platform).reason;
  }
  assert.equal(reason([current, other]), 'observed');
  assert.equal(reason([{ ...current, attempt: 1 }]), 'identity');
  assert.equal(reason([{ ...current, shard: { current: 2, total: 4 } }]), 'identity');
  assert.equal(reason([{ ...current, commit: 'wrong' }]), 'commit');
});

await test('a long first send changes the nightly summary even when every case passes and the metric count stays fixed', () => {
  function summary(value) {
    const record = night('current', [['early', 'passed'], ['later', 'passed']]);
    const result = record.results[0];
    result.cases[0].metrics = [{ name: 'e2e.send.first_request', kind: 'wallclock', unit: 'ms', value, labels: {} }];
    const card = scorecard({ record, history: [] });
    assert.equal(card.execution, undefined);
    assert.equal(card.nights[0].green, true);
    return scorecardMarkdown(card);
  }
  const slow = summary(37849);
  const fast = summary(500);
  assert.match(slow, /1 次（1） · 37849 \/ 37849/);
  assert.match(fast, /1 次（0） · 500 \/ 500/);
  assert.notEqual(slow, fast);
  const record = night('current', [['early', 'passed']]);
  const metrics = [{ name: 'e2e.send.first_request', kind: 'wallclock', unit: 'ms', value: 1234, labels: {} }];
  record.results[0].cases[0].metrics = metrics;
  const unrelated = {
    source: 'other', commit: 'old', platform: process.platform,
    metrics: [{ ...metrics[0], value: 98765, labels: { part: 'e2e', repeat: '0', project: projectName, file: entry('early').file } }],
  };
  const md = scorecardMarkdown(scorecard({ record, history: [], metricDocuments: [unrelated] }));
  assert.match(md, /1234 \/ 1234/);
  assert.doesNotMatch(md, /98765/);
});

await test('ordinary first sends keep misses, failures and signed time order separate from repeats and work on other lanes', () => {
  const record = night('current', [['early','passed'],['later','passed']]);
  record.run.attempt = 1;
  const result = record.results[0];
  Object.assign(result, { runId: String(record.run.id), shardSource: source, attempt: 1 });
  const first = { state: 'received', receivedMs: 22937, returnedMs: 5614, replyStartedMs: 22943 };
  result.cases[0].firstSend = first;
  result.cases[1].firstSend = { state: 'received', receivedMs: 20, returnedMs: 25 };
  const base = result.cases[0];
  result.cases.push(
    { ...base, title: 'private text', firstSend: { state: 'received', receivedMs: 30100, returnedMs: 5000 } },
    { ...base, title: 'missing', firstSend: { state: 'no-request' } },
    { ...base, title: 'other', firstSend: { state: 'unmatched', returnedMs: 50 } },
    { ...base, title: 'no evidence', firstSend: undefined },
    { ...base, title: 'not a direct send', firstSend: null },
    { ...base, title: 'skipped', status: 'skipped' },
    { ...base, title: 'driver', file: 'support/example.spec.ts' },
    { ...base, title: 'extra', repeat: 1 },
  );
  const extra = { ...result, cases: [{ ...base, firstSend: { ...first, receivedMs: 75000 } }] };
  record.results.push({ ...extra, repeatEach: 3 });
  const card = scorecard({ record, history: [] });
  const [group] = card.directSends.groups;
  assert.deepEqual(group.timing, { count: 3, long: 2, p95: 30100, max: 30100 });
  assert.deepEqual([group.late, group.uncovered, group.missing, group.unmatched, group.unfinished, group.unknown], [1,2,1,1,1,1]);
  const md = scorecardMarkdown(card);
  assert.match(md, /发送返回后至收件 17323 ms/);
  assert.match(md, /e2e-records-web-1/);
  assert.doesNotMatch(md, /private text|75000|发送返回后至收件 -5/);
});

await test('first-send timings do not mix revisions or attempts when a shard or catalog cannot be trusted', () => {
  const record = night('current', [['early', 'passed']]);
  record.run.attempt = 1;
  const shard = record.results[0];
  Object.assign(shard, { runId: String(record.run.id), attempt: 1, shardSource: source });
  shard.cases[0].metrics = [{ name: 'e2e.send.first_request', unit: 'ms', kind: 'wallclock', value: 85000, labels: {} }];
  for (const stale of [{ attempt: 2 }, { commit: 'other' }, { shardSource: 'unrelated' }]) {
    const card = scorecard({ record: { ...record, results: [shard, { ...shard, ...stale }] }, history: [] });
    assert.match(scorecardMarkdown(card), /首次发送时长暂不汇总/);
    assert.doesNotMatch(scorecardMarkdown(card), /85000/);
  }
  const incomplete = scorecard({ record, featureMap: map, history: [] });
  assert.equal(incomplete.execution.complete, false);
  assert.match(scorecardMarkdown(incomplete), /首次发送时长暂不汇总/);
});

await test('all long sends remain locatable and an interrupted send keeps a slot even without a time', () => {
  const record = night('current', [['early', 'passed']]);
  record.run.attempt = 1;
  const result = record.results[0];
  Object.assign(result, { runId: String(record.run.id), attempt: 1, shardSource: source });
  const base = result.cases[0];
  result.cases = Array.from({ length: 8 }, (_, i) => ({
    ...base, title: 'sensitive title ' + i,
    firstSend: { state: 'received', receivedMs: 30000 + i, returnedMs: 500, record: String(i).padStart(16, 'a')+'-0-0', delayed: i===7 },
  }));
  result.cases.push(
    { ...base, title: 'no attempt', status: 'timedOut', firstSend: { state: 'not-dispatched' } },
    { ...base, title: 'uncertain', firstSend: { state: 'unmatched', returnedMs: 'sensitive path' } },
  );
  const card = scorecard({ record, history: [] });
  assert.equal(card.directSends.long.length, 8);
  assert.equal(new Set(card.directSends.long.map(row => row.member)).size, 8);
  assert.equal(card.directSends.groups[0].notDispatched, 1);
  const md = scorecardMarkdown(card);
  assert.match(md, /未分发.*发送未完成/);
  assert.match(md, /场景配有延迟/);
  assert.match(md, /e2e-records-web-1 → web\/a{15}7-0-0.json/);
  assert.doesNotMatch(JSON.stringify(card.directSends), /sensitive/);
});
