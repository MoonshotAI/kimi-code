import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { pathPattern } from '../e2e-rerun-failures.mjs';

const root = resolve(import.meta.dirname, '../../tests/e2e');
const cli = createRequire(join(root, 'package.json')).resolve('@playwright/test/cli');
const probes = {
  acp: ['support/browser', 'support/first-send', 'support/replay', 'support/run-record', 'support/run-records', 'surfaces/acp-evidence'],
  tui: ['surfaces/tui-evidence'],
  web: ['surfaces/web-port'],
};
const expected = Object.entries(probes).flatMap(([project, files]) =>
  [...files, 'self-test/coverage'].map(file => ({ project, file: `${file}.spec.ts` })),
);
const filters = new Set(expected.map(({ file }) => `${pathPattern(file)}$`));
const dir = mkdtempSync(join(tmpdir(), 'driver-results-'));
try {
  const path = join(dir, 'results.json');
  execFileSync(process.execPath, [
    cli, 'test', ...Object.keys(probes).map(project => `--project=${project}`),
    '--reporter=list,./support/run-summary.ts', ...filters,
  ], { cwd: root, stdio: 'inherit', env: { ...process.env, E2E_RESULTS_FILE: path, GITHUB_STEP_SUMMARY: '' } });
  const { cases } = JSON.parse(readFileSync(path, 'utf8'));
  for (const { project, file } of expected) {
    if (!cases.some(item => item.projectName === project && item.file === file && item.status === 'passed')) {
      throw new Error(`No passing probe for ${project} / ${file}`);
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
