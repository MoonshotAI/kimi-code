import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { parse } from 'yaml';

import { readMetricDocuments, scorecard, scorecardMarkdown } from './nightly-scorecard.mjs';
import { checkMeasurements, indicators, interactionJobs, interactionProblems, interactionSummary } from './interaction-evidence.mjs';

await test('runs the daily comparison on every UTC day and covers all profiles in any week', () => {
  const names = offset => Array.from({ length: 7 }, (_, index) => interactionJobs(offset + index));
  for (const offset of [0, 1, 31]) {
    const days = names(offset);
    for (const day of days) assert.deepEqual(day.slice(0, 2).map(job => job.name), ['daily', 'packaged']);
    assert.deepEqual(new Set(days.flat().map(job => job.name)), new Set(interactionJobs(0, 'all').map(job => job.name)));
  }
  assert.throws(() => interactionJobs(-1));
  assert.throws(() => interactionJobs(9, 'bad'));
});

await test('the nightly reader accepts every declared interaction timing', t => {
  const dir = mkdtempSync(join(tmpdir(), 'interaction-metrics-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const metrics = Object.entries(indicators).flatMap(([name, keys]) => keys.map(key => ({
    name: `interaction.${name}.${key}`, kind: 'wallclock', unit: 'ms', value: 25, baseline: 20, labels: {},
  })));
  const doc = { schema: 1, source: 'perf', platform: 'linux', commit: 'today', metrics };
  writeFileSync(join(dir, 'interaction.json'), JSON.stringify(doc));
  const { documents, problems } = readMetricDocuments(dir);
  assert.deepEqual(problems, []);
  assert.deepEqual(documents, [doc]);
});

await test('checks prediction and screenshot timing on builds that default to prediction', () => {
  const jobs = interactionJobs(0, 'all');
  const enabled = jobs.filter(job => job.files.split(' ').includes('submit'));
  assert.deepEqual(enabled.map(job => job.name), ['daily', 'desktop', 'windows']);
  assert.deepEqual(jobs.filter(job => job.submitReference), enabled);
  assert.deepEqual(new Set(enabled.map(job => job.submitReference)), new Set(['39d41cb5d02ed2e7d9297ba7da98bd97865019dd']));
  assert.deepEqual(indicators.submit, ['text', 'preview', 'image_echo', 'image_dispatch', 'image_total', 'input',
    'echo', 'dispatch', 'total', 'settled', 'off', 'after_image']);
});

function submission(profile, platform) {
  const [job] = interactionJobs(0, profile);
  const labels = { mode: 'compare', profile, pairs: '4', surface: 'web', reference: 'ga', candidate: 'head', submitReference: job.submitReference };
  const timings = indicators.submit.flatMap(key => ['', '.hits', '.ratio', '.delta', '.stalls'].map(suffix => ({
    name: `interaction.submit.${key}${suffix}`, kind: suffix ? 'ratio' : 'wallclock',
    baseline: 10, value: suffix ? 1 : 11, labels: { ...labels },
  })));
  const costs = ['main_bytes', 'prediction_bytes', 'uploaded_bytes'].map(key => ({
    name: 'interaction.submit.' + key, kind: 'count', unit: 'bytes', baseline: 12000, value: 12000, labels: { ...labels },
  }));
  return { source: 'perf', platform, commit: 'today', metrics: [...timings, ...costs] };
}

await test('times conversation and file switches every day and on both rotating platforms', () => {
  const jobs = interactionJobs(0, 'all').filter(job => job.files.split(' ').includes('handoff'));
  assert.deepEqual(jobs.map(job => job.name), ['daily', 'desktop', 'windows']);
});

await test('updates only the Windows request comparison when subagents gain an environment message', () => {
  const jobs = interactionJobs(0, 'all');
  const windows = jobs.find(job => job.name === 'windows');
  assert.equal(windows.reference, '885e1d565921212b10caebe41b8043c803e9d0e0');
  assert.equal(windows.costReference, '2d85444334677e82ecf5dd7ae6a216e0bf38fa53');
  assert.deepEqual(jobs.filter(job => job.costReference).map(job => job.name), ['windows']);
  assert.deepEqual(new Set(jobs.filter(job => job !== windows && !job.packaged).map(job => job.reference)),
    new Set(['fba05fe11870560d3235453eb4bd5e4d0d66ae06']));
  assert.deepEqual(interactionJobs(3).find(job => job.name === 'windows'), windows);
  assert.deepEqual(interactionJobs(0, 'windows'), [windows]);
});

await test('passes each reference build to the right comparison', () => {
  const source = readFileSync(new URL('../.github/workflows/interaction-performance.yml', import.meta.url), 'utf8');
  const { steps } = parse(source).jobs.measure;
  const build = key => steps.find(step => step.with?.commit === `\${{ matrix.${key} }}`);
  const timing = build('reference');
  const cost = build('costReference');
  const submit = build('submitReference');
  assert.equal(submit.with.desktop, '${{ matrix.desktop }}');
  assert.equal(new Set([timing, cost, submit].map(step => step.with.directory)).size, 3);
  const env = steps.find(step => step.env?.PERF_MODE === 'compare').env;
  assert.notEqual(timing.with.directory, cost.with.directory);
  assert.notEqual(timing.id, cost.id);
  assert.equal(env.PERF_REFERENCE_ENTRY, `\${{ steps.installed.outputs.reference || steps.${timing.id}.outputs.entry }}`);
  assert.equal(env.PERF_SUBMIT_REFERENCE_ENTRY, `\${{ steps.${submit.id}.outputs.entry }}`);
  assert.equal(env.PERF_COST_REFERENCE_ENTRY, `\${{ steps.${cost.id}.outputs.entry }}`);
});

await test('rejects mixed Windows comparisons and invalid cost measurements even when every provider passed', () => {
  const [plan] = interactionJobs(0, 'windows');
  const results = {
    suite: 'perf', platform: 'win32', status: 'passed',
    files: ['cost', 'stream', 'continuation', 'first', 'handoff', 'submit'].map(name => ({
      file: name + '.perf.ts', project: 'interaction-perf-windows', passed: 1, failed: 0, skipped: 0,
    })),
  };
  const inputs = { source: 'perf', platform: 'win32', commit: 'today' };
  const timings = ['stream', 'continuation', 'first', 'handoff'].map(name => ({
    ...inputs,
    metrics: indicators[name].flatMap(key => ['', '.hits', '.ratio', '.delta', '.stalls'].map(suffix => ({
      name: `interaction.${name}.${key}${suffix}`, kind: suffix ? 'ratio' : 'wallclock',
      baseline: 10, value: 1,
      labels: { mode: 'compare', profile: 'windows', pairs: '4', surface: 'web', reference: 'base', candidate: 'head' },
    }))),
  }));
  timings.push(submission('windows', 'win32'));
  const costs = ['kimi', 'openai', 'openai_responses', 'anthropic', 'google-genai'].map(type => ({
    name: 'interaction.cost.bytes', value: 600, baseline: 600, kind: 'count', unit: 'bytes',
    labels: { type, profile: 'windows', costReference: plan.costReference },
  }));
  const verify = () => checkMeasurements('windows', 'today', results,
    { documents: [...timings, { ...inputs, metrics: costs }], problems: [] }, 'win32');
  assert.doesNotThrow(verify);
  for (const change of [{ kind: 'wallclock' }, { unit: 'ms' }, { value: 1.5 }, { baseline: 0.5 }]) {
    const original = costs[0];
    costs[0] = { ...original, ...change };
    assert.throws(verify, /cost/);
    costs[0] = original;
  }
  const timing = timings[0].metrics[1];
  timing.labels.reference = 'other';
  assert.throws(verify, /stream/);
  timing.labels.reference = 'base';
  for (const item of timings[1].metrics) item.labels.candidate = 'other';
  assert.throws(verify, /continuation/);
  for (const item of timings[1].metrics) item.labels.surface = 'desktop';
  assert.throws(verify, /continuation/);
  for (const item of timings[1].metrics) item.labels.surface = 'web';
  for (const item of timings[1].metrics) item.labels.candidate = 'head';
  assert.doesNotThrow(verify);
  costs[0].labels.costReference = plan.reference;
  assert.throws(verify, /cost/);
  delete costs[0].labels.costReference;
  assert.throws(verify, /cost/);
});

await test('measures the first prompt and the ability to type again on daily Web, Windows Web and Desktop', () => {
  const jobs = interactionJobs(0, 'all').filter(job => job.files.split(' ').includes('first'));
  assert.deepEqual(jobs.map(job => job.name).toSorted((a, b) => a.localeCompare(b)), ['daily', 'desktop', 'windows']);
  assert.deepEqual(indicators.first, ['echo', 'editable', 'draft', 'dispatch']);
});

await test('reads a long conversation every day and compares the installed Desktop with its last release', () => {
  const jobs = interactionJobs(0, 'all');
  assert.deepEqual(jobs.filter(job => job.files.split(' ').includes('reading')).map(job => job.name), ['daily', 'desktop']);
  assert.ok(indicators.reading.includes('page'));
  const packaged = jobs.filter(job => job.packaged);
  assert.deepEqual(packaged.map(job => [job.name, job.os, job.files]), [['packaged', 'windows-latest', 'packaged']]);
  assert.match(packaged[0].reference, /^kimi-code-desktop@\d+\.\d+\.\d+$/);
});

await test('accepts the nine Web calibrations exactly once, independent of execution order', () => {
  // The nightly reporter's Web IDs after the Changes panel calibration split into two cases.
  const ids = [
    '335d2ce05dc342c0ce3f5e30871da97c', '340a445a81a215052123a3f036991eca', 'c7cf0ecb808803dc8781110bfb3a93ea',
    'eb33c398e0d1b18aafa1b3bb300842a3', '98bd363d749b0a17ed3d8a55e0e0a0d4', '431f1df794a342be1c6a0f2a5ea62eb7',
    'd82fd44488e895f402174e0083649880', '5998e4051f9e455283cd0b3c29e8536f', 'a991ebf5c80672736ece1dd954a1e703',
  ];
  const labels = { mode: 'compare', profile: 'web', pairs: '4', surface: 'web', reference: 'base', candidate: 'head' };
  const documents = ['history', 'agents', 'output', 'command', 'recovery'].map(name => ({
    source: 'perf', platform: 'linux', commit: 'today',
    metrics: indicators[name].flatMap(key => ['', '.hits', '.ratio', '.delta', '.stalls'].map(suffix => ({
      name: `interaction.${name}.${key}${suffix}`, kind: suffix ? 'ratio' : 'wallclock', value: 1, baseline: 1, labels,
    }))),
  }));
  const file = (name, passed) => ({ project: 'interaction-perf-web', file: name + '.perf.ts', passed, failed: 0, skipped: 0 });
  const verify = (passedIds, extra = {}) => checkMeasurements('web', 'today', {
    suite: 'perf', platform: 'linux', status: 'passed',
    files: [file('history', 1), file('background', 3), file('recovery', 1), { ...file('instrument', passedIds.length), passedIds, ...extra }],
  }, { documents, problems: [] }, 'linux');

  assert.doesNotThrow(() => verify(ids.toReversed()));
  for (const id of ids) assert.throws(() => verify(ids.filter(other => other !== id)), /instrument/);
  assert.throws(() => verify([...ids, 'extra']), /instrument/);
  assert.throws(() => verify(ids, { passed: 8 }), /instrument/);
  assert.throws(() => verify(ids, { passedIds: undefined }), /instrument/);
  assert.throws(() => verify(ids.with(4, ids[3])), /instrument/);
  assert.throws(() => verify(ids.with(4, 'unrelated')), /instrument/);
  assert.throws(() => verify(ids, { ambiguousIds: [ids[3]] }), /instrument/);
  assert.throws(() => verify(ids, { skipped: 1 }), /instrument/);
  assert.throws(() => verify(ids, { failed: 1 }), /instrument/);
  documents[0].metrics[0].value = 0;
  assert.throws(() => verify(ids), /history.first/);
});

await test('notices when any comparison fails or leaves no results', () => {
  const [{ reference }] = interactionJobs(0, 'packaged');
  for (const { name } of interactionJobs(0, 'all')) {
    const record = conclusion => ({
      run: { sha: 'today' }, jobs: [{ name: `Performance (interaction) / Performance (${name})`, conclusion }], results: [],
    });
    assert.match(interactionProblems(record('failure'), [])[0], new RegExp(name));
    assert.match(interactionProblems(record('success'), [])[0], new RegExp(name));
  }
  const labels = { mode: 'compare', profile: 'packaged', pairs: '4', surface: 'packaged', reference, candidate: 'canary' };
  const metrics = indicators.packaged.flatMap(key => ['', '.hits', '.ratio', '.delta', '.stalls'].map(suffix => ({
    name: `interaction.packaged.${key}${suffix}`, kind: suffix ? 'ratio' : 'wallclock', baseline: 10, value: suffix ? 1 : 11, labels,
  })));
  const record = {
    run: { sha: 'today' }, jobs: [{ name: 'Performance (interaction) / Performance (packaged)', conclusion: 'success' }],
    results: [{
      suite: 'perf', platform: 'win32', status: 'passed', source: 'e2e-results-interaction-packaged',
      files: [{ file: 'packaged.perf.ts', project: 'interaction-perf-packaged', passed: 1, failed: 0, skipped: 0 }],
    }],
  };
  assert.deepEqual(interactionProblems(record, [{ source: 'perf', platform: 'win32', commit: 'today', metrics }]), []);
});

await test('checks the coding task on everyday Web and in the desktop rotation', () => {
  const jobs = interactionJobs(0, 'all').filter(job => job.files.split(' ').includes('coding'));
  assert.deepEqual(jobs.map(job => job.name).toSorted((a, b) => a.localeCompare(b)), ['daily', 'desktop']);
  assert.deepEqual(indicators.coding, ['compose', 'mention', 'sent', 'dispatch', 'review', 'approve', 'changes', 'diff', 'resume', 'total']);
});

await test('requires unskipped results and current measurements even for a successful performance job', () => {
  const results = {
    suite: 'perf', platform: 'linux', status: 'passed',
    files: ['stream', 'reading', 'terminal', 'continuation', 'worktree', 'coding', 'first', 'handoff', 'submit'].map(name => ({ file: name + '.perf.ts', project: 'interaction-perf-daily', passed: 1, failed: 0, skipped: 0 })),
  };
  const documents = ['stream', 'terminal', 'continuation', 'coding', 'first', 'handoff', 'reading'].map(name => ({
    source: 'perf', platform: 'linux', commit: 'today',
    metrics: indicators[name].flatMap(key => ['', '.hits', '.ratio', '.delta', '.stalls'].map(suffix => ({
      name: `interaction.${name}.${key}${suffix}`, kind: suffix ? 'ratio' : 'wallclock',
      baseline: 10, value: suffix ? 1 : 11,
      labels: { mode: 'compare', profile: 'daily', pairs: '4', surface: name === 'terminal' ? 'terminal' : 'web', reference: 'base', candidate: 'head' },
    }))),
  }));
  const submit = submission('daily', 'linux');
  documents.push(submit);
  const labels = { mode: 'budget', profile: 'daily', surface: 'web', samples: '4', candidate: 'head' };
  const worktree = ['echo', 'dispatch'].flatMap(key => {
    const name = 'interaction.worktree.' + key;
    return [
      { name, value: 90, kind: 'wallclock', unit: 'ms', baseline: key === 'echo' ? 500 : 1000, labels },
      { name: name + '.over', value: 0, kind: 'count', unit: 'samples', labels },
      { name: name + '.stalls', value: 0, kind: 'count', unit: 'samples', labels },
    ];
  });
  documents.push({ source: 'perf', platform: 'linux', commit: 'today', metrics: worktree });
  const verify = () => checkMeasurements('daily', 'today', results, { documents, problems: [] }, 'linux');
  assert.equal(verify().length, indicators.stream.length + indicators.reading.length + indicators.terminal.length + 4 + indicators.coding.length + indicators.first.length + indicators.handoff.length + indicators.submit.length);
  const record = {
    run: { sha: 'today' }, jobs: [{ name: 'Performance (interaction) / Performance (daily)', conclusion: 'success' }],
    results: [{ ...results, source: 'e2e-results-interaction-daily' }],
  };
  assert.deepEqual(interactionProblems(record, documents), []);
  assert.match(interactionProblems(record, documents.slice(1))[0], /stream/);
  assert.match(interactionProblems({ ...record, results: [] }, documents)[0], /daily/);
  const summary = interactionSummary(documents.flatMap(doc => doc.metrics)).join(' ');
  assert.match(summary, /疑似回归 无/);
  assert.match(summary, /stream.dispatch 1\/4/);
  assert.match(summary, /first.editable 1\/4/);
  assert.match(interactionProblems(record, documents.filter(d => d !== documents[4]))[0], /first/);
  assert.match(interactionProblems(record, documents.filter(d => d !== submit))[0], /submit/);
  for (const field of submit.metrics) {
    const saved = submit.metrics;
    submit.metrics = saved.filter(item => item !== field);
    assert.throws(verify, /submit/);
    submit.metrics = saved;
  }
  for (const key of ['candidate', 'reference', 'submitReference']) {
    const labels = submit.metrics[1].labels;
    const saved = labels[key];
    labels[key] = 'other';
    assert.throws(verify, /submit/);
    labels[key] = saved;
  }
  for (const field of submit.metrics.filter(item => item.unit === 'bytes')) {
    const max = field.name.endsWith('.uploaded_bytes') ? 0 : 1024;
    field.value = field.baseline + max;
    assert.doesNotThrow(verify);
    field.value++;
    assert.throws(verify, /submit/);
    field.value = field.baseline;
  }
  const switches = documents.find(d => d.metrics.some(m => m.name === 'interaction.handoff.open'));
  assert.match(interactionProblems(record, documents.filter(d => d !== switches))[0], /handoff/);
  for (const key of ['open', 'start_typing', 'input', 'tree', 'preview', 'next', 'back', 'restore', 'continue_typing', 'resume']) {
    const field = switches.metrics.find(m => m.name === `interaction.handoff.${key}.stalls`);
    assert.ok(field);
    switches.metrics = switches.metrics.filter(m => m !== field);
    assert.throws(verify, /handoff/);
    switches.metrics.push(field);
  }
  const firstDraft = documents[4].metrics.find(m => m.name === 'interaction.first.draft.stalls');
  documents[4].metrics = documents[4].metrics.filter(m => m !== firstDraft);
  assert.throws(verify, /first.draft/);
  documents[4].metrics.push(firstDraft);
  labels.candidate = 'other';
  assert.throws(verify, /worktree/);
  labels.candidate = 'head';
  assert.match(summary, /worktree.echo 0\/4/);
  assert.match(interactionProblems(record, documents.slice(0, -1))[0], /worktree/);
  assert.match(interactionProblems(record, documents.filter((_, i) => i !== 2))[0], /continuation/);
  assert.match(interactionProblems(record, documents.filter((_, i) => i !== 3))[0], /coding/);
  const incomplete = documents[3].metrics.pop();
  assert.throws(verify, /coding.total/);
  documents[3].metrics.push(incomplete);
  labels.samples = '3';
  assert.throws(verify, /worktree/);
  labels.samples = '4';
  worktree[0].value = 500;
  assert.throws(verify, /worktree.echo/);
  worktree[0].value = 90;
  worktree[2].value = 1;
  assert.throws(verify, /worktree.echo/);
  worktree[2].value = 0;
  worktree[1].value = 3;
  assert.throws(verify, /worktree.echo/);
  worktree[1].value = 0;
  const last = worktree.pop();
  assert.throws(verify, /worktree/);
  worktree.push(last);
  const completed = {
    ...record,
    run: { ...record.run, id: 1, createdAt: '2026-12-19T20:07:00Z', url: 'https://example.org/1' },
    results: record.results.map(row => ({ ...row, failures: [], errors: [] })),
  };
  const merged = scorecard({ record: completed, history: [], metricDocuments: documents });
  assert.ok(!merged.problems.some(p => p.includes('交互性能')));
  assert.match(scorecardMarkdown(merged), /交互性能/);
  const missing = scorecard({ record: completed, history: [], metricDocuments: documents.slice(1) });
  assert.ok(missing.problems.some(p => p.includes('证据不完整')));
  assert.doesNotMatch(scorecardMarkdown(missing), /疑似回归 无/);
  results.files[0].skipped++;
  assert.throws(verify, /stream/);
  results.files[0].skipped--;
  documents[0].commit = 'yesterday';
  assert.throws(verify, /stream/);
  documents[0].commit = 'today';
  const metric = documents[0].metrics[0];
  documents[0].metrics.push(metric);
  assert.throws(verify, /ready/);
  documents[0].metrics.pop();
  documents[0].metrics.splice(0, 5);
  assert.throws(verify, /ready/);
  documents.splice(1, 1);
  assert.throws(verify, /terminal/);
});
