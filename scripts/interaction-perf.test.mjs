import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkMeasurements, interactionJobs } from './interaction-perf.mjs';

await test('runs the daily comparison on every UTC day and covers all profiles in any week', () => {
  const names = offset => Array.from({ length: 7 }, (_, index) => interactionJobs(offset + index));
  for (const offset of [0, 1, 31]) {
    const days = names(offset);
    for (const day of days) assert.equal(day[0].name, 'daily');
    assert.deepEqual(new Set(days.flat().map(job => job.name)), new Set(interactionJobs(0, 'all').map(job => job.name)));
  }
  assert.throws(() => interactionJobs(-1));
  assert.throws(() => interactionJobs(9, 'bad'));
});

await test('requires unskipped results and current measurements even for a successful performance job', () => {
  const results = {
    suite: 'perf', platform: 'linux', status: 'passed',
    files: ['stream', 'terminal'].map(name => ({ file: name + '.perf.ts', project: 'interaction-perf', passed: 1, failed: 0, skipped: 0 })),
  };
  const documents = ['stream', 'terminal'].map(name => ({
    source: 'perf', platform: 'linux', commit: 'today',
    metrics: ['', '.hits', '.ratio'].map(suffix => ({
      name: `interaction.${name}.feedback${suffix}`, kind: suffix ? 'ratio' : 'wallclock',
      baseline: 10, value: suffix ? 1 : 11, labels: { mode: 'compare' },
    })),
  }));
  const verify = () => checkMeasurements('daily', 'today', results, { documents, problems: [] }, 'linux');
  assert.equal(verify().length, 2);
  results.files[0].skipped++;
  assert.throws(verify, /stream/);
  results.files[0].skipped--;
  documents[0].commit = 'yesterday';
  assert.throws(verify, /stream/);
  documents[0].commit = 'today';
  documents[0].metrics.pop();
  assert.throws(verify, /feedback/);
  documents.pop();
  assert.throws(verify, /terminal/);
});
