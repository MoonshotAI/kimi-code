import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildTimings, checkGhVersion, parseShardLog, usableShard } from './vitest-timings.mjs';

const ESC = '\u001B';

function shardLog(fileLines, { total = fileLines.length, duration = '10.00s (transform 4.00s, setup 1.50s, import 2.00s, tests 9.00s, environment 500ms)' } = {}) {
  return [
    '2026-12-03T16:06:10.0000000Z  RUN  v4.1.4 /home/runner/work/kimi-code/kimi-code',
    ...fileLines,
    '2026-12-03T16:10:15.0000000Z  Test Files  2 passed | 1 skipped (' + total + ')',
    `2026-12-03T16:10:15.0000000Z    Duration  ${duration}`,
    '2026-12-03T16:10:16.0000000Z Post job cleanup.',
  ].join('\n');
}

function shard(entries, overheadMs = 1000, totalFiles = entries.length) {
  return { files: new Map(entries), totalFiles, overheadMs };
}

await test('reads per-file test times, skipped files and the overhead phases of a shard log', () => {
  const parsed = parseShardLog(
    shardLog([
      `2026-12-03T16:06:23.4348754Z  ${ESC}[32m✓${ESC}[39m  ${ESC}[30m@moonshot-ai/app-client${ESC}[39m  test/model.test.ts (92 tests) 279ms`,
      '2026-12-03T16:06:24.3347271Z      ✓ a slow case inside the file  991ms',
      `2026-12-03T16:06:30.1000000Z  │ Waiting for answer…   │${ESC}]8;;\u0007${ESC}[?2026l${ESC}[?25l ✓  cli  test/tui/picker.test.ts (49 tests) 308ms`,
      '2026-12-03T16:06:31.0000000Z  ↓  kimi-code-app  tests/main/windows-only.test.ts (3 tests | 3 skipped)',
    ], { total: 3 }),
  );
  assert.deepEqual([...parsed.files], [
    ['@moonshot-ai/app-client test/model.test.ts', 279],
    ['cli test/tui/picker.test.ts', 308],
    ['kimi-code-app tests/main/windows-only.test.ts', 0],
  ]);
  assert.equal(parsed.totalFiles, 3);
  assert.equal(parsed.overheadMs, 4000);
});

await test('rejects a shard log without the Vitest summary', () => {
  assert.equal(parseShardLog('2026-12-03T16:06:23.4348754Z  ✓  cli  test/a.test.ts (1 test) 5ms'), undefined);
});

await test('fails on a duration phase it cannot read', () => {
  assert.throws(() => parseShardLog(shardLog([], { duration: '10.00s (transform 4.00s, import two seconds)' })), /import two seconds/);
});

await test('uses a shard only when its log names nearly every file it ran', () => {
  assert.equal(usableShard(shard([['p a.test.ts', 1]], 0, 1)), true);
  assert.equal(usableShard(shard([['p a.test.ts', 1]], 0, 2)), false);
  assert.equal(usableShard(undefined), false);
});

await test('needs at least three complete runs', () => {
  const run = { id: 1, shards: [shard([['p a.test.ts', 1]])] };
  assert.throws(() => buildTimings([run, run]), /at least 3/);
});

await test('lists files at or above one second by their median plus the per-file overhead and folds the rest into the default', () => {
  const runs = [
    { id: 3, shards: [shard([['p slow.test.ts', 4000], ['p edge.test.ts', 1000]], 2000), shard([['p fast.test.ts', 100], ['p new.test.ts', 300]], 2000)] },
    { id: 2, shards: [shard([['p slow.test.ts', 6000], ['p edge.test.ts', 1000], ['p fast.test.ts', 200]], 3000, 3)] },
    { id: 1, shards: [shard([['p slow.test.ts', 5000], ['p edge.test.ts', 900], ['p fast.test.ts', 150]], 1800, 3)] },
  ];
  assert.deepEqual(buildTimings(runs), {
    runs: [3, 2, 1],
    defaultMs: 1200,
    files: { 'p edge.test.ts': 2000, 'p slow.test.ts': 6000 },
  });
});

await test('keeps a slow file whose line is missing from the newest run', () => {
  const runs = [
    { id: 3, shards: [shard([['p fast.test.ts', 100]], 1000, 2)] },
    { id: 2, shards: [shard([['p fast.test.ts', 100], ['p slow.test.ts', 8000]], 1000, 2)] },
    { id: 1, shards: [shard([['p fast.test.ts', 100], ['p slow.test.ts', 9000]], 1000, 2)] },
  ];
  assert.deepEqual(buildTimings(runs).files, { 'p slow.test.ts': 9000 });
});

await test('accepts gh 2.97.0 or later and names the required version otherwise', () => {
  for (const version of ['2.97.0', '2.102.0', '3.0.0']) checkGhVersion(`gh version ${version} (2026-09-30)\nhttps://github.com/cli/cli/releases/tag/v${version}\n`);
  assert.throws(() => checkGhVersion('gh version 2.96.0 (2026-07-02)\n'), /gh 2\.97\.0 or later.*found gh 2\.96\.0/);
  assert.throws(() => checkGhVersion('gh version 1.99.9 (2021-01-01)\n'), /found gh 1\.99\.9/);
  assert.throws(() => checkGhVersion('gh version DEV\n'), /cannot read the gh version/);
});
