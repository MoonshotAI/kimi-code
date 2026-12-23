import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

await test('the pre-install Nix check detects drift in either direction for unreferenced workspaces', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'nix-workspace-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'scripts'));
  const checker = join(root, 'scripts/check-nix-workspace.mjs');
  copyFileSync(new URL('../check-nix-workspace.mjs', import.meta.url), checker);
  const workspace = join(root, 'pnpm-workspace.yaml');
  writeFileSync(workspace, 'packages:\n  - apps/*\n  - packages/*\n');
  for (const [dir, name] of [['apps/cli', '@moonshot-ai/kimi-code'], ['packages/leaf', 'example-leaf']]) {
    mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, dir, 'package.json'), JSON.stringify({ name }));
  }
  function check(paths, names) {
    writeFileSync(join(root, 'flake.nix'), `{
      workspacePaths = [ ./apps/cli ${paths} ];
      workspaceNames = [ "@moonshot-ai/kimi-code" ${names} ];
    }`);
    return spawnSync(process.execPath, [checker], { encoding: 'utf8' });
  }
  const synced = check('./packages/leaf', '"example-leaf"');
  assert.equal(synced.status, 0, synced.stderr);
  for (const [paths, names, problem] of [
    ['', '"example-leaf"', './packages/leaf'],
    ['./packages/leaf', '', 'example-leaf'],
    ['./packages/leaf ./packages/removed', '"example-leaf"', './packages/removed'],
    ['./packages/leaf', '"example-leaf" "removed"', 'removed'],
    ['./packages/leaf', '# "example-leaf"\n', 'example-leaf'],
  ]) {
    const result = check(paths, names);
    assert.equal(result.status, 1, problem);
    assert.ok(result.stderr.includes(problem), result.stderr);
  }
  writeFileSync(join(root, 'packages/leaf/package.json'), JSON.stringify({ name: 'renamed-leaf' }));
  const renamed = check('./packages/leaf', '"example-leaf"');
  assert.equal(renamed.status, 1);
  assert.match(renamed.stderr, /missing renamed-leaf/);
  assert.match(renamed.stderr, /stale example-leaf/);
  mkdirSync(join(root, 'packages/fixture'));
  writeFileSync(join(root, 'packages/fixture/package.json'), JSON.stringify({ name: 'ignored' }));
  writeFileSync(workspace, "packages:\r\n  - 'apps/*'\r\n  - packages/*\r\n  - '!packages/fixture'");
  const excluded = check('./packages/leaf', '"renamed-leaf"');
  assert.equal(excluded.status, 0, excluded.stderr);
});
