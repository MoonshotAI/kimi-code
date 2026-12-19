import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { catalogProblems, readCatalog, sourceProblems } from './e2e-cache-catalog.mjs';

const KEEPS_SPEC = 'tests/e2e/scenarios/cache/restart-keeps-the-prefix.spec.ts';
const BREAKS_SPEC = 'tests/e2e/scenarios/cache/undo-breaks-the-history.spec.ts';
const KAP = 'tests/scenarios/prompt-cache.test.ts';
const files = {
  [KEEPS_SPEC]: "scenario('keeps the prefix', {}, async () => {});",
  [BREAKS_SPEC]: "model.expectCacheBreak('the user withdrew the last prompt', { at: 'history' });",
  [KAP]: "describe('a session turning plan mode on', () => {});",
  'tests/e2e/scenarios/approval/reject-keeps-file.spec.ts': "scenario('rejects', {}, async () => {});",
};
const readText = (file) => files[file];
const keeps = { id: 'A1', operation: 'Restart and continue', promise: 'keeps', coverage: [{ kind: 'explicit', test: KEEPS_SPEC }] };
const breaks = {
  id: 'A5',
  operation: 'Undo the last prompt',
  promise: 'breaks',
  break: { at: 'history', reason: 'the user withdrew the last prompt' },
  coverage: [{ kind: 'explicit', test: BREAKS_SPEC }],
};
const check = (entries, scenarios = [KEEPS_SPEC, BREAKS_SPEC]) => catalogProblems({ entries, scenarios, readText });

await test('checks each catalogued break against the location declared in its tests', () => {
  const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
  const { entries } = readCatalog(read('tests/e2e/scenarios/cache/catalog.yaml'));
  const declared = entries.filter((item) => item.promise === 'breaks');
  assert.ok(declared.length > 0);
  for (const entry of declared) {
    const audit = (item) => catalogProblems({ entries: [item], scenarios: [], readText: read });
    assert.deepEqual(audit(entry), [], entry.id);
    const at = entry.break.at === 'history' ? 'header' : 'history';
    const errors = audit({ ...entry, break: { ...entry.break, at } });
    assert.ok(errors.some((message) => message.startsWith(`${entry.id}:`) && message.includes(at)), entry.id);
  }
});

await test('pairs a real call with its own reason and location, ignoring comments and unused constants', () => {
  const audit = (source) => catalogProblems({ entries: [breaks], scenarios: [], readText: () => source });
  const reason = "const WHY = 'the user withdrew the last prompt';";
  const call = "model.expectCacheBreak(WHY, { at: 'history', keepsBefore: question });";
  assert.deepEqual(audit(reason + call), []);
  assert.deepEqual(audit(reason + "scenario('undo', {}, async () => { " + call + " });"), []);
  for (const body of [
    '',
    '// ' + call,
    JSON.stringify(call),
    "function unused() { " + call + " }",
    "scenario('undo', {}, async () => { const WHY = 'different'; " + call + " });",
    "test.skip('undo', () => { " + call + " });",
    "model.expectCacheBreak(WHY);",
    "model.expectCacheBreak(WHY, { at: 'history', ...overrides });",
    "model.expectCacheBreak(WHY, { at: 'header' }); model.expectCacheBreak('other', { at: 'history' });",
  ]) assert.ok(audit(reason + body).length > 0, body);
  assert.deepEqual(catalogProblems({ entries: [keeps], scenarios: [], readText: () => '// ' + call }), []);
});

await test('requires a matching named lower-layer test, allowing extra coverage without a declaration', () => {
  const engine = 'packages/core/test/refresh.test.ts';
  const coverage = ['first', 'last'].map((name) => ({ kind: 'engine', test: engine, case: name }));
  const audit = (source) => catalogProblems({ entries: [{ ...breaks, coverage }], scenarios: [], readText: () => source });
  const declaration = "model().expectCacheBreak('the user withdrew the last prompt', { at: 'history' });";
  const first = "it('first', () => {});";
  const correct = "test(`last ${variant}`, async () => { " + declaration + " });";
  assert.deepEqual(audit(first + correct), []);
  assert.ok(audit(first + "it('last', () => {}); it('sibling', () => { " + declaration + " });").length > 0);
  assert.ok(audit(first + correct.replace('test(', 'test.skip(')).length > 0);
  assert.ok(audit(first + correct.replace("at: 'history'", "at: 'header'")).length > 0);
  assert.ok(audit(first + "it('last', () => {}); it('not last', () => { " + declaration + " });").length > 0);
});

await test('accepts covered entries of every kind and entries that only record a gap', () => {
  assert.deepEqual(
    check([
      keeps,
      breaks,
      { id: 'B2', operation: 'Plan mode', promise: 'keeps', coverage: [{ kind: 'kap', test: KAP, case: 'turning plan mode on' }], gap: 'Needs a plan mode action.' },
      { id: 'D1', operation: 'Reject', promise: 'keeps', coverage: [{ kind: 'implicit', test: 'tests/e2e/scenarios/approval/reject-keeps-file.spec.ts' }] },
      { id: 'B7', operation: 'Add a directory', promise: 'unknown', gap: 'Find out what the product does.' },
    ]),
    [],
  );
});

await test('reads the entries and sources lists and rejects a catalog without them', () => {
  const catalog = readCatalog('entries:\n  - id: A1\nsources:\n  - kind: config\n    name: thinking\n');
  assert.deepEqual(catalog, { entries: [{ id: 'A1' }], sources: [{ kind: 'config', name: 'thinking' }], problems: [] });
  assert.deepEqual(readCatalog('items: []\n').problems, [
    'tests/e2e/scenarios/cache/catalog.yaml must have an entries list',
    'tests/e2e/scenarios/cache/catalog.yaml must have a sources list',
  ]);
});

await test('requires an id, an operation, a promise and either coverage or a gap', () => {
  assert.deepEqual(check([{ id: 'X1', promise: 'maybe' }], []), [
    'X1: id must be a group letter A-F followed by a number',
    'X1: operation must say what the user does or what happens',
    'X1: promise must be one of keeps, breaks, unknown',
    'X1: list the tests that cover it, or say in gap what is missing',
  ]);
});

await test('requires where and why a break happens, and only for a promise of breaks', () => {
  assert.deepEqual(check([keeps, { ...breaks, break: { at: 'tools' } }]), [
    'A5: a break needs break.at (header or history) and break.reason, the reason the scenario declares with model.expectCacheBreak()',
  ]);
  assert.deepEqual(check([{ ...keeps, break: { at: 'history', reason: 'no' } }, breaks]), ['A1: only a promise of breaks takes a break']);
});

await test('ties explicit coverage to what the cache scenario declares', () => {
  assert.deepEqual(check([{ ...keeps, coverage: [{ kind: 'explicit', test: BREAKS_SPEC }] }, { ...breaks, coverage: [{ kind: 'explicit', test: KEEPS_SPEC }] }]), [
    'A1: tests/e2e/scenarios/cache/undo-breaks-the-history.spec.ts declares a cache break, but the promise is keeps',
    'A5: tests/e2e/scenarios/cache/restart-keeps-the-prefix.spec.ts must declare the break with model.expectCacheBreak("the user withdrew the last prompt", …)',
  ]);
});

await test('puts each kind of coverage in its own place and requires the file and the case to exist', () => {
  assert.deepEqual(
    check([
      keeps,
      breaks,
      {
        id: 'D2',
        operation: 'Answer',
        promise: 'keeps',
        coverage: [
          { kind: 'explicit', test: 'tests/e2e/scenarios/approval/reject-keeps-file.spec.ts' },
          { kind: 'implicit', test: KEEPS_SPEC },
          { kind: 'kap', test: 'tests/scenarios/missing.test.ts' },
          { kind: 'kap', test: KAP, case: 'turning swarm mode on' },
          { kind: 'unit', test: KAP },
        ],
      },
    ]),
    [
      'D2: explicit coverage must point at a scenario in tests/e2e/scenarios/cache/, got "tests/e2e/scenarios/approval/reject-keeps-file.spec.ts"',
      'D2: implicit coverage must point at a scenario in tests/e2e/scenarios/ outside tests/e2e/scenarios/cache/, got "tests/e2e/scenarios/cache/restart-keeps-the-prefix.spec.ts"',
      'D2: tests/scenarios/missing.test.ts does not exist',
      'D2: tests/scenarios/prompt-cache.test.ts has no case "turning swarm mode on"',
      'D2: coverage kind must be one of explicit, implicit, kap, engine',
    ],
  );
});

await test('keeps an unknown promise out of cache scenarios', () => {
  assert.deepEqual(check([keeps, breaks, { id: 'C5', operation: 'Browser control', promise: 'unknown', coverage: [{ kind: 'explicit', test: KEEPS_SPEC }] }]), [
    'C5: an unknown promise needs a gap that says what to find out',
    'C5: a scenario cannot assert an unknown promise; settle the promise first',
  ]);
});

await test('requires every cache scenario to be listed and every id to be unique', () => {
  assert.deepEqual(check([keeps, { ...keeps, coverage: [{ kind: 'explicit', test: KEEPS_SPEC }] }]), [
    'A1 is listed twice',
    'tests/e2e/scenarios/cache/undo-breaks-the-history.spec.ts is a cache scenario, but no entry in tests/e2e/scenarios/cache/catalog.yaml lists it as explicit coverage',
  ]);
});

const RESOLVER = { kind: 'resolver', name: 'tool-select', affects: 'request', entries: ['A1'] };
const METADATA = { kind: 'resolver', name: 'agent-request-metadata', affects: 'nothing', reason: 'It only adds a header; providers cache the body.' };
const COMPACTION = { kind: 'rebuild', name: 'replaceHistory compaction', file: 'packages/core/src/compaction.ts', affects: 'request', gap: 'Needs the random operation sequence.' };
const found = [
  { kind: 'resolver', name: 'tool-select', where: 'packages/core/src/loop.ts:3' },
  { kind: 'resolver', name: 'agent-request-metadata', where: 'packages/core/src/loop.ts:4' },
  { kind: 'rebuild', name: 'replaceHistory compaction', file: 'packages/core/src/compaction.ts', where: 'packages/core/src/compaction.ts:9' },
];
const checkSources = (sources, present = found) => sourceProblems({ sources, entries: [keeps, breaks], found: present });

await test('accepts sources that cover the code, each with entries, a gap or a reason', () => {
  assert.deepEqual(checkSources([RESOLVER, METADATA, COMPACTION]), []);
});

await test('reports code that is not in sources and sources the code no longer has', () => {
  assert.deepEqual(checkSources([RESOLVER, METADATA, { ...COMPACTION, file: 'packages/core/src/old.ts' }, { kind: 'command', name: 'clear', affects: 'request', entries: ['A5'] }]), [
    'rebuild replaceHistory compaction in packages/core/src/compaction.ts (packages/core/src/compaction.ts:9) is not in sources; list it with affects: request and the entries that cover what it changes (or a gap), or with affects: nothing and the reason it cannot change what the product sends to the model service',
    'rebuild replaceHistory compaction in packages/core/src/old.ts is in sources, but the code no longer has it; remove it',
    'command clear is in sources, but the code no longer has it; remove it',
  ]);
});

await test('requires what a source affects, and entries or a gap for the request, a reason for nothing', () => {
  assert.deepEqual(
    checkSources([
      { ...RESOLVER, entries: ['A1', 'Z9'] },
      { kind: 'resolver', name: 'agent-request-metadata', affects: 'nothing', entries: ['A1'] },
      { ...COMPACTION, gap: undefined },
    ]),
    [
      'resolver tool-select: entry "Z9" does not exist',
      'resolver agent-request-metadata: a source that cannot change the request needs a reason that says why',
      'resolver agent-request-metadata: a source that cannot change the request takes no entries and no gap',
      'rebuild replaceHistory compaction in packages/core/src/compaction.ts: a source that can change the request needs the entries that cover what it changes, or a gap that says what no test covers yet',
    ],
  );
  assert.deepEqual(checkSources([{ ...RESOLVER, affects: 'maybe' }, METADATA, COMPACTION]), ['resolver tool-select: affects must be one of request, nothing']);
});

await test('checks the kind, the name, the file of a rebuild, unknown fields and duplicates', () => {
  assert.deepEqual(
    checkSources([RESOLVER, { ...RESOLVER }, { ...METADATA, file: 'packages/core/src/loop.ts', entry: 'A1' }, { ...COMPACTION, file: undefined }, { kind: 'hook', affects: 'nothing', reason: 'x' }], []),
    [
      'resolver tool-select is listed twice',
      'resolver agent-request-metadata in packages/core/src/loop.ts: unknown field entry; a source takes kind, name, file, affects, entries, gap, reason',
      'resolver agent-request-metadata in packages/core/src/loop.ts: only a rebuild takes a file',
      'rebuild replaceHistory compaction: a rebuild needs the file of its call site',
      'source 5: kind must be one of resolver, recovery, rebuild, record, command, config',
      'source 5: name must say which hook it is',
      'resolver tool-select is in sources, but the code no longer has it; remove it',
      'resolver agent-request-metadata in packages/core/src/loop.ts is in sources, but the code no longer has it; remove it',
      'rebuild replaceHistory compaction is in sources, but the code no longer has it; remove it',
    ],
  );
});
