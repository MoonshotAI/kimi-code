import { join } from 'node:path';

import { expect, test } from 'bun:test';

const ROOT = join(import.meta.dirname, '..', '..');
const SCRIPT = join(ROOT, 'scripts', 'verify-packages.mjs');
// The smallest package suite in the workspace: one real run keeps the budget and
// deadline cases honest without making this file slow.
const PACKAGE = 'packages/i18n-shared';

function run(args: string[]) {
  const result = Bun.spawnSync([process.execPath, SCRIPT, `--only=${PACKAGE}`, ...args], {
    cwd: ROOT,
    env: { ...process.env, KIMI_TEST_SUITE_LOCK: 'off' },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return {
    code: result.exitCode,
    output: `${result.stdout.toString()}${result.stderr.toString()}`,
  };
}

test('a worker count that is not a positive integer is rejected', () => {
  // `--parallel=0` built a zero-worker pool: the script printed "verifying N packages,
  // 0-way parallel", ran nothing and exited 0.
  for (const value of ['0', '-1', '2.5', 'abc']) {
    const { code, output } = run([`--parallel=${value}`]);
    expect(code, value).toBe(1);
    expect(output, value).toContain('--parallel must be a positive integer');
  }
});

test('a deadline that is not a positive number is rejected', () => {
  const { code, output } = run(['--timeout=abc']);
  expect(code).toBe(1);
  expect(output).toContain('--timeout must be a positive number of seconds');
});

test('a step that outlives its deadline is reported as a timeout', () => {
  const { code, output } = run(['--timeout=0.001', '--no-typecheck']);
  expect(output).toContain('TIMEOUT test');
  expect(code).toBe(1);
});

test('a package over the budget fails the run', () => {
  // `testOverBudget` was never assigned, so the budget was a no-op and the report
  // said "over Ns budget: none" whatever the durations were.
  const { code, output } = run(['--budget=0', '--no-typecheck']);
  expect(output).toContain(`over 0s budget: ${PACKAGE}`);
  expect(code).toBe(1);
});
