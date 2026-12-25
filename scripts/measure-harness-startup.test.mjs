import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ENTRIES, formatTable, median, METRICS, summarize } from './measure-harness-startup.mjs';

const sample = (value) => Object.fromEntries(METRICS.map(({ key }) => [key, value]));

await test('takes the middle sample, or the mean of the two middle ones', () => {
  assert.equal(median([30, 10, 20]), 20);
  assert.equal(median([40, 10, 20, 30]), 25);
  assert.throws(() => median([]));
});

await test('summarizes every metric with its median and range', () => {
  const summary = summarize([sample(30), sample(10), sample(20)]);
  assert.deepEqual(Object.keys(summary), METRICS.map(({ key }) => key));
  for (const { key } of METRICS) assert.deepEqual(summary[key], { median: 20, min: 10, max: 30 });
});

await test('prints one row per entry with the range next to each median', () => {
  const results = ENTRIES.map(({ label }, index) => ({ label, bundle_mb: index + 0.25, summary: summarize([sample(10), sample(20), sample(60)]) }));
  const lines = formatTable(results).split('\n');
  assert.equal(lines.length, ENTRIES.length + 2);
  assert.equal(lines[0], '| Entry | Bundle | Module load (ms) | Create (ms) | First session (ms) | Total (ms) | RSS (MB) | Heap used (MB) |');
  assert.equal(lines[2], `| Node alone | 0.3 MB |${' 20 (10–60) |'.repeat(METRICS.length)}`);
});
