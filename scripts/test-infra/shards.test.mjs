import assert from 'node:assert/strict';
import { test } from 'node:test';

import { shardFiles } from '../../tests/e2e/support/shards.ts';
import { timings } from '../e2e-shard-timings.mjs';
import { planShards } from './plan.mjs';

const files = ['self-test/expect-tool.spec.ts', 'self-test/expect-reply.spec.ts', 'scenarios/a.spec.ts', 'scenarios/中文 file.spec.ts', 'self-test/expect-sessions.spec.ts'];

await test('partitions the entire discovery deterministically including new files', () => {
  for (const platform of ['linux', 'win32', 'darwin']) {
    for (const mode of ['nightly', 'balanced']) {
      const groups = shardFiles(platform, 'web', files, 3, mode);
      assert.deepEqual(groups, shardFiles(platform, 'web', files.toReversed(), 3, mode));
      assert.ok(groups.every(group => group.length > 0));
      assert.deepEqual(new Set(groups.flat()), new Set(files));
      assert.equal(groups.flat().length, files.length);
    }
  }
  assert.throws(() => shardFiles('linux', 'web', ['only'], 2, 'balanced'), /Invalid/);
  assert.throws(() => shardFiles('linux', 'web', ['a', 'a'], 2, 'balanced'), /Invalid/);
});

await test('keeps Web and its insecure variant together and rejects a missing or repeated shard', () => {
  const catalog = {
    reports: [1, 2].map(current => ({ source: `web-${current}`, platform: 'win32', projects: ['web', 'web-insecure'], shard: { current, total: 2 } })),
    cases: files.flatMap(file => ['web', 'web-insecure'].map(project => ({ file, projects: [{ project, runs: true }] }))),
  };
  planShards(catalog, 'balanced');
  assert.equal(catalog.reports.flatMap(report => report.files).length, files.length);
  assert.throws(() => planShards({ ...catalog, reports: catalog.reports.slice(1) }, 'balanced'), /Missing/);
  assert.throws(() => planShards({ ...catalog, reports: [catalog.reports[0], catalog.reports[0]] }, 'balanced'), /duplicate/);
});

await test('a missing timing cannot drop a file and a single slow night cannot dominate the estimate', () => {
  const night = (id, duration) => ({
    run: { id },
    results: ['linux', 'win32', 'darwin'].flatMap(platform => ['web', 'desktop', 'tui', 'acp'].map(projectName => ({
      platform, source: `e2e-results-${projectName}`, repeatEach: 1,
      cases: [{ projectName, file: 'a.spec.ts', duration, status: 'passed', repeat: 0 }],
    }))),
  });
  const data = timings([night(1, 1), night(2, 10), night(3, 40000)]);
  assert.deepEqual(data.files['a.spec.ts'], Array(6).fill(10));
  assert.deepEqual(data.followMs, { desktop: 10, web: 10 });
  assert.throws(() => timings([night(1, 100), night(1, 120)]), /Repeated/);
});

await test('only the five-slot macOS schedule leaves room for a following job', () => {
  const costs = {
    groups: ['darwin/web', 'linux/web'], followMs: { web: 6 },
    files: { a: [6, 6], b: [5, 5], c: [4, 4], d: [3, 3], e: [2, 2] },
  };
  const assign = (platform, mode, names = Object.keys(costs.files)) => shardFiles(platform, 'web', names, 2, mode, costs);
  const ordinary = assign('darwin', 'balanced');
  assert.deepEqual(ordinary, [['a', 'd', 'e'], ['b', 'c']]);
  assert.deepEqual(assign('linux', 'nightly'), ordinary);
  assert.deepEqual(assign('darwin', 'nightly'), [['a', 'b', 'e'], ['c', 'd']]);
  assert.deepEqual(assign('darwin', 'nightly', ['new', 'other']), [['new'], ['other']]);
  costs.files.a[0] = -1;
  assert.throws(() => assign('darwin', 'nightly'), /Invalid timing/);
});
