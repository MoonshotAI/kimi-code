import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const SRC_ROOT = fileURLToPath(new URL('../../src', import.meta.url));
const ENGINE_ROOT = join(SRC_ROOT, 'engine');
const ALLOWED_LOCAL_ROOTS = [ENGINE_ROOT, join(SRC_ROOT, 'shared')];
const SPECIFIER = /(?:\bfrom\s+|\bimport\s*\(\s*|^\s*import\s+)['"]([^'"]+)['"]/gm;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return path.endsWith('.ts') ? [path] : [];
  });
}

function allowed(file: string, specifier: string): boolean {
  if (specifier.startsWith('node:') || specifier.startsWith('@moonshot-ai/')) return true;
  if (!specifier.startsWith('.')) return false;
  const target = resolve(dirname(file), specifier);
  return ALLOWED_LOCAL_ROOTS.some((root) => target === root || target.startsWith(root + sep));
}

it('limits engine host code to Node built-ins, engine packages, and engine or shared modules so it can run outside the Electron main process', () => {
  const imports = sourceFiles(ENGINE_ROOT).flatMap((file) =>
    [...readFileSync(file, 'utf8').matchAll(SPECIFIER)].map((match) => ({ file, specifier: match[1]! })),
  );
  expect(imports.length).toBeGreaterThan(0);
  expect(
    imports.filter(({ file, specifier }) => !allowed(file, specifier)).map(({ file, specifier }) => `${relative(SRC_ROOT, file)} -> ${specifier}`),
  ).toEqual([]);
});
