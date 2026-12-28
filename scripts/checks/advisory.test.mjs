import assert from 'node:assert/strict';
import { test } from 'node:test';

import { runAdvisory } from './advisory.mjs';

function run(args, status) {
  const seen = [];
  const written = [];
  const result = runAdvisory('sample-check', args, (passed) => {
    seen.push(passed);
    return status;
  }, (text) => written.push(text));
  return { result, seen, written: written.join('') };
}

await test('without the flag the check decides the result', () => {
  assert.deepEqual(run([], 1), { result: 1, seen: [[]], written: '' });
  assert.deepEqual(run(['--update'], 0), { result: 0, seen: [['--update']], written: '' });
});

await test('with the flag findings are reported and the run passes', () => {
  const { result, seen, written } = run(['--advisory'], 1);
  assert.equal(result, 0);
  assert.deepEqual(seen, [[]]);
  assert.match(written, /^⚠ sample-check: reported but not enforced/);
  assert.match(written, /\n {2}Why: /);
  assert.match(written, /\n {2}What to do: /);
});

await test('with the flag a clean run stays quiet and the other arguments reach the check', () => {
  assert.deepEqual(run(['--update', '--advisory', '--allow-increase'], 0), { result: 0, seen: [['--update', '--allow-increase']], written: '' });
});

await test('with the flag a usage error still fails', () => {
  assert.deepEqual(run(['--advisory', '--bogus'], 2), { result: 2, seen: [['--bogus']], written: '' });
});
