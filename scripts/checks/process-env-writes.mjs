#!/usr/bin/env node

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { reportChanges, runCountCheck, trackedFiles } from './ratchet.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const CHECK_FILE = 'scripts/checks/process-env-writes.mjs';
const BASELINE_FILE = 'scripts/checks/baselines/process-env-writes.json';
const RULE = 'process-env-write';
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?)$/;
const TEST_FILE = /(?:^|\/)(?:test|tests|e2e|__tests__)\/|\.(?:test|spec|e2e)\.[cm]?[jt]sx?$/;
const ENV = String.raw`\b(?:globalThis\.)?process\.env`;
const KEY = String.raw`(?:\.[\w$]+|\[(?:[^[\]\n]|\[[^[\]\n]*\])+\])`;

export const NON_VITEST_SUITES = new Map([
  ['packages/pi-tui/', 'pi-tui runs its tests with node:test, where vi.stubEnv does not exist'],
  ['scripts/', 'the repository scripts, these checks included, are tested with node:test'],
  ['tests/e2e/', 'the E2E scenarios run in Playwright and pass the environment to the product processes they start'],
  ['apps/desktop/e2e/', 'the legacy Desktop E2E runs in Playwright; scripts/checks/legacy-e2e.mjs freezes it'],
  ['apps/vscode/test/extension-host/', 'these files run inside the VS Code extension host, started by apps/vscode/scripts/extension-host-smoke.mjs, not under Vitest'],
  ['packages/kap-server/test/globalSetup.ts', 'Vitest globalSetup runs once in the main process and starts the shared server there; vi does not exist in that process'],
]);

export const WRITES = [
  { kind: 'assignment', pattern: new RegExp(String.raw`${ENV}${KEY}\s*(?:=(?!=)|\+=|\?\?=|\|\|=|&&=)`, 'g') },
  { kind: 'delete', pattern: new RegExp(String.raw`\bdelete\s+${ENV}${KEY}`, 'g') },
  { kind: 'replaces process.env', pattern: new RegExp(String.raw`${ENV}\s*=(?!=)`, 'g') },
  {
    kind: 'writes through a helper',
    pattern: new RegExp(String.raw`\b(?:Object\.(?:assign|defineProperty)|Reflect\.(?:set|deleteProperty|defineProperty))\(\s*${ENV}\s*[,)]`, 'g'),
  },
];

export function isCheckedFile(file) {
  return SOURCE_FILE.test(file) && TEST_FILE.test(file) && !file.includes('node_modules/') && ![...NON_VITEST_SUITES.keys()].some((suite) => file.startsWith(suite));
}

export function envWrites(text) {
  const found = WRITES.flatMap(({ kind, pattern }) => [...text.matchAll(pattern)].map((match) => ({ kind, index: match.index })));
  return found
    .toSorted((a, b) => a.index - b.index)
    .map(({ kind, index }) => {
      const before = text.slice(0, index);
      const line = before.split('\n').length;
      const start = before.lastIndexOf('\n') + 1;
      const end = text.indexOf('\n', index);
      return { line, kind, source: text.slice(start, end === -1 ? text.length : end).trim() };
    });
}

export function countEnvWrites(files) {
  const counts = {};
  for (const { file, text } of files) {
    if (!isCheckedFile(file)) continue;
    const found = envWrites(text).length;
    if (found === 0) continue;
    counts[RULE] ??= {};
    counts[RULE][file] = found;
  }
  return counts;
}

export function formatReport(changes, readText) {
  return reportChanges(changes, {
    added: (added) => [
      '✗ process-env-writes: new code in Vitest tests writes process.env directly',
      ...added.flatMap((change) => [
        `  ${change.file}: ${change.from} → ${change.to} direct writes`,
        ...envWrites(readText(change.file)).map((write) => `    ${change.file}:${write.line}  ${write.source}${write.kind === 'replaces process.env' ? '  (replaces process.env)' : ''}`),
      ]),
      '  Why: the testkit preset (useIsolatedTestProcess) restores only what vi.stubEnv set, before and after every test. A direct write stays in process.env for the rest of the file unless the test restores it by hand, so a later test can pass or fail because of a value an earlier one left behind. Replacing process.env as a whole is worse: afterwards vi.stubEnv(name, undefined) no longer removes a variable, and the preset can no longer remove stubs of variables that were unset.',
      '  What to do:',
      "    - In a test or its beforeEach, use vi.stubEnv('NAME', 'value'); vi.stubEnv('NAME', undefined) removes the variable. Drop the hand-written restore: the preset undoes every stub after the test.",
      '    - A value the code under test reads only while beforeAll starts it can be stubbed in beforeAll; the preset removes that stub before the first test, so a value the tests read must be stubbed in beforeEach.',
      '    - A value every test file of a project needs goes into useIsolatedTestProcess({ set }) in the project\'s setup file.',
      "    - When the code under test writes the variable itself, call vi.stubEnv('NAME', process.env['NAME']) before it; the preset then restores the original.",
      `    - A file that does not run under Vitest goes into NON_VITEST_SUITES in ${CHECK_FILE}, with the reason.`,
      `    - If you only moved existing writes between files, run \`node ${CHECK_FILE} --update --allow-increase\` and say so in the PR.`,
    ],
    removed: (removed) => [
      `✗ process-env-writes: ${BASELINE_FILE} allows more direct writes than the tests have`,
      ...removed.map((change) => `  ${change.file}: ${change.from} → ${change.to}`),
      '  Why: the baseline only moves down, so a write that was moved to vi.stubEnv cannot come back unnoticed.',
      `  What to do: run \`node ${CHECK_FILE} --update\` and commit the baseline.`,
    ],
  });
}

export function main(args) {
  const readText = (file) => readFileSync(join(ROOT, file), 'utf8');
  return runCountCheck({
    name: 'process-env-writes',
    root: ROOT,
    checkFile: CHECK_FILE,
    baselineFile: BASELINE_FILE,
    args,
    measure: () => countEnvWrites(trackedFiles(ROOT, isCheckedFile).map((file) => ({ file, text: readText(file) }))),
    formatReport: (changes) => formatReport(changes, readText),
    summary: (counts) => {
      const perFile = Object.entries(counts[RULE] ?? {});
      const total = perFile.reduce((sum, [, count]) => sum + count, 0);
      return `${total} direct process.env writes frozen in ${perFile.length} existing Vitest test files; new code uses vi.stubEnv`;
    },
  });
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  process.exitCode = main(process.argv.slice(2));
}
