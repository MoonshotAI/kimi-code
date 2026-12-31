import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';

import { expect, it } from 'vitest';

const ROOT = import.meta.dirname;
const ALLOWED = [/^vitest$/, /^node:/, /^@moonshot-ai\/testkit\/(model|kap|fixtures|vitest|vitest\/preset)$/, /^@moonshot-ai\/kap-server$/];
const IN_PROCESS_ENTRY = /^@moonshot-ai\/agent-core-v2$/;
const IN_PROCESS_DRIVER = 'support/entries.ts';

it('drives the product only through the KAP server entry, the in-process entry behind its one driver, and the testkit', async () => {
  const offending: string[] = [];
  for (const file of await sourceFiles(ROOT)) {
    const source = await readFile(file, 'utf8');
    const allowed = relative(ROOT, file).split(sep).join('/') === IN_PROCESS_DRIVER ? [...ALLOWED, IN_PROCESS_ENTRY] : ALLOWED;
    for (const match of source.matchAll(/(?<![:.$\w])(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) {
      const specifier = match[1] ?? '';
      const local = relative(ROOT, resolve(dirname(file), specifier)).split(sep).join('/');
      const support = specifier.startsWith('.') && /^support\/[\w-]+$/.test(local);
      if (!support && !allowed.some((pattern) => pattern.test(specifier))) offending.push(`${relative(ROOT, file)} imports ${specifier}`);
    }
  }
  expect(offending).toEqual([]);
});

async function sourceFiles(directory: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await sourceFiles(path)));
    else if (entry.name.endsWith('.ts') && !/^vitest(?:\.[\w-]+)?\.config\.ts$/.test(entry.name)) files.push(path);
  }
  return files;
}
