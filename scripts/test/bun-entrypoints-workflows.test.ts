import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, expect, test } from 'bun:test';

const SCRIPT = join(import.meta.dirname, '..', 'check-bun-entrypoints.mjs');
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function repoWithWorkflow(body: string): string {
  const root = mkdtempSync(join(tmpdir(), 'bun-entrypoints-'));
  dirs.push(root);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'fixture', private: true }));
  const workflow = join(root, '.github/workflows/fixture.yml');
  mkdirSync(dirname(workflow), { recursive: true });
  writeFileSync(workflow, body);
  return root;
}

function run(root: string) {
  const result = Bun.spawnSync([process.execPath, SCRIPT], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
  return {
    code: result.exitCode,
    output: `${result.stdout.toString()}${result.stderr.toString()}`,
  };
}

test('a workflow run step that launches node fails the gate', () => {
  const root = repoWithWorkflow(
    ['jobs:', '  build:', '    steps:', '      - run: node scripts/thing.mjs', ''].join('\n'),
  );

  const { code, output } = run(root);
  expect(code).toBe(1);
  expect(output).toContain('run: starts with node');
});

test('a workflow run block that launches node fails the gate', () => {
  const root = repoWithWorkflow(
    [
      'jobs:',
      '  build:',
      '    steps:',
      '      - run: |',
      '          set -euo pipefail',
      '          node scripts/thing.mjs',
      '',
    ].join('\n'),
  );

  const { code, output } = run(root);
  expect(code).toBe(1);
  expect(output).toContain('run: starts with node');
});

test('a workflow that runs everything through bun passes', () => {
  const root = repoWithWorkflow(
    [
      'jobs:',
      '  build:',
      '    steps:',
      '      - run: bun scripts/thing.mjs',
      '      - run: |',
      '          bun install --frozen-lockfile',
      '',
    ].join('\n'),
  );

  expect(run(root).code).toBe(0);
});
