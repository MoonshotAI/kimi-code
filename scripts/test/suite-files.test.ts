import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, expect, test } from 'bun:test';

import { discoverSuiteFiles } from '../lib/suite-files.mjs';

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
