import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, copyFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { runAll } from './run-all.mjs';

function lint(t, checks, args = ['checks']) {
  const root = mkdtempSync(join(tmpdir(), 'run-all-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'scripts/checks'), { recursive: true });
  copyFileSync(join(import.meta.dirname, 'run-all.mjs'), join(root, 'scripts/checks/run-all.mjs'));
  for (const [name, code] of Object.entries(checks)) writeFileSync(join(root, `${name}.mjs`), code);
  const script = Object.keys(checks).map((name) => `node ${name}.mjs`).join(' && ');
  writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { checks: script } }));
  return spawnSync(process.execPath, ['scripts/checks/run-all.mjs', ...args], { cwd: root, encoding: 'utf8' });
}

const passes = (text) => `console.log(${JSON.stringify(text)});`;
const fails = (text, code = 1) => `console.error(${JSON.stringify(text)}); process.exitCode = ${code};`;

await test('reports every failing check in one run and still runs the checks after them', (t) => {
  const result = lint(t, { first: fails('first problem'), second: passes('second ran'), third: fails('third problem', 2), last: passes('last ran') });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /second ran[\s\S]*last ran/);
  assert.match(result.stderr, /first problem[\s\S]*third problem/);
  assert.match(result.stderr, /2 of 4 checks failed[^\n]*\n {2}node first\.mjs\n {2}node third\.mjs\n$/);
});

await test('passes only when every check passes', (t) => {
  const result = lint(t, { first: passes('first ran'), second: passes('second ran') });
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /2 checks passed\n$/);
});

await test('fails when only the last check fails', (t) => {
  assert.equal(lint(t, { first: passes('ok'), last: fails('last problem') }).status, 1);
});

await test('fails when a check cannot start or is killed for another reason than an interrupt', () => {
  const outcomes = { missing: { status: null, signal: null, error: new Error('ENOENT') }, killed: { status: null, signal: 'SIGKILL' }, fine: { status: 0, signal: null } };
  assert.deepEqual(runAll(Object.keys(outcomes), (command) => outcomes[command]), { failed: ['missing', 'killed'] });
});

await test('stops at an interrupt instead of starting the remaining checks', () => {
  const started = [];
  const result = runAll(['first', 'second', 'third'], (command) => {
    started.push(command);
    return command === 'second' ? { status: null, signal: 'SIGINT' } : { status: 0, signal: null };
  });
  assert.deepEqual(started, ['first', 'second']);
  assert.equal(result.interrupted, 'second');
});

await test('rejects an unknown script or extra arguments', (t) => {
  assert.equal(lint(t, { first: passes('ran') }, ['missing']).status, 2);
  const extra = lint(t, { first: passes('ran') }, ['checks', 'packages/core']);
  assert.equal(extra.status, 2);
  assert.equal(extra.stdout, '');
});
