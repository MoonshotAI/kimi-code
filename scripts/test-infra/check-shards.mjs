import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { main } from '../e2e-catalog.mjs';
import { planShards } from './plan.mjs';

const cwd = resolve(import.meta.dirname, '../../tests/e2e');
const cli = createRequire(join(cwd, 'package.json')).resolve('@playwright/test/cli');
const dir = mkdtempSync(join(tmpdir(), 'shard-check-'));
try {
  const out = join(dir, 'catalog.json');
  if (main(['--out', out]) !== 0) throw new Error('Cannot check shards without discovery');
  const catalog = JSON.parse(readFileSync(out, 'utf8'));
  for (const mode of process.platform === 'darwin' ? ['balanced', 'nightly'] : ['balanced']) {
    planShards(catalog, mode);
    const reports = catalog.reports.filter(report => report.platform === process.platform && report.shard);
    if (!reports.length) throw new Error('No sharded jobs for this platform');
    const projects = new Set(reports.flatMap(report => report.projects));
    const expected = catalog.cases.flatMap(entry => entry.projects
      .filter(option => projects.has(option.project))
      .map(option => JSON.stringify([option.project, entry.file, entry.title])));
    const seen = [];
    for (const { projects, source, shard, files } of reports) {
      const args = ['test', '--list', '--reporter=./support/shards.ts,json', ...projects.map(name => `--project=${name}`), `--shard=${shard.current}/${shard.total}`];
      const list = JSON.parse(execFileSync(process.execPath, [cli, ...args], {
        cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, env: { ...process.env, E2E_SHARD_MODE: mode },
      }));
      assert.deepEqual(list.errors, []);
      const actual = list.suites.map(suite => suite.file.replaceAll('\\', '/')).toSorted();
      assert.deepEqual(actual, files, source);
      const visit = (suite, file) => {
        for (const spec of suite.specs) {
          for (const test of spec.tests) seen.push(JSON.stringify([test.projectName, file, spec.title]));
        }
        for (const child of suite.suites ?? []) visit(child, file);
      };
      for (const suite of list.suites) visit(suite, suite.file.replaceAll('\\', '/'));
    }
    const order = (a, b) => a.localeCompare(b);
    assert.deepEqual(seen.toSorted(order), expected.toSorted(order));
    console.log(`${mode}: ${seen.length} registrations, each in exactly one of ${reports.length} shards`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
