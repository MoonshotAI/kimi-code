import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { BaseSequencer } from 'vitest/node';

import { estimateCost, parseTimings, planShards, TIMINGS_FILE, TimedSequencer, timingKey } from './vitest-shards.mjs';

const ROOT = join('/repo', 'apps', 'cli');

function spec(project, path, root = ROOT) {
  return { project: { name: project, config: { root, sequence: { groupOrder: 0 } } }, moduleId: join(root, path) };
}

function sequencer(shard, timings, cache) {
  return new TimedSequencer({ config: { shard, root: '/repo' }, cache }, timings);
}

function order(instance, files) {
  // oxlint-disable-next-line unicorn/no-array-sort -- Vitest's sequencer API names this method sort; it is not Array#sort
  return instance.sort(files);
}

function loadsOf(entries, shards) {
  return shards.map((shard) => shard.reduce((total, index) => total + entries[index].cost, 0));
}

const timings = { defaultMs: 100, files: { 'cli test/slow.test.ts': 9000, 'cli test/medium.test.ts': 4000, 'core test/heavy.test.ts': 8000 } };
const specs = [
  spec('cli', 'test/a.test.ts'),
  spec('cli', 'test/slow.test.ts'),
  spec('core', 'test/heavy.test.ts', join('/repo', 'packages', 'core')),
  spec('cli', 'test/b.test.ts'),
  spec('cli', 'test/medium.test.ts'),
  spec('core', 'test/c.test.ts', join('/repo', 'packages', 'core')),
];

await test('the committed timing table parses', () => {
  const table = parseTimings(readFileSync(TIMINGS_FILE, 'utf8'));
  assert.ok(table.defaultMs > 0);
  assert.ok(Object.keys(table.files).length > 0);
});

await test('rejects a timing table without a default or with a non-numeric entry', () => {
  assert.throws(() => parseTimings('{"files":{}}'), /defaultMs/);
  assert.throws(() => parseTimings('{"defaultMs":1}'), /files/);
  assert.throws(() => parseTimings('{"defaultMs":1,"files":{"cli a.test.ts":"slow"}}'), /cli a\.test\.ts/);
  assert.throws(() => parseTimings('{"defaultMs":-1,"files":{}}'), /defaultMs/);
});

await test('keys a test file by its project name and project-relative POSIX path', () => {
  assert.equal(timingKey('cli', ROOT, join(ROOT, 'test', 'cli', 'print.test.ts')), 'cli test/cli/print.test.ts');
});

await test('estimates a listed file from the table and any other file from the default', () => {
  assert.equal(estimateCost(timings, 'cli test/slow.test.ts'), 9000);
  assert.equal(estimateCost(timings, 'cli test/new.test.ts'), 100);
  assert.equal(estimateCost(timings, 'constructor'), 100);
});

await test('places every entry in exactly one shard', () => {
  const entries = Array.from({ length: 23 }, (_, index) => ({ key: `p f${index}`, cost: (index * 37) % 11 }));
  const shards = planShards(entries, 5);
  assert.equal(shards.length, 5);
  assert.deepEqual(shards.flat().toSorted((a, b) => a - b), entries.map((_, index) => index));
});

await test('spreads the heaviest files over different shards and keeps loads within one file of each other', () => {
  const entries = [
    { key: 'p heavy-a', cost: 100 },
    { key: 'p heavy-b', cost: 90 },
    ...Array.from({ length: 40 }, (_, index) => ({ key: `p small-${index}`, cost: 5 })),
  ];
  const shards = planShards(entries, 3);
  const shardOf = (key) => shards.findIndex((shard) => shard.some((index) => entries[index].key === key));
  assert.notEqual(shardOf('p heavy-a'), shardOf('p heavy-b'));
  const loads = loadsOf(entries, shards);
  assert.ok(Math.max(...loads) - Math.min(...loads) <= 100, `loads ${loads.join(', ')}`);
});

await test('assigns the same files to each shard whatever order the files arrive in', () => {
  const entries = Array.from({ length: 30 }, (_, index) => ({ key: `p f${index}`, cost: index % 4 }));
  const reversed = entries.toReversed();
  const keysOf = (list, shards) => shards.map((shard) => shard.map((index) => list[index].key).toSorted());
  assert.deepEqual(keysOf(entries, planShards(entries, 4)), keysOf(reversed, planShards(reversed, 4)));
});

await test('leaves extra shards empty when there are fewer files than shards', () => {
  assert.deepEqual(planShards([{ key: 'p only', cost: 1 }], 3), [[0], [], []]);
});

await test('runs every spec on exactly one shard even when each shard process lists the specs in a different order', async () => {
  const arrivals = [specs, specs.toReversed(), [...specs.slice(3), ...specs.slice(0, 3)]];
  const runs = await Promise.all([1, 2, 3].map((index) => sequencer({ index, count: 3 }, timings).shard(arrivals[index - 1])));
  const ran = runs.flat();
  assert.equal(ran.length, specs.length);
  assert.deepEqual(new Set(ran), new Set(specs));
});

await test('starts the most expensive files of a shard first, across projects', async () => {
  const sorted = await order(sequencer({ index: 1, count: 1 }, timings), specs);
  assert.deepEqual(
    sorted.map((entry) => timingKey(entry.project.name, entry.project.config.root, entry.moduleId)),
    ['cli test/slow.test.ts', 'core test/heavy.test.ts', 'cli test/medium.test.ts', 'cli test/a.test.ts', 'cli test/b.test.ts', 'core test/c.test.ts'],
  );
});

await test('keeps the default Vitest order when the run is not sharded', async () => {
  const cache = { getFileTestResults: () => undefined, getFileStats: (key) => ({ size: key.length }) };
  const expected = await order(new BaseSequencer({ config: { root: '/repo' }, cache }), specs);
  assert.deepEqual(await order(sequencer(undefined, timings, cache), specs), expected);
});
