import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { runPatternProbe } from '../lib/upstream-ledger-probes.mjs';

const ROOT = join(import.meta.dirname, '..', '..');
const MISSING = 'scripts/does-not-exist-zzz.ts';

test('an absent probe whose target ripgrep cannot read is a failure, not a verified deletion', () => {
  const outcome = runPatternProbe(ROOT, `absent:zzz-never-present-zzz@${MISSING}`, false);

  expect(outcome.ok).toBe(false);
  expect(outcome.detail).toContain('could not run');
  expect(outcome.detail).toContain('rg exited 2');
});

test('a grep probe whose target ripgrep cannot read is a failure too', () => {
  const outcome = runPatternProbe(ROOT, `grep:workspaces@${MISSING}`, true);

  expect(outcome.ok).toBe(false);
  expect(outcome.detail).toContain('could not run');
  expect(outcome.detail).toContain('rg exited 2');
});

test('an absent probe passes only when ripgrep really searched and found nothing', () => {
  expect(runPatternProbe(ROOT, 'absent:zzz-never-present-zzz@package.json', false)).toEqual({
    ok: true,
    detail: 'absent',
  });
});

test('an absent probe fails while the pattern is still present', () => {
  const outcome = runPatternProbe(ROOT, 'absent:workspaces@package.json', false);

  expect(outcome.ok).toBe(false);
  expect(outcome.detail).toContain('pattern still present');
});

test('a grep probe passes when the pattern is present', () => {
  const outcome = runPatternProbe(ROOT, 'grep:workspaces@package.json', true);

  expect(outcome.ok).toBe(true);
  expect(outcome.detail).toContain('workspaces');
});

test('a malformed probe is rejected instead of being treated as a pass', () => {
  expect(() => runPatternProbe(ROOT, 'absent:no-target-here', false)).toThrow(
    'absent: probe needs <pattern>@<path>: absent:no-target-here',
  );
  expect(() => runPatternProbe(ROOT, 'grep:no-target-here', true)).toThrow(
    'grep: probe needs <pattern>@<path>: grep:no-target-here',
  );
});
