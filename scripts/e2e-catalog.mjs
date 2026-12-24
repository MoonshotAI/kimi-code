#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { readCaseTable } from './checks/e2e-readme.mjs';
import { repeatPlan, reportPlan, scenarioInventoryProblems } from './test-infra/plan.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const E2E = join(ROOT, 'tests/e2e');
const SCHEMA = 1;
const DEFINED_AT = 'defined at';
const EXCLUSIONS = { surface: 'not run on surface', platform: 'not run on platform', variant: 'not run on variant' };
const PROJECT_LINE = /\{\s*name: '([\w-]+)'.*\buse: \{([^}]*)\}/;
const USE_FIELD = /\b(surface|variant): '([\w-]+)'/g;
const ACTION_CALL = /\bproduct\.(\w+)\(/g;

export function readCaseCatalog(path) {
  if (path === undefined) return undefined;
  try {
    const catalog = JSON.parse(readFileSync(path, 'utf8'));
    if (catalog?.schema !== SCHEMA || typeof catalog.commit !== 'string' || !Array.isArray(catalog.cases)) return undefined;
    if (!catalog.cases.every(entry => typeof entry?.file === 'string' && typeof entry.title === 'string'
      && entry.platforms !== null && typeof entry.platforms === 'object' && !Array.isArray(entry.platforms)
      && Array.isArray(entry.projects) && entry.projects.every(option => typeof option?.project === 'string' && typeof option.runs === 'boolean'))) return undefined;
    return catalog;
  } catch {
    return undefined;
  }
}

export function projectsOf(config) {
  return config.split('\n').flatMap((line) => {
    const match = PROJECT_LINE.exec(line);
    if (match === null) return [];
    const use = Object.fromEntries([...match[2].matchAll(USE_FIELD)].map(([, key, value]) => [key, value]));
    return [{ name: match[1], surface: use.surface ?? null, variant: use.variant ?? null }];
  });
}

export function kindOf(file) {
  if (file.startsWith('scenarios/')) return 'scenario';
  if (file.startsWith('self-test/')) return 'self-test';
  return 'driver-test';
}

export function catalogCaseId({ file, title }) {
  return `${file.startsWith('scenarios/') ? file.slice('scenarios/'.length) : file} › ${title}`;
}

function specsOf(suite) {
  return [...(suite.specs ?? []), ...(suite.suites ?? []).flatMap(specsOf)];
}

function split(description) {
  const at = description.indexOf(': ');
  return at === -1 ? [description, ''] : [description.slice(0, at), description.slice(at + 2)];
}

function exclusionsOf(annotations) {
  const found = { surface: new Map(), platform: new Map(), variant: new Map() };
  for (const { type, description = '' } of annotations) {
    for (const [kind, name] of Object.entries(EXCLUSIONS)) {
      if (type !== name) continue;
      const [key, reason] = split(description);
      found[kind].set(key, reason);
    }
  }
  return found;
}

function lineOf(annotations, fallback) {
  const defined = annotations.find((annotation) => annotation.type === DEFINED_AT)?.description;
  const line = defined === undefined ? Number.NaN : Number(defined.slice(defined.lastIndexOf(':') + 1));
  return Number.isInteger(line) ? line : fallback;
}

function caseRow(rowsOf, file) {
  if (!file.startsWith('scenarios/')) return undefined;
  return rowsOf(dirname(file))?.get(basename(file, '.spec.ts'));
}

function journeysOf(file, journeys) {
  const short = file.slice('scenarios/'.length);
  return journeys.filter((journey) => [...(journey.golden ?? []), ...(journey.dimensions ?? []).flatMap((dimension) => dimension.scenarios ?? [])].includes(short)).map((journey) => journey.id);
}

export function actionsIn(source) {
  return [...new Set([...source.matchAll(ACTION_CALL)].map(([, action]) => action))].toSorted((left, right) => left.localeCompare(right));
}

export function buildCatalog({ list, projects, rowsOf, actionsOf = () => [], scenarioFeatures, journeys, commit, generatedAt }) {
  const byProject = new Map(projects.map((project) => [project.name, project]));
  const cases = new Map();
  const problems = (list.errors ?? []).map((error) => `playwright --list: ${(error.message ?? '').split('\n')[0]}`);
  for (const suite of list.suites ?? []) {
    const file = suite.file.replaceAll('\\', '/');
    for (const spec of specsOf(suite)) {
      const id = catalogCaseId({ file, title: spec.title });
      for (const test of spec.tests) {
        let entry = cases.get(id);
        if (entry === undefined) {
          const row = caseRow(rowsOf, file);
          if (file.startsWith('scenarios/') && row === undefined) problems.push(`${id}: the scenario has no row in the case table of ${dirname(file)}/README.md`);
          const exclusions = exclusionsOf(test.annotations);
          entry = {
            id,
            kind: kindOf(file),
            file,
            line: lineOf(test.annotations, spec.line),
            title: spec.title,
            intent: row?.intent ?? null,
            source: row?.source ?? null,
            notes: row?.notes ?? null,
            features: file.startsWith('scenarios/') ? (scenarioFeatures.get(file.slice('scenarios/'.length)) ?? []) : [],
            journeys: file.startsWith('scenarios/') ? journeysOf(file, journeys) : [],
            ...(file.startsWith('scenarios/') && { actions: actionsOf(file) }),
            projects: [],
            platforms: Object.fromEntries(exclusions.platform),
            exclusions,
          };
          cases.set(id, entry);
        }
        const project = byProject.get(test.projectName);
        const reason = (project?.surface === null || project === undefined ? undefined : entry.exclusions.surface.get(project.surface)) ?? (project?.variant === null || project === undefined ? undefined : entry.exclusions.variant.get(project.variant));
        entry.projects.push(reason === undefined ? { project: test.projectName, runs: true } : { project: test.projectName, runs: false, reason });
      }
    }
  }
  return {
    schema: SCHEMA,
    commit,
    generatedAt,
    projects,
    journeys: journeys.map(({ id, surfaces, projects, golden }) => ({ id, surfaces, projects, golden })),
    cases: [...cases.values()].map(({ exclusions: _exclusions, ...rest }) => rest).toSorted((left, right) => left.id.localeCompare(right.id)),
    problems,
  };
}

export function rowsOfReadme(text) {
  const { rows, columns } = readCaseTable(text);
  const cell = (row, name) => {
    const value = columns.includes(name) ? row.cells[columns.indexOf(name)] : undefined;
    return value === undefined || value === '' ? null : value;
  };
  return new Map(rows.filter((row) => row.name !== undefined).map((row) => [row.name, { intent: cell(row, '保障什么'), source: cell(row, '来源'), notes: cell(row, '改动须知') }]));
}

function readmeRows() {
  const cache = new Map();
  return (folder) => {
    if (!cache.has(folder)) {
      const path = join(E2E, folder, 'README.md');
      cache.set(folder, existsSync(path) ? rowsOfReadme(readFileSync(path, 'utf8')) : new Map());
    }
    return cache.get(folder);
  };
}

function listCases() {
  const result = spawnSync('pnpm', ['--filter', '@moonshot-ai/e2e', 'exec', 'playwright', 'test', '--list', '--reporter=json'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    shell: process.platform === 'win32',
  });
  if (result.status !== 0) throw new Error(`playwright test --list failed with ${result.status}:\n${result.stderr}`);
  return JSON.parse(result.stdout);
}

function gitCommit() {
  const result = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : null;
}

export function main(args) {
  const { values } = parseArgs({ args, options: { out: { type: 'string' }, list: { type: 'string' } } });
  if (values.out === undefined) {
    process.stderr.write('usage: node scripts/e2e-catalog.mjs --out <catalog.json> [--list <playwright --list JSON>]\n');
    return 2;
  }
  const list = values.list === undefined ? listCases() : JSON.parse(readFileSync(values.list, 'utf8'));
  const featureMap = JSON.parse(readFileSync(join(E2E, 'feature-map/scenarios.json'), 'utf8'));
  const catalog = buildCatalog({
    list,
    projects: projectsOf(readFileSync(join(E2E, 'playwright.config.ts'), 'utf8')),
    rowsOf: readmeRows(),
    actionsOf: (file) => actionsIn(readFileSync(join(E2E, file), 'utf8')),
    scenarioFeatures: new Map(featureMap.scenarios.map((scenario) => [scenario.file, scenario.features])),
    journeys: JSON.parse(readFileSync(join(E2E, 'feature-map/journeys.json'), 'utf8')).journeys,
    commit: process.env.E2E_COMMIT ?? process.env.GITHUB_SHA ?? gitCommit(),
    generatedAt: new Date().toISOString(),
  });
  catalog.problems.push(...scenarioInventoryProblems(catalog.cases, featureMap.scenarios));
  if (process.env.GITHUB_RUN_ID) catalog.runId = process.env.GITHUB_RUN_ID;
  const scenarioPush = reportPlan({ macos: false, selfTests: false }).filter((report) => report.push !== undefined);
  if (process.env.E2E_CASES) catalog.chosen = process.env.E2E_CASES.split(' ').map((name) => name.replace(/(?::\d+)+$/, ''));
  catalog.reports = reportPlan({ macos: process.env.E2E_RUN_MACOS !== 'false', selfTests: process.env.E2E_SCENARIOS_ONLY !== '1', chosen: catalog.chosen !== undefined });
  catalog.scenarioPush = scenarioPush;
  if (process.env.E2E_REPEAT_DAY) catalog.repeat = repeatPlan(Number(process.env.E2E_REPEAT_DAY));
  mkdirSync(dirname(resolve(values.out)), { recursive: true });
  writeFileSync(values.out, `${JSON.stringify(catalog)}\n`);
  const counts = Object.groupBy(catalog.cases, (entry) => entry.kind);
  process.stdout.write(
    `e2e-catalog: ${catalog.cases.length} cases (${Object.entries(counts).map(([kind, entries]) => `${entries.length} ${kind}`).join(', ')}) written to ${values.out}\n`,
  );
  for (const problem of catalog.problems) process.stderr.write(`  - ${problem}\n`);
  return catalog.problems.length === 0 ? 0 : 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  process.exitCode = main(process.argv.slice(2));
}
