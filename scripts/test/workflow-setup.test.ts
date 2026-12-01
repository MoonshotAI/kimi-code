import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

const ROOT = join(import.meta.dirname, '..', '..');
const WORKFLOW_DIR = join(ROOT, '.github', 'workflows');

function missingVersionFiles(): string[] {
  const offenders: string[] = [];
  for (const name of readdirSync(WORKFLOW_DIR)) {
    if (!name.endsWith('.yml') && !name.endsWith('.yaml')) continue;
    const text = readFileSync(join(WORKFLOW_DIR, name), 'utf8');
    for (const [index, line] of text.split('\n').entries()) {
      const match = /^\s*node-version-file:\s*(.+?)\s*$/.exec(line);
      if (match === null) continue;
      const file = (match[1] ?? '').replaceAll(/^['"]|['"]$/g, '');
      if (!existsSync(join(ROOT, file))) offenders.push(`${name}:${index + 1}: ${file}`);
    }
  }
  return offenders;
}

test('every node-version-file a workflow names exists in the repository', () => {
  // actions/setup-node fails the job when the file is missing, so a stale
  // `node-version-file` takes the whole job down before it runs a single step.
  expect(missingVersionFiles()).toEqual([]);
});
