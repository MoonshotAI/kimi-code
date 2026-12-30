import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

import { expect, it } from 'vitest';

const PACKAGE_ROOT = join(import.meta.dirname, '..');

it('depends on no product package, so every package can use it', async () => {
  const manifest = JSON.parse(await readFile(join(PACKAGE_ROOT, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
  const declared = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'].flatMap((field) => Object.keys(manifest[field] ?? {}));
  expect(declared.filter((name) => name.startsWith('@moonshot-ai/'))).toEqual([]);
  const offending: string[] = [];
  for (const file of await sourceFiles(join(PACKAGE_ROOT, 'src'))) {
    for (const specifier of importSpecifiers(await readFile(file, 'utf8'))) {
      if (specifier.startsWith('@moonshot-ai/') || specifier.startsWith('.')) offending.push(`${relative(PACKAGE_ROOT, file)} imports ${specifier}`);
    }
  }
  expect(offending).toEqual([]);
});

it('keeps the setup preset to process isolation, because every test file in the repository loads it', async () => {
  const modules = new Set<string>();
  const externals = new Set<string>();
  const queue = ['vitest/preset'];
  for (let module = queue.pop(); module !== undefined; module = queue.pop()) {
    if (modules.has(module)) continue;
    modules.add(module);
    const source = await readFile(join(PACKAGE_ROOT, 'src', `${module}.ts`), 'utf8');
    for (const match of source.matchAll(/^(?:import|export)\s+(type\s+)?(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]|\bimport\s*\(\s*()['"]([^'"]+)['"]/gm)) {
      if (match[1] !== undefined) continue;
      const specifier = match[2] ?? match[4] ?? '';
      if (specifier.startsWith('#/')) queue.push(specifier.slice(2));
      else externals.add(specifier);
    }
  }
  expect([...modules].toSorted()).toEqual(['errors', 'fixtures/env', 'fixtures/home', 'fixtures/network', 'model/verification', 'vitest/preset']);
  expect([...externals].filter((name) => !name.startsWith('node:'))).toEqual(['vitest']);
});

it('keeps every other module off the Vitest preset, so the E2E suite never loads it', async () => {
  const preset = join(PACKAGE_ROOT, 'src', 'vitest') + sep;
  const offending: string[] = [];
  for (const file of await sourceFiles(join(PACKAGE_ROOT, 'src'))) {
    if (file.startsWith(preset)) continue;
    for (const specifier of importSpecifiers(await readFile(file, 'utf8'))) {
      if (specifier === '#/vitest' || specifier.startsWith('#/vitest/')) offending.push(`${relative(PACKAGE_ROOT, file)} imports ${specifier}`);
    }
  }
  expect(offending).toEqual([]);
});

function importSpecifiers(source: string): string[] {
  return [...source.matchAll(/\b(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map((match) => match[1] ?? '');
}

async function sourceFiles(directory: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await sourceFiles(path)));
    else if (entry.name.endsWith('.ts')) files.push(path);
  }
  return files;
}
