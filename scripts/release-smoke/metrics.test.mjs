import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { METRICS_SCHEMA, smokeMetrics } from './metrics.mjs';
import { resultsOf } from './results.mjs';

const METRIC_NAME = /^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)*$/;
const SCRIPT = join(import.meta.dirname, 'metrics.mjs');

const cli = resultsOf({
  project: 'cli-package',
  platform: 'linux',
  artifact: { kind: 'cli', version: '2.9.1', file: 'pack/moonshot-ai-kimi-code-2.9.1.tgz' },
  errors: [],
  checks: [
    { title: 'pnpm pack', passed: true, note: '' },
    { title: 'npm install of the packed tarball', passed: true, note: '' },
    { title: 'global install', passed: false, note: 'postinstall warned' },
    { title: 'installed package passes the bundle smoke', passed: true, note: '' },
  ],
});
const desktop = resultsOf({
  project: 'desktop-packaged',
  platform: 'linux',
  artifact: { kind: 'desktop', file: null, version: null, sha: null },
  errors: ['none of the 40 newest releases is a Desktop canary'],
  checks: [],
});

await test('smokeMetrics reports checks ran, failed, the pass rate and errors for each expected artifact, and a missing one as an error', () => {
  const metrics = smokeMetrics([desktop, cli], ['cli', 'vscode', 'desktop']);
  const cliLabels = { artifact: 'cli', version: '2.9.1' };
  assert.deepEqual(metrics, [
    { name: 'artifacts.checks.ran', value: 4, unit: 'checks', kind: 'count', baseline: null, labels: cliLabels },
    { name: 'artifacts.checks.failed', value: 1, unit: 'checks', kind: 'count', baseline: null, labels: cliLabels },
    { name: 'artifacts.checks.pass_rate', value: 0.75, unit: 'ratio', kind: 'ratio', baseline: null, labels: cliLabels },
    { name: 'artifacts.errors', value: 0, unit: 'errors', kind: 'count', baseline: null, labels: cliLabels },
    { name: 'artifacts.errors', value: 1, unit: 'errors', kind: 'count', baseline: null, labels: { artifact: 'vscode', reason: 'no results file' } },
    { name: 'artifacts.checks.ran', value: 0, unit: 'checks', kind: 'count', baseline: null, labels: { artifact: 'desktop' } },
    { name: 'artifacts.checks.failed', value: 0, unit: 'checks', kind: 'count', baseline: null, labels: { artifact: 'desktop' } },
    { name: 'artifacts.errors', value: 1, unit: 'errors', kind: 'count', baseline: null, labels: { artifact: 'desktop' } },
  ]);
  for (const entry of metrics) {
    assert.match(entry.name, METRIC_NAME);
    assert.ok(Number.isFinite(entry.value));
  }
});

await test('the script writes one schema 1 document from the artifact results and ignores other and unreadable files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'release-smoke-metrics-'));
  try {
    writeFileSync(join(dir, 'cli.json'), JSON.stringify(cli));
    writeFileSync(join(dir, 'e2e.json'), JSON.stringify({ suite: 'e2e', platform: 'linux', shard: null, errors: [], failures: [] }));
    writeFileSync(join(dir, 'upgrade.json'), '{"suite": "unit", ');
    const out = join(dir, 'metrics', 'release-artifacts-linux.json');
    const ran = spawnSync(process.execPath, [SCRIPT, '--results', dir, '--expect', 'cli', '--source', 'release-artifacts-linux', '--out', out], {
      encoding: 'utf8',
      env: { ...process.env, GITHUB_SHA: 'abc1234' },
    });
    assert.equal(ran.status, 0, ran.stderr);
    const document = JSON.parse(readFileSync(out, 'utf8'));
    assert.deepEqual({ ...document, metrics: document.metrics.length }, {
      schema: METRICS_SCHEMA,
      source: 'release-artifacts-linux',
      commit: 'abc1234',
      platform: process.platform,
      metrics: 4,
    });
    assert.deepEqual(document.metrics, smokeMetrics([cli], ['cli']));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
