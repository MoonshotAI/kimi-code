import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { trackedFiles } from './checks/ratchet.mjs';
import { WINDOWS_SMOKE_RULES, selectWindowsSmoke } from './select-windows-smoke.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

await test('ordinary product, UI, docs and workflow changes do not schedule a Windows runner', () => {
  assert.deepEqual(selectWindowsSmoke([]), { rules: [], tests: [] });
  assert.deepEqual(selectWindowsSmoke([
    'apps/kimi-code/src/tui/kimi-tui.ts',
    'apps/desktop/src/renderer/client/chat.ts',
    'packages/agent-core-v2/src/agent/undo/undo.ts',
    'packages/agent-core-v2/src/_base/execEnv/decodeText.ts',
    'packages/agent-core-v2/src/persistence/backends/node-fs/atomicDocumentStore.ts',
    'packages/core/src/llm/index.ts',
    '.github/workflows/ci.yml',
    'pnpm-lock.yaml',
    'README.md',
  ]), { rules: [], tests: [] });
});

await test('selects targeted Windows smoke tests for Windows process, shell, lock and testkit changes', () => {
  const osProcess = selectWindowsSmoke(['packages/agent-core-v2/src/os/backends/node-local/hostProcessService.ts']);
  assert.deepEqual(osProcess.rules, ['os-process']);
  assert.ok(osProcess.tests.includes('packages/agent-core-v2/test/os/backends/node-local/windowsShellOutput.test.ts'));
  assert.ok(osProcess.tests.includes('tests/scenarios/process-cleanup.test.ts'));
  assert.deepEqual(selectWindowsSmoke(['packages/agent-core-v2/src/environment/programPath.ts']), osProcess);

  const testkit = selectWindowsSmoke(['packages/testkit/src/kap/process.ts']);
  assert.deepEqual(testkit.rules, ['testkit-process']);
  assert.deepEqual(testkit.tests, ['packages/testkit/test/kap.test.ts', 'tests/scenarios/process-cleanup.test.ts']);

  const lock = selectWindowsSmoke(['packages/agent-core-v2/src/persistence/backends/node-fs/sessionLockService.ts']);
  assert.deepEqual(lock.rules, ['session-lock']);
  assert.deepEqual(lock.tests, [
    'packages/agent-core-v2/test/_base/utils/processLiveness.test.ts',
    'packages/agent-core-v2/test/persistence/backends/node-fs/sessionLockService.test.ts',
  ]);
  assert.deepEqual(selectWindowsSmoke(['packages/agent-core-v2/src/_base/utils/processLiveness.ts']), lock);

  const combined = selectWindowsSmoke([
    'packages/agent-core-v2/src/_base/execEnv/environmentProbe.ts',
    'packages/testkit/src/fixtures/process-tree.ts',
  ]);
  assert.deepEqual(combined.rules, ['os-process', 'testkit-process']);
  assert.equal(new Set(combined.tests).size, combined.tests.length);
  assert.ok(combined.tests.includes('packages/testkit/test/kap.test.ts'));
  assert.ok(combined.tests.includes('tests/scenarios/process-cleanup.test.ts'));
});

await test('every Windows smoke rule matches tracked files and points to existing space-free test paths', () => {
  const files = trackedFiles(root, () => true);
  for (const rule of WINDOWS_SMOKE_RULES) {
    assert.ok(rule.tests.length > 0, rule.name);
    for (const pattern of rule.matches) {
      assert.ok(
        files.some(path => pattern.test(path)) || pattern.test('scripts/select-windows-smoke.mjs'),
        `${rule.name}: ${pattern}`,
      );
    }
    for (const testPath of rule.tests) {
      assert.doesNotMatch(testPath, /\s/, testPath);
      assert.ok(existsSync(join(root, testPath)), testPath);
    }
  }
});

await test('loads only Node built-ins and local built-in helpers before pnpm install', () => {
  for (const relativePath of ['scripts/select-windows-smoke.mjs', 'scripts/test-infra/select.mjs']) {
    const source = readFileSync(join(root, relativePath), 'utf8');
    const modules = [...source.matchAll(/^import .* from '(.+)';$/gm)].map(([, name]) => name);
    assert.ok(modules.length > 0, relativePath);
    assert.deepEqual(modules.filter(name => !name.startsWith('node:') && !name.startsWith('./')), [], relativePath);
  }
});

await test('CLI writes step summary and space-separated tests output from a PR merge commit', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'win-smoke-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', [
    '-c', 'user.name=Smoke Test',
    '-c', 'user.email=smoke@example.invalid',
    '-c', 'commit.gpgsign=false',
    ...args,
  ], { cwd, encoding: 'utf8' }).trim();
  const touch = (relativePath, content) => {
    const full = join(cwd, relativePath);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  };
  git('init', '-q', '-b', 'main');
  touch('README.md', 'base\n');
  git('add', '.');
  git('commit', '-qm', 'base');

  const runOnBranch = (branch, file) => {
    git('checkout', '-qb', branch, 'main');
    touch(file, 'changed\n');
    git('add', '.');
    git('commit', '-qm', branch);
    const head = git('rev-parse', 'HEAD');
    git('checkout', '-q', 'main');
    git('checkout', '-qb', `${branch}-merge`, 'main');
    git('merge', '--no-ff', '-qm', `merge ${branch}`, branch);
    const output = join(cwd, `${branch}.out`);
    const summary = join(cwd, `${branch}.summary`);
    writeFileSync(output, '');
    writeFileSync(summary, '');
    const result = spawnSync(process.execPath, [join(root, 'scripts/select-windows-smoke.mjs')], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, PR_HEAD_SHA: head, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary },
    });
    assert.equal(result.status, 0, result.stderr);
    return {
      output: readFileSync(output, 'utf8').trim(),
      summary: readFileSync(summary, 'utf8'),
    };
  };

  const unmatched = runOnBranch('docs', 'README.md');
  assert.equal(unmatched.output, 'tests=');
  assert.match(unmatched.summary, /No Windows runner requested/);

  const matched = runOnBranch('win-lock', 'packages/agent-core-v2/src/persistence/backends/node-fs/sessionLockService.ts');
  assert.equal(
    matched.output,
    'tests=packages/agent-core-v2/test/_base/utils/processLiveness.test.ts packages/agent-core-v2/test/persistence/backends/node-fs/sessionLockService.test.ts',
  );
  assert.match(matched.summary, /Matched session-lock/);
});
