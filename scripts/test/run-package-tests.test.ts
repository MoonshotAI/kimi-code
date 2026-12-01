import { join } from 'node:path';

import { expect, test } from 'bun:test';

const ROOT = join(import.meta.dirname, '..', '..');
const RUNNER = join(ROOT, 'scripts', 'run-package-tests.mjs');

// `scripts/lib` holds no test file, so every shard below selects nothing whether it is
// accepted or rejected: the assertion is about the exit code, never about running a suite.
function run(shard: string) {
  const result = Bun.spawnSync(
    [process.execPath, RUNNER, '--package=.', '--root=scripts/lib', `--shard=${shard}`],
    {
      cwd: ROOT,
      env: { ...process.env, KIMI_TEST_SUITE_LOCK: 'off' },
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  return {
    code: result.exitCode,
    output: `${result.stdout.toString()}${result.stderr.toString()}`,
  };
}

test('a shard outside 1..M is rejected instead of selecting no files', () => {
  // Before the range check these all fell through to `position % count === index - 1`,
  // selected nothing, printed "0 files, 0 pass" and exited 0 — a CI shard that
  // silently verified nothing and reported green.
  for (const shard of ['1/0', '0/5', '3/2', '1/2/3', 'x/y']) {
    const { code, output } = run(shard);
    expect(code, shard).toBe(2);
    expect(output, shard).toContain('bad shard');
  }
});
