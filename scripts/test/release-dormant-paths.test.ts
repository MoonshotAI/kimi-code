import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

const ROOT = join(import.meta.dirname, '..', '..');
const DORMANT = ['scripts/version-release.mjs', 'scripts/release.mjs'];

function workflowTexts(): string[] {
  const workflowDir = join(ROOT, '.github/workflows');
  return readdirSync(workflowDir)
    .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
    .map((name) => readFileSync(join(workflowDir, name), 'utf8'));
}

test('the pnpm release pair is marked dormant and has no call site', () => {
  for (const file of DORMANT) {
    const source = readFileSync(join(ROOT, file), 'utf8');
    expect(source.startsWith('// DORMANT PATH.')).toBe(true);
  }

  const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
    scripts: Record<string, string>;
  };
  const scriptText = Object.values(manifest.scripts).join('\n');
  for (const file of DORMANT) {
    expect(scriptText).not.toContain(file.replace('scripts/', ''));
  }

  for (const text of workflowTexts()) {
    expect(text).not.toContain('version-release.mjs');
    expect(text).not.toContain('scripts/release.mjs');
  }
});
