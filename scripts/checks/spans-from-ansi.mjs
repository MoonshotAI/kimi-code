#!/usr/bin/env node

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { parseSync } from 'oxc-parser';

import { reportChanges, runCountCheck, trackedFiles } from './ratchet.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const CHECK_FILE = 'scripts/checks/spans-from-ansi.mjs';
const BASELINE_FILE = 'scripts/checks/baselines/spans-from-ansi.json';
const CHECKED_PREFIXES = ['apps/kimi-code/src/', 'packages/pi-tui/src/'];
const DEFINITION_FILE = 'packages/pi-tui/src/dom/ansi-style.ts';
const SOURCE_FILE = /\.tsx?$/;
const RULE = 'spansFromAnsi';
const RENAMED_RULE = 'renamed-spansFromAnsi';
const REFERENCE = /\bspansFromAnsi\b/g;

export function isCheckedFile(file) {
  return (
    CHECKED_PREFIXES.some((prefix) => file.startsWith(prefix)) &&
    SOURCE_FILE.test(file) &&
    file !== DEFINITION_FILE &&
    !file.includes('node_modules/')
  );
}

function linksModules(node) {
  if (node.type === 'ImportDeclaration' || node.type === 'ExportAllDeclaration') return true;
  return node.type === 'ExportNamedDeclaration' && node.source !== null;
}

function nameOf(node) {
  return node.type === 'Literal' ? node.value : node.name;
}

function renamesSpansFromAnsi(specifier) {
  const [source, target] =
    specifier.type === 'ExportSpecifier'
      ? [specifier.local, specifier.exported]
      : [specifier.imported, specifier.local];
  return source !== undefined && nameOf(source) === RULE && nameOf(target) !== RULE;
}

function scan(file, text) {
  const { comments, program } = parseSync(file, text);
  let code = text;
  for (const { start, end } of [...comments, ...program.body.filter(linksModules)]) {
    code = code.slice(0, start) + code.slice(start, end).replace(/[^\n]/g, ' ') + code.slice(end);
  }
  const renamed = program.body
    .filter((node) => node.type === 'ImportDeclaration' || node.type === 'ExportNamedDeclaration')
    .flatMap((node) => node.specifiers)
    .filter(renamesSpansFromAnsi).length;
  return { calls: [...code.matchAll(REFERENCE)].length, renamed };
}

function record(counts, rule, file, found) {
  if (found === 0) return;
  counts[rule] ??= {};
  counts[rule][file] = found;
}

export function countSpansFromAnsi(files) {
  const counts = {};
  for (const { file, text } of files) {
    if (!isCheckedFile(file)) continue;
    const { calls, renamed } = scan(file, text);
    record(counts, RULE, file, calls);
    record(counts, RENAMED_RULE, file, renamed);
  }
  return counts;
}

const CALL_REPORT = {
  added: (added) => [
    '✗ spans-from-ansi: new spansFromAnsi calls',
    ...added.map((change) => `  ${change.file}: ${change.from} → ${change.to}`),
    '  Why: elements take their colors from the document theme, so they follow theme switches without parsing escape codes. spansFromAnsi turns chalk-styled strings back into spans for the callers that have not moved to theme tokens yet, and it is deleted once the last of them has.',
    '  What to do: build the spans and text blocks directly and color them with themeColor() from @moonshot-ai/pi-tui/dom, instead of styling a string and parsing it back.',
  ],
  removed: (removed) => [
    `✗ spans-from-ansi: ${BASELINE_FILE} allows more spansFromAnsi calls than the code makes`,
    ...removed.map((change) => `  ${change.file}: ${change.from} → ${change.to}`),
    '  Why: the baseline only moves down, so a call that moved to theme tokens cannot come back unnoticed.',
    `  What to do: run \`node ${CHECK_FILE} --update\` and commit the lowered baseline.`,
  ],
};

export function formatReport(changes) {
  const renamed = changes.filter(
    (change) => change.rule === RENAMED_RULE && change.kind === 'added',
  );
  const renamedReport = [
    '✗ spans-from-ansi: spansFromAnsi imported or exported under another name',
    ...renamed.map((change) => `  ${change.file}: ${change.from} → ${change.to}`),
    '  Why: this check counts spansFromAnsi calls by name, so calls through a renamed binding escape the frozen counts.',
    '  What to do: import spansFromAnsi under its own name.',
  ];
  return [
    ...(renamed.length > 0 ? renamedReport : []),
    ...reportChanges(
      changes.filter((change) => !renamed.includes(change)),
      CALL_REPORT,
    ),
  ];
}

export function main(args) {
  return runCountCheck({
    name: 'spans-from-ansi',
    root: ROOT,
    checkFile: CHECK_FILE,
    baselineFile: BASELINE_FILE,
    args,
    measure: () =>
      countSpansFromAnsi(
        trackedFiles(ROOT, isCheckedFile, CHECKED_PREFIXES).map((file) => ({
          file,
          text: readFileSync(join(ROOT, file), 'utf8'),
        })),
      ),
    formatReport,
    summary: (counts) => {
      const perFile = Object.entries(counts[RULE] ?? {});
      const total = perFile.reduce((sum, [, count]) => sum + count, 0);
      return `${total} spansFromAnsi calls frozen in ${perFile.length} files; new elements use theme colors`;
    },
  });
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  process.exitCode = main(process.argv.slice(2));
}
