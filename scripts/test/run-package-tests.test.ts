import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, expect, test } from 'bun:test';

import { DEFAULT_TEST_TIMEOUT_MS } from '../lib/test-timeout-guard.mjs';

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

const FIXTURE_REL = '.tmp/run-package-tests-timeout';
const FIXTURE_ROOT = join(ROOT, FIXTURE_REL);

// Two one-file suites the runner is pointed at directly. `.tmp` is gitignored and sits
// outside every root the repository's own suites walk, so a fixture written here can
// never be picked up by the suite that is running this file.
function writeFixture(name: string, body: string): void {
  const dir = join(FIXTURE_ROOT, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.test.ts`), body);
}

writeFixture(
  'slow',
  `import { test } from 'bun:test';

test('a legitimate slow test', async () => {
  await new Promise((resolve) => setTimeout(resolve, 1_500));
});
`,
);
writeFixture(
  'hang',
  `import { test } from 'bun:test';

test('a test that never settles', async () => {
  await new Promise(() => {});
});
`,
);

afterAll(() => {
  rmSync(FIXTURE_ROOT, { recursive: true, force: true });
});

function runFixture(name: string, extra: readonly string[] = []) {
  const result = Bun.spawnSync(
    [process.execPath, RUNNER, '--package=.', `--root=${FIXTURE_REL}/${name}`, ...extra],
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

// The nested run's raw output is never asserted on directly: it carries bun's
// `this test timed out after <n>ms`, and the runner running this file aborts the whole
// suite the moment that marker reaches its own stdout. Derived booleans only.

test('the per-test budget defaults to the shared 30s constant DEVELOP.md documents', () => {
  const source = readFileSync(RUNNER, 'utf8');
  expect(source.match(/flag\('timeout'\) \?\? (\w+)\)/)?.[1]).toBe('DEFAULT_TEST_TIMEOUT_MS');
  expect(source).toMatch(
    /import \{[^}]*DEFAULT_TEST_TIMEOUT_MS[^}]*\} from '\.\/lib\/test-timeout-guard\.mjs';/,
  );
  expect(DEFAULT_TEST_TIMEOUT_MS).toBe(30_000);
  expect(readFileSync(join(ROOT, 'DEVELOP.md'), 'utf8')).toContain('defaulting to 30s');
});

test('a legitimate test slower than one second passes on the default budget', () => {
  // The budget is a hang detector, not a speed limit. At 1s it aborted a whole package
  // run at whichever test the host happened to slow down, on a pristine tree.
  const result = runFixture('slow');
  expect({ code: result.code, passed: result.output.includes(' 1 pass') }).toEqual({
    code: 0,
    passed: true,
  });
});

test('a test that never settles still aborts the run, once, with no retry', () => {
  const result = runFixture('hang', ['--test-timeout=250']);
  expect({
    code: result.code,
    aborted: result.output.includes('TEST TIMEOUT'),
    aborts: result.output.split('TEST TIMEOUT').length - 1,
  }).toEqual({ code: 125, aborted: true, aborts: 1 });
});

test('--test-timeout still overrides the default budget', () => {
  const result = runFixture('slow', ['--test-timeout=200']);
  expect({ code: result.code, aborted: result.output.includes('TEST TIMEOUT') }).toEqual({
    code: 125,
    aborted: true,
  });
});
