import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import * as lite from '@moonshot-ai/kimi-code-sdk/lite';
import { expect, it } from 'vitest';

const srcRoot = resolve(import.meta.dirname, '..', '..', 'src');
const MAIN_ENTRY_STATEMENT = /^(import|export)\s+(type\s+)?([^;]*?)\s+from\s+'@moonshot-ai\/kimi-code-sdk';/gm;

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith('.ts') ? [path] : [];
  });
}

function valueNames(clause: string): string[] | undefined {
  const braces = /^\{([\s\S]*)\}$/.exec(clause.trim());
  if (braces === null) return undefined;
  return braces[1]!
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '' && !entry.startsWith('type '))
    .map((entry) => entry.split(/\s+as\s+/)[0]!);
}

it('imports values from the SDK main entry only in modules that run the engine in process, so the other modules skip loading the engine', () => {
  const problems: string[] = [];
  for (const file of sourceFiles(srcRoot)) {
    for (const match of readFileSync(file, 'utf-8').matchAll(MAIN_ENTRY_STATEMENT)) {
      if (match[2] !== undefined) continue;
      const where = relative(srcRoot, file);
      const names = valueNames(match[3]!);
      if (names === undefined) problems.push(`${where}: ${match[1]} without named bindings`);
      else if (names.length === 0) problems.push(`${where}: imports only types without import type`);
      else if (names.every((name) => name in lite)) problems.push(`${where}: imports only /lite values (${names.join(', ')})`);
    }
  }
  expect(problems).toEqual([]);
});
