import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterAll, afterEach, expect, test } from 'bun:test';

import { discoverSuiteFiles } from '../lib/suite-files.mjs';
import { DEFAULT_TEST_TIMEOUT_MS } from '../lib/test-timeout-guard.mjs';

const ROOT = join(import.meta.dirname, '..', '..');
const SPLIT_RUNNER = join(ROOT, 'scripts', 'run-split-suite.mjs');

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function packageWith(files: string[]): string {
  const root = mkdtempSync(join(tmpdir(), 'suite-files-'));
  dirs.push(root);
  for (const file of files) {
    const target = join(root, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, 'export {};\n');
  }
  return root;
}

test('discovers test and spec files in test/ and src/, including src/human/test', () => {
  const root = packageWith([
    'test/a.test.ts',
    'test/b.spec.tsx',
    'src/c.test.ts',
    'src/human/test/d.test.ts',
    'src/human/test/e.spec.ts',
    'test/helpers.ts',
    'node_modules/dep/f.test.ts',
    'dist/g.test.ts',
  ]);

  expect(discoverSuiteFiles(root)).toEqual([
    'src/c.test.ts',
    'src/human/test/d.test.ts',
    'src/human/test/e.spec.ts',
    'test/a.test.ts',
    'test/b.spec.tsx',
  ]);
});

test('the split runner uses the shared discovery', () => {
  const runner = readFileSync(join(import.meta.dirname, '..', 'run-split-suite.mjs'), 'utf8');

  expect(runner).toContain("discoverSuiteFiles(packageDir)");
  expect(runner).not.toContain("new Bun.Glob('{test,src}/**/*.test.ts')");
});

test('both split-runner legs default to the documented 30s budget', () => {
  const runner = readFileSync(SPLIT_RUNNER, 'utf8');

  expect(DEFAULT_TEST_TIMEOUT_MS).toBe(30_000);
  expect(runner).toContain('DEFAULT_TEST_TIMEOUT_MS');
  expect(runner).toContain('`--timeout=${DEFAULT_TEST_TIMEOUT_MS}`');
  expect(runner).toContain('`--testTimeout=${DEFAULT_TEST_TIMEOUT_MS}`');
  expect(readFileSync(join(ROOT, 'DEVELOP.md'), 'utf8')).toContain('DEFAULT_TEST_TIMEOUT_MS');
});

// A throwaway package the split runner is pointed at directly. `.tmp` is
// gitignored and sits outside every root the repository's own suites walk, so
// the fixture can never be picked up by the suite that is running this file.
// Each file carries one leg: `slow.test.ts` stays on bun:test, the file that
// calls `vi.resetModules()` is handed to Vitest by the same rule the packages
// use.
mkdirSync(join(ROOT, '.tmp'), { recursive: true });
const FIXTURE = mkdtempSync(join(ROOT, '.tmp', 'split-suite-budget-'));
mkdirSync(join(FIXTURE, 'test'), { recursive: true });
writeFileSync(join(FIXTURE, 'package.json'), '{"private":true}\n');
writeFileSync(
  join(FIXTURE, 'test', 'slow.test.ts'),
  `import { expect, test } from 'bun:test';

test('a legitimate slow test', async () => {
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  expect(1).toBe(1);
});
`,
);
writeFileSync(
  join(FIXTURE, 'test', 'slow-vitest.test.ts'),
  `import { expect, test, vi } from 'vitest';

test('a legitimate slow test under Vitest', async () => {
  await vi.resetModules();
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  expect(1).toBe(1);
});
`,
);

afterAll(() => {
  rmSync(FIXTURE, { recursive: true, force: true });
});

// The nested run's raw output is never asserted on directly: it carries bun's
// `this test timed out after <n>ms`, and the runner running this file aborts the
// whole suite the moment that marker reaches its own stdout. Derived booleans
// only.
function runSplit(extra: readonly string[] = []) {
  const result = Bun.spawnSync([process.execPath, SPLIT_RUNNER, ...extra], {
    cwd: FIXTURE,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return {
    code: result.exitCode,
    output: `${result.stdout.toString()}${result.stderr.toString()}`,
  };
}

test('a test slower than one second passes on the default split-runner budget', () => {
  // At the old 1s default both legs killed this test: bun reported "this test
  // timed out after 1000ms", Vitest "Test timed out in 1000ms", and the guard
  // aborted the leg with 125.
  const { code, output } = runSplit();
  expect({
    code,
    bunLeg: output.includes(' 1 pass'),
    vitestLeg: output.includes(' 1 passed'),
    aborted: output.includes('TEST TIMEOUT'),
  }).toEqual({ code: 0, bunLeg: true, vitestLeg: true, aborted: false });
}, 120_000);

test('--timeout=MS still lowers the split-runner budget', () => {
  const { code, output } = runSplit(['--timeout=200']);
  expect({ code, aborted: output.includes('TEST TIMEOUT') }).toEqual({
    code: 125,
    aborted: true,
  });
}, 60_000);
