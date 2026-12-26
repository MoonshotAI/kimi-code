#!/usr/bin/env node

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { runAdvisory } from './advisory.mjs';
import { reportChanges, runCountCheck, trackedFiles } from './ratchet.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const CHECK_FILE = 'scripts/checks/route-engine-access.mjs';
const BASELINE_FILE = 'scripts/checks/baselines/route-engine-access.json';
const ROUTES_DIR = 'packages/kap-server/src/routes/';
const SOURCE_FILE = /\.[cm]?tsx?$/;
const ACCESSOR_GET = /\baccessor\s*\.\s*get\s*\(/g;
const RULE = 'accessor-get';

export function isCheckedFile(file) {
  return file.startsWith(ROUTES_DIR) && SOURCE_FILE.test(file) && !file.endsWith('.d.ts');
}

export function countAccessorGets(text) {
  return [...text.matchAll(ACCESSOR_GET)].length;
}

export function countRouteEngineAccess(files) {
  const counts = {};
  for (const { file, text } of files) {
    if (!isCheckedFile(file)) continue;
    const found = countAccessorGets(text);
    if (found === 0) continue;
    counts[RULE] ??= {};
    counts[RULE][file] = found;
  }
  return counts;
}

export function formatReport(changes) {
  return reportChanges(changes, {
    added: (added) => [
      '✗ route-engine-access: a KAP route resolves more engine services directly',
      ...added.map((change) => `  ${change.file}: ${change.from} → ${change.to} accessor.get() calls`),
      '  Why: a route should only adapt HTTP to an operation. Business logic that reaches into the engine from a route is invisible to every host that does not go through HTTP, and has to be moved again later.',
      `  What to do: put the logic in a service or operation that takes its dependencies as arguments, and call that from the route. If you only moved existing calls between route files, run \`node ${CHECK_FILE} --update --allow-increase\` and say so in the PR.`,
    ],
    removed: (removed) => [
      `✗ route-engine-access: ${BASELINE_FILE} allows more accessor.get() calls than the routes make`,
      ...removed.map((change) => `  ${change.file}: ${change.from} → ${change.to}`),
      '  Why: the baseline only moves down, so a removed call cannot come back unnoticed.',
      `  What to do: run \`node ${CHECK_FILE} --update\` and commit the baseline.`,
    ],
  });
}

export function main(args) {
  return runCountCheck({
    name: 'route-engine-access',
    root: ROOT,
    checkFile: CHECK_FILE,
    baselineFile: BASELINE_FILE,
    args,
    measure: () => countRouteEngineAccess(trackedFiles(ROOT, isCheckedFile, [ROUTES_DIR]).map((file) => ({ file, text: readFileSync(join(ROOT, file), 'utf8') }))),
    formatReport,
    summary: (counts) => {
      const perFile = Object.entries(counts[RULE] ?? {});
      const total = perFile.reduce((sum, [, count]) => sum + count, 0);
      return `${total} accessor.get() calls frozen in ${perFile.length} KAP route files; new logic goes into services and operations`;
    },
  });
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  process.exitCode = runAdvisory('route-engine-access', process.argv.slice(2), main);
}
