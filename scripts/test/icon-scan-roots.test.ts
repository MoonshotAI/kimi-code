import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, expect, test } from 'bun:test';

import { collectIconSpecifiers, iconScanRoots } from './icon-scan-roots';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function write(root: string, rel: string, content: string): void {
  const target = join(root, rel);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

function repo(): string {
  const root = mkdtempSync(join(tmpdir(), 'icon-scan-roots-'));
  dirs.push(root);
  write(root, 'packages/alpha/package.json', JSON.stringify({ dependencies: { '@moonshot-ai/beta': 'workspace:*' } }));
  write(root, 'packages/alpha/src/a.ts', "import x from '~icons/kimi/alpha?raw';\n");
  write(root, 'packages/beta/package.json', JSON.stringify({ dependencies: { '@moonshot-ai/gamma': 'workspace:*' } }));
  write(root, 'packages/beta/src/b.ts', "import x from '~icons/kimi/beta';\n");
  write(root, 'packages/gamma/package.json', '{}');
  write(root, 'packages/gamma/src/c.vue', "<template><i class=\"~icons/kimi/gamma\" /></template>\n");
  write(root, 'packages/unrelated/package.json', '{}');
  write(root, 'packages/unrelated/src/d.ts', "import x from '~icons/kimi/unrelated';\n");
  return root;
}

test('scans the package under test and its workspace dependencies only', () => {
  const root = repo();
  const roots = iconScanRoots(join(root, 'packages/alpha'), root);

  expect(roots.map((entry) => entry.replaceAll('\\', '/')).sort()).toEqual([
    join(root, 'packages/alpha').replaceAll('\\', '/'),
    join(root, 'packages/beta').replaceAll('\\', '/'),
    join(root, 'packages/gamma').replaceAll('\\', '/'),
  ]);

  expect([...collectIconSpecifiers(roots)].sort()).toEqual([
    '~icons/kimi/alpha?raw',
    '~icons/kimi/beta',
    '~icons/kimi/gamma',
  ]);
});

test('the preload scans the current package instead of every package', () => {
  const preload = readFileSync(join(import.meta.dirname, 'bun-vitest-compat.ts'), 'utf8');

  expect(preload).toContain('iconScanRoots(process.cwd(), repoRoot)');
  expect(preload).not.toContain("collectIcons(join(repoRoot, 'packages'))");
});
