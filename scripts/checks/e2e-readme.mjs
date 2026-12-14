#!/usr/bin/env node

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '../..');
const E2E = 'tests/e2e';
const SCENARIOS = `${E2E}/scenarios`;
const INDEX = `${E2E}/README.md`;
const CASES_HEADING = '## 用例';
const INDEX_HEADING = '## 目录';
const REQUIRED_COLUMNS = ['场景', '保障什么', '来源'];
const SCENARIO_NAME = /^`([a-z0-9][a-z0-9-]*)`$/;
const PULL_REQUEST = /#\d+/;
const INDEX_LINK = /\]\(scenarios\/([^/)]+)\/README\.md\)/g;

function section(text, heading) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === heading);
  if (start === -1) return undefined;
  const end = lines.findIndex((line, index) => index > start && line.startsWith('## '));
  return lines.slice(start + 1, end === -1 ? undefined : end);
}

function cellsOf(line) {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
}

export function readCaseTable(text) {
  const lines = section(text, CASES_HEADING);
  if (lines === undefined) return { problems: [`has no "${CASES_HEADING}" section`], rows: [], columns: [] };
  const table = lines.filter((line) => line.trim().startsWith('|'));
  if (table.length < 2) return { problems: [`the "${CASES_HEADING}" section has no table`], rows: [], columns: [] };
  const header = cellsOf(table[0]);
  const problems = [];
  if (header[0] !== REQUIRED_COLUMNS[0]) problems.push(`the first column of the case table must be "${REQUIRED_COLUMNS[0]}", got "${header[0]}"`);
  for (const column of REQUIRED_COLUMNS.slice(1)) {
    if (!header.includes(column)) problems.push(`the case table needs a "${column}" column`);
  }
  const source = header.indexOf('来源');
  const rows = table.slice(2).map((line) => {
    const cells = cellsOf(line);
    return { cells, name: SCENARIO_NAME.exec(cells[0] ?? '')?.[1], line: line.trim() };
  });
  for (const row of rows) {
    if (row.name === undefined) {
      problems.push(`the first cell must be a scenario file name without .spec.ts in backticks: ${row.line}`);
      continue;
    }
    if (row.cells.length !== header.length || row.cells.some((cell) => cell === '')) problems.push(`${row.name}: every column needs a value`);
    else if (source !== -1 && !PULL_REQUEST.test(row.cells[source])) problems.push(`${row.name}: 来源 must name the GitHub pull request or issue (#number) the scenario came from`);
  }
  return { problems, rows, columns: header };
}

export function directoryProblems(directory, specs, readme) {
  if (readme === undefined) return [`${directory}/README.md is missing; every scenario directory needs one (see ${INDEX})`];
  const { problems, rows } = readCaseTable(readme);
  const listed = rows.map((row) => row.name).filter((name) => name !== undefined);
  const found = problems.map((problem) => `${directory}/README.md: ${problem}`);
  for (const name of new Set(listed.filter((name, index) => listed.indexOf(name) !== index))) found.push(`${directory}/README.md lists ${name} more than once`);
  for (const name of listed) {
    if (!specs.includes(name)) found.push(`${directory}/README.md lists ${name}, but ${directory}/${name}.spec.ts does not exist`);
  }
  for (const spec of specs) {
    if (!listed.includes(spec)) found.push(`${directory}/${spec}.spec.ts is not in the case table of ${directory}/README.md`);
  }
  return found;
}

export function indexProblems(directories, index) {
  if (index === undefined) return [`${INDEX} is missing`];
  const lines = section(index, INDEX_HEADING);
  if (lines === undefined) return [`${INDEX} has no "${INDEX_HEADING}" section`];
  const linked = [...lines.join('\n').matchAll(INDEX_LINK)].map((match) => match[1]);
  const problems = [];
  for (const name of new Set(linked.filter((name, position) => linked.indexOf(name) !== position))) problems.push(`${INDEX} links scenarios/${name}/README.md more than once`);
  for (const name of linked) {
    if (!directories.includes(name)) problems.push(`${INDEX} links scenarios/${name}/README.md, but there is no scenario directory ${name}`);
  }
  for (const name of directories) {
    if (!linked.includes(name)) problems.push(`${INDEX} does not link scenarios/${name}/README.md in its "${INDEX_HEADING}" table`);
  }
  return problems;
}

function readOptional(file) {
  return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
}

function scenarioDirectories() {
  return readdirSync(join(ROOT, SCENARIOS), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({ name: entry.name, specs: specsIn(entry.name) }))
    .filter((directory) => directory.specs.length > 0)
    .toSorted((a, b) => a.name.localeCompare(b.name));
}

function specsIn(name) {
  return readdirSync(join(ROOT, SCENARIOS, name))
    .filter((file) => file.endsWith('.spec.ts'))
    .map((file) => file.slice(0, -'.spec.ts'.length))
    .toSorted();
}

export function main(args) {
  if (args.length > 0) {
    process.stderr.write(`✗ e2e-readme: unsupported arguments ${args.join(' ')}\n`);
    return 2;
  }
  const directories = scenarioDirectories();
  const problems = [
    ...indexProblems(
      directories.map((directory) => directory.name),
      readOptional(join(ROOT, INDEX)),
    ),
    ...directories.flatMap((directory) =>
      directoryProblems(`${SCENARIOS}/${directory.name}`, directory.specs, readOptional(join(ROOT, SCENARIOS, directory.name, 'README.md'))),
    ),
  ];
  if (problems.length > 0) {
    process.stderr.write(
      [
        `✗ e2e-readme: ${problems.length} problem(s) in the scenario READMEs`,
        '  Why: each scenario directory README says what every scenario guards, where it came from and which assertions may change; a scenario missing from it is one nobody can judge when it fails.',
        ...problems.map((problem) => `  - ${problem}`),
      ].join('\n') + '\n',
    );
    return 1;
  }
  const scenarios = directories.reduce((total, directory) => total + directory.specs.length, 0);
  process.stdout.write(`✓ e2e-readme: ${directories.length} scenario directories, ${scenarios} scenarios listed in their READMEs\n`);
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  process.exitCode = main(process.argv.slice(2));
}
