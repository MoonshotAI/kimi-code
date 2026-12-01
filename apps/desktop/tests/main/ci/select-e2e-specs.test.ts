import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { main, selectE2eSpecs } from '../../../scripts/ci/select-e2e-specs.mjs';

function repoWith(files: string[]): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kimi-e2e-select-'));
  for (const file of files) {
    const full = path.join(root, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, '');
  }
  return root;
}

describe('select-e2e-specs', () => {
  it('runs the full suite when nothing changed', () => {
    expect(selectE2eSpecs('', { exists: () => true })).toMatchObject({ mode: 'full', specs: [], reason: 'no changed files reported' });
  });

  it('runs the full suite when anything outside the e2e specs changed', () => {
    const result = selectE2eSpecs('apps/desktop/e2e/foo.spec.ts\napps/desktop/src/main/app.ts', { exists: () => true });
    expect(result.mode).toBe('full');
    expect(result.specs).toEqual([]);
    expect(result.shared).toEqual(['apps/desktop/src/main/app.ts']);
  });

  it('treats e2e fixtures as shared code, not as specs', () => {
    const result = selectE2eSpecs('apps/desktop/e2e/fixtures/app.ts', { exists: () => true });
    expect(result.mode).toBe('full');
  });

  it('runs only the changed specs, relative to the desktop package', () => {
    const root = repoWith(['apps/desktop/e2e/b.spec.ts', 'apps/desktop/e2e/a.spec.ts']);
    const result = selectE2eSpecs('apps/desktop/e2e/b.spec.ts\napps/desktop/e2e/a.spec.ts\napps/desktop/e2e/b.spec.ts', { root });
    expect(result.mode).toBe('specs');
    expect(result.specs).toEqual(['e2e/a.spec.ts', 'e2e/b.spec.ts']);
  });

  it('resolves existence against the given repository root, not the process cwd', () => {
    const root = repoWith(['apps/desktop/e2e/kept.spec.ts']);
    const input = 'apps/desktop/e2e/kept.spec.ts\napps/desktop/e2e/gone.spec.ts';
    const result = selectE2eSpecs(input, { root });
    expect(result.mode).toBe('specs');
    expect(result.specs).toEqual(['e2e/kept.spec.ts']);
    expect(result.deleted).toEqual(['apps/desktop/e2e/gone.spec.ts']);
  });

  it('skips the run when every changed spec was deleted', () => {
    const root = repoWith([]);
    const result = selectE2eSpecs('apps/desktop/e2e/gone.spec.ts', { root });
    expect(result.mode).toBe('none');
    expect(result.specs).toEqual([]);
  });

  it('prints the mode and writes the GitHub outputs', () => {
    const lines: string[] = [];
    const output = path.join(os.tmpdir(), `kimi-e2e-output-${process.pid}`);
    fs.writeFileSync(output, '');
    const result = main('apps/desktop/src/main/app.ts', { GITHUB_OUTPUT: output }, (line: string) => lines.push(line));
    expect(result.mode).toBe('full');
    expect(lines[0]).toContain('Changed files outside the e2e specs:');
    expect(lines).toContain('Desktop e2e mode: full (1 non-spec file(s) changed)');
    expect(fs.readFileSync(output, 'utf8')).toBe('mode=full\nspecs=\n');
  });
});
