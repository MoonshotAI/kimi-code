import assert from 'node:assert/strict';
import { test } from 'node:test';

import { imports } from './test-infra/receipts/changes.mjs';
import { digest, verify } from './test-infra/receipts/inventory.mjs';
import { modulePriorities } from './test-infra/receipts/priority.mjs';
import { plan } from './test-infra/receipts/queue.mjs';

const base = 'a'.repeat(40);
const event = { base, checkout: 'b'.repeat(40), head: 'c'.repeat(40) };
const file = 'apps/kimi-code/test/tui/old.test.ts';
const target = 'scenarios/accounts/open.spec.ts';
const projects = ['cli', 'cli-tui-dom'];
const units = projects.map(project => ({ runner: 'vitest', project, file }));
const e2e = ['linux', 'win32', 'darwin'].map(os => ({ os, project: 'web', file: target, id: 'old', kind: 'scenario' }));
const old = { base, units, e2e, problems: [] };
const index = { ...old, digest: digest(old) };

function queue(touched, deleted = [], added = [], links = new Map(), history) {
  const graph = { links, rules: [], scenarios: [] };
  return plan(event, index, { paths: [...touched, ...added], touched, deleted, added,
    freeze: [...touched, ...added], fingerprint: 'snapshot' }, graph, history);
}

test('requires a matching parent and digest before accepting a manifest', () => {
  assert.throws(() => verify(index, event.head));
  assert.throws(() => verify({ ...index, units: [] }, base));
  assert.throws(() => verify({ ...index, e2e: [] }, base));
  assert.equal(queue([]).status, 'empty');
  assert.equal(queue(['docs/start.md']).status, 'documentation');
  assert.equal(queue(['unmapped.config']).status, 'full');
});

test('a rename retains both projects and never trades the deleted file for its replacement', () => {
  const result = queue([file], [file], ['apps/kimi-code/test/tui/new.test.ts']);
  assert.deepEqual(result.units.map(r => r.project), projects);
  assert.deepEqual(modulePriorities(result.units), [[file, 0]]);
  assert.deepEqual(result.deleted, [file]);
  assert.ok(result.added[0].endsWith('new.test.ts'));
});

test('keeps all old platforms on a pure deletion, and expands an unrecognized project change', () => {
  const oldPath = 'tests/e2e/' + target;
  const removed = queue([oldPath], [oldPath]);
  assert.equal(removed.expected.e2e, 3);
  assert.ok(removed.e2e.every(row => row.reason === 'changed-test'));
  const config = queue(['tests/e2e/playwright.config.ts']);
  assert.ok(config.e2e.every(row => row.tier === 2 && row.reason === 'infrastructure'));
  assert.ok(queue(['packages/unknown/src/service.ts']).e2e.every(row => row.reason === 'shared'));
});

test('lifts old consumers of changed fixtures into the first group, including aliases and snapshots', () => {
  const stub = 'apps/kimi-code/test/tui/stubs.ts';
  const input = new Map([[stub.slice(0, -3), stub], ['apps/kimi-code/src/ui', 'apps/kimi-code/src/ui.ts']]);
  const direct = imports(file, "import { setup } from './stubs.js'; import '@/ui';", input);
  assert.deepEqual(direct.links, [stub, 'apps/kimi-code/src/ui.ts']);
  assert.ok(queue([stub], [], [], new Map([[file, direct]])).units.every(row => row.reason === 'fixture:' + stub));
  assert.ok(queue([file.replace('old', '__snapshots__/old') + '.snap']).units.every(row => row.reason.startsWith('fixture:')));
  const dynamic = imports(file, 'import(dynamicName)', input);
  assert.ok(queue(['apps/kimi-code/src/ui.ts'], [], [], new Map([[file, dynamic]])).units.every(row => row.reason === 'full-project'));
});

test('uses prior failures by project and test identity without marking other projects executed', () => {
  const history = { source: 11, units: [{ project: 'cli', file }], e2e: [{ project: 'web', file: target, id: 'old' }] };
  const result = queue(['apps/kimi-code/src/tui/start.ts'], [], [], new Map(), history);
  assert.equal(result.units[0].reason, 'history');
  assert.notEqual(result.units[1].reason, 'history');
  assert.equal(result.e2e.filter(r => r.reason === 'history').length, 3);
});
