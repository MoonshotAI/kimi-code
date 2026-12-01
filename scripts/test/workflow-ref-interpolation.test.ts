import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

const WORKFLOW_DIR = join(import.meta.dirname, '..', '..', '.github', 'workflows');

function runBlockLines(text: string): { line: number; text: string }[] {
  const lines = text.split('\n');
  const collected: { line: number; text: string }[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const key = /^(\s*)(?:-\s+)?run:\s*(.*)$/.exec(lines[index] ?? '');
    if (key === null) continue;
    const [, indent, inline] = key;
    if (inline === '' || /^[|>][-+]?$/.test(inline.trim())) {
      for (let next = index + 1; next < lines.length; next += 1) {
        const line = lines[next] ?? '';
        if (line.trim() === '') continue;
        const indentation = line.length - line.trimStart().length;
        if (indentation <= (indent ?? '').length) break;
        collected.push({ line: next + 1, text: line });
      }
      continue;
    }
    collected.push({ line: index + 1, text: inline });
  }
  return collected;
}

test('no workflow interpolates github.ref_name into a run step', () => {
  const offenders: string[] = [];
  for (const name of readdirSync(WORKFLOW_DIR)) {
    if (!name.endsWith('.yml') && !name.endsWith('.yaml')) continue;
    const text = readFileSync(join(WORKFLOW_DIR, name), 'utf8');
    for (const entry of runBlockLines(text)) {
      if (entry.text.includes('${{ github.ref_name }}')) {
        offenders.push(`${name}:${entry.line}: ${entry.text.trim()}`);
      }
    }
  }

  expect(offenders).toEqual([]);
});

test('the branch-kind gate passes the ref through the environment', () => {
  const text = readFileSync(join(WORKFLOW_DIR, 'desktop-build.yml'), 'utf8');

  expect(text).toContain('REF_NAME: ${{ github.ref_name }}');
  expect(text).toContain('--branch "$REF_NAME"');
});
