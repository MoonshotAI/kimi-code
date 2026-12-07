#!/usr/bin/env node

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { trackedFiles } from './ratchet.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const CHECK_FILE = 'scripts/checks/process-env-writes.mjs';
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

export function findEnvWrites(files) {
  return files.filter(({ file }) => isCheckedFile(file)).flatMap(({ file, text }) => envWrites(text).map((write) => ({ file, ...write })));
}

export function formatReport(found) {
  if (found.length === 0) return [];
  return [
    `✗ process-env-writes: ${found.length} direct process.env ${found.length === 1 ? 'write' : 'writes'} in Vitest tests`,
    ...found.map((write) => `  ${write.file}:${write.line}  ${write.source}${write.kind === 'replaces process.env' ? '  (replaces process.env)' : ''}`),
    '  Why: the testkit preset (useIsolatedTestProcess) restores only what vi.stubEnv set, before and after every test. A direct write stays in process.env for the rest of the file unless the test restores it by hand, so a later test can pass or fail because of a value an earlier one left behind. Replacing process.env as a whole is worse: afterwards vi.stubEnv(name, undefined) no longer removes a variable, and the preset can no longer remove stubs of variables that were unset.',
    '  What to do:',
    "    - In a test or its beforeEach, use vi.stubEnv('NAME', 'value'); vi.stubEnv('NAME', undefined) removes the variable. Drop the hand-written restore: the preset undoes every stub after the test.",
    '    - A value the code under test reads only while beforeAll starts it can be stubbed in beforeAll; the preset removes that stub before the first test, so a value the tests read must be stubbed in beforeEach.',
    "    - A value every test file of a project needs goes into useIsolatedTestProcess({ set }) in the project's setup file.",
    "    - When the code under test writes the variable itself, call vi.stubEnv('NAME', process.env['NAME']) before it; the preset then restores the original.",
    `    - A file that does not run under Vitest goes into NON_VITEST_SUITES in ${CHECK_FILE}, with the reason.`,
  ];
}

export function main(args) {
  if (args.length > 0) {
    process.stderr.write(`✗ process-env-writes: unsupported arguments ${args.join(' ')}. Run \`pnpm lint\` or \`node ${CHECK_FILE}\` without arguments.\n`);
    return 2;
  }
  const files = trackedFiles(ROOT, isCheckedFile).map((file) => ({ file, text: readFileSync(join(ROOT, file), 'utf8') }));
  const report = formatReport(findEnvWrites(files));
  if (report.length > 0) {
    process.stderr.write(`${report.join('\n')}\n`);
    return 1;
  }
  process.stdout.write(`✓ process-env-writes: no direct process.env writes in ${files.length} Vitest test files\n`);
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  process.exitCode = main(process.argv.slice(2));
}
