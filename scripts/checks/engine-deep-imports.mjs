#!/usr/bin/env node

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { extractImports } from './app-boundaries.mjs';
import { runAdvisory } from './advisory.mjs';
import { reportChanges, runCountCheck, trackedFiles } from './ratchet.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const CHECK_FILE = 'scripts/checks/engine-deep-imports.mjs';
const BASELINE_FILE = 'scripts/checks/baselines/engine-deep-imports.json';
const ENGINE = '@moonshot-ai/agent-core-v2';
const ENGINE_DIR = 'packages/agent-core-v2/';
const DECLARED_ENTRIES = new Set(['remote', 'remote/server', 'package.json', 'protocol']);
const DECLARED_PREFIXES = ['protocol/'];
const SCAN_PREFIXES = ['apps/', 'packages/'];
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|vue)$/;
const TEST_FILE = /(?:^|\/)(?:test|tests|e2e|__tests__|__mocks__)\/|\.(?:test|spec|e2e)\.[cm]?[jt]sx?$/;
const RULE = 'deep-import';

export function isCheckedFile(file) {
  return (
    SOURCE_FILE.test(file) &&
    !file.endsWith('.d.ts') &&
    !TEST_FILE.test(file) &&
    !file.includes('node_modules/') &&
    SCAN_PREFIXES.some((prefix) => file.startsWith(prefix)) &&
    !file.startsWith(ENGINE_DIR)
  );
}

export function isDeepImport(specifier) {
  if (!specifier.startsWith(`${ENGINE}/`)) return false;
  const entry = specifier.slice(ENGINE.length + 1);
  return !DECLARED_ENTRIES.has(entry) && !DECLARED_PREFIXES.some((prefix) => entry.startsWith(prefix));
}

export function hostOfFile(file) {
  return file.split('/').slice(0, 2).join('/');
}

export function countDeepImports(files) {
  const counts = {};
  for (const { file, text } of files) {
    if (!isCheckedFile(file) || !text.includes(`${ENGINE}/`)) continue;
    const found = extractImports(file, text).filter((entry) => isDeepImport(entry.specifier)).length;
    if (found === 0) continue;
    counts[RULE] ??= {};
    counts[RULE][file] = found;
  }
  return counts;
}

export function totalsByHost(counts) {
  const totals = {};
  for (const [file, count] of Object.entries(counts[RULE] ?? {})) {
    const host = hostOfFile(file);
    totals[host] = (totals[host] ?? 0) + count;
  }
  return totals;
}

export function formatReport(changes) {
  return reportChanges(changes, {
    added: (added) => [
      `✗ engine-deep-imports: new code imports an internal path of ${ENGINE}`,
      ...added.map((change) => `  ${change.file}: ${change.from} → ${change.to}`),
      `  Why: hosts are moving onto the engine's declared entries so the \`./*\` wildcard export can close. Every new import of an internal path is one more call site to migrate.`,
      `  What to do: import from \`${ENGINE}\` and export the symbol from the engine's index if it is missing there. If you only moved an existing import between files, run \`node ${CHECK_FILE} --update --allow-increase\` and say so in the PR.`,
    ],
    removed: (removed) => [
      `✗ engine-deep-imports: ${BASELINE_FILE} allows more internal-path imports than the code has`,
      ...removed.map((change) => `  ${change.file}: ${change.from} → ${change.to}`),
      '  Why: the baseline only moves down, so a removed import cannot come back unnoticed.',
      `  What to do: run \`node ${CHECK_FILE} --update\` and commit the baseline.`,
    ],
  });
}

export function main(args) {
  return runCountCheck({
    name: 'engine-deep-imports',
    root: ROOT,
    checkFile: CHECK_FILE,
    baselineFile: BASELINE_FILE,
    args,
    measure: () => countDeepImports(trackedFiles(ROOT, isCheckedFile, SCAN_PREFIXES).map((file) => ({ file, text: readFileSync(join(ROOT, file), 'utf8') }))),
    formatReport,
    summary: (counts) => {
      const totals = totalsByHost(counts);
      const total = Object.values(totals).reduce((sum, count) => sum + count, 0);
      return `${total} imports of ${ENGINE} internal paths frozen across ${Object.keys(totals).length} hosts; new code uses the declared entries`;
    },
  });
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  process.exitCode = runAdvisory('engine-deep-imports', process.argv.slice(2), main);
}
