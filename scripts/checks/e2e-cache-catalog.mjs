#!/usr/bin/env node

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { parseSync, Visitor } from 'oxc-parser';
import { parse } from 'yaml';

import { findSources, isProductCode, sourceKey } from './e2e-cache-sources.mjs';
import { trackedFiles } from './ratchet.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const CATALOG_FILE = 'tests/e2e/scenarios/cache/catalog.yaml';
const CACHE_SCENARIOS = 'tests/e2e/scenarios/cache/';
const PROMISES = ['keeps', 'breaks', 'unknown'];
const BREAK_PARTS = ['header', 'history'];
const KINDS = {
  explicit: { where: (test) => test.startsWith(CACHE_SCENARIOS) && test.endsWith('.spec.ts'), place: `a scenario in ${CACHE_SCENARIOS}` },
  implicit: { where: (test) => test.startsWith('tests/e2e/scenarios/') && !test.startsWith(CACHE_SCENARIOS) && test.endsWith('.spec.ts'), place: `a scenario in tests/e2e/scenarios/ outside ${CACHE_SCENARIOS}` },
  kap: { where: (test) => test.startsWith('tests/scenarios/'), place: 'a KAP scenario in tests/scenarios/' },
  engine: { where: (test) => /^packages\/[^/]+\/test\//.test(test), place: 'a package test in packages/<name>/test/' },
};
const ID = /^[A-F][0-9]+$/;
const SOURCE_KINDS = ['resolver', 'recovery', 'rebuild', 'record', 'command', 'config'];
const SOURCE_FIELDS = ['kind', 'name', 'file', 'affects', 'entries', 'gap', 'reason'];
const EFFECTS = ['request', 'nothing'];

const filled = (value) => typeof value === 'string' && value.trim() !== '';

export function readCatalog(text) {
  const { entries, sources } = parse(text) ?? {};
  const problems = [];
  if (!Array.isArray(entries)) problems.push(`${CATALOG_FILE} must have an entries list`);
  if (!Array.isArray(sources)) problems.push(`${CATALOG_FILE} must have a sources list`);
  return { entries: Array.isArray(entries) ? entries : [], sources: Array.isArray(sources) ? sources : [], problems };
}

function literal(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked;
  return undefined;
}

function locationOf(options) {
  if (options?.type !== 'ObjectExpression') return undefined;
  let at;
  for (const property of options.properties) {
    if (property.type !== 'Property' || property.computed) at = undefined;
    else if ((property.key.name ?? property.key.value) === 'at') at = literal(property.value);
  }
  return at;
}

function declarations(file, text) {
  const { program, errors } = parseSync(file, text);
  if (errors.length) return { error: errors[0].message };
  const calls = [];
  const scopes = [new Map()];
  const cases = [];
  new Visitor({
    BlockStatement() { scopes.push(new Map()); },
    'BlockStatement:exit'() { scopes.pop(); },
    VariableDeclaration(node) {
      for (const { id, init } of node.declarations) {
        if (id.type === 'Identifier') scopes.at(-1).set(id.name, node.kind === 'const' ? literal(init) : undefined);
      }
    },
    CallExpression(node) {
      const { callee, arguments: args } = node;
      if (callee.type === 'Identifier' && ['scenario', 'test', 'it', 'base'].includes(callee.name)) {
        const title = args[0];
        const prefix = title?.type === 'TemplateLiteral' ? title.quasis[0].value.cooked : literal(title);
        cases.push({ node, title: prefix?.trimEnd(), body: args.at(-1)?.body });
      }
      if (callee.type !== 'MemberExpression') return;
      if ((callee.computed ? literal(callee.property) : callee.property.name) !== 'expectCacheBreak') return;
      const [reason, options] = args;
      const owner = cases.at(-1);
      const inCase = owner?.body && node.start >= owner.body.start && node.end <= owner.body.end;
      const scope = reason?.type === 'Identifier' && scopes.findLast((bindings) => bindings.has(reason.name));
      calls.push({
        reason: scope ? scope.get(reason.name) : literal(reason),
        at: locationOf(options),
        title: inCase ? owner.title : undefined,
        scenario: inCase ? owner.node.callee.name === 'scenario' : program.body.some((statement) => statement.expression === node),
      });
    },
    'CallExpression:exit'(node) {
      if (cases.at(-1)?.node === node) cases.pop();
    },
  }).visit(program);
  return { calls };
}

function entryProblems(entry, index, readText, parsed) {
  const name = filled(entry?.id) ? entry.id : `entry ${index + 1}`;
  const problems = [];
  if (!filled(entry?.id) || !ID.test(entry.id)) problems.push(`${name}: id must be a group letter A-F followed by a number`);
  if (!filled(entry?.operation)) problems.push(`${name}: operation must say what the user does or what happens`);
  if (!PROMISES.includes(entry?.promise)) problems.push(`${name}: promise must be one of ${PROMISES.join(', ')}`);
  if (entry?.promise === 'breaks') {
    if (!BREAK_PARTS.includes(entry.break?.at) || !filled(entry.break?.reason)) {
      problems.push(`${name}: a break needs break.at (${BREAK_PARTS.join(' or ')}) and break.reason, the reason the scenario declares with model.expectCacheBreak()`);
    }
  } else if (entry?.break !== undefined) {
    problems.push(`${name}: only a promise of breaks takes a break`);
  }
  const coverage = entry?.coverage ?? [];
  if (!Array.isArray(coverage)) return [...problems, `${name}: coverage must be a list`];
  if (coverage.length === 0 && !filled(entry?.gap)) problems.push(`${name}: list the tests that cover it, or say in gap what is missing`);
  if (entry?.promise === 'unknown' && !filled(entry?.gap)) problems.push(`${name}: an unknown promise needs a gap that says what to find out`);
  const expectsBreak = entry?.promise === 'breaks' && BREAK_PARTS.includes(entry.break?.at) && filled(entry.break?.reason);
  let hasDeclaration = false;
  for (const item of coverage) {
    const kind = KINDS[item?.kind];
    if (kind === undefined) {
      problems.push(`${name}: coverage kind must be one of ${Object.keys(KINDS).join(', ')}`);
      continue;
    }
    if (entry.promise === 'unknown' && item.kind === 'explicit') problems.push(`${name}: a scenario cannot assert an unknown promise; settle the promise first`);
    if (!filled(item.test) || !kind.where(item.test)) {
      problems.push(`${name}: ${item.kind} coverage must point at ${kind.place}, got ${JSON.stringify(item.test)}`);
      continue;
    }
    const text = readText(item.test);
    if (text === undefined) {
      problems.push(`${name}: ${item.test} does not exist`);
      continue;
    }
    if (item.case !== undefined && (!filled(item.case) || !text.includes(item.case))) problems.push(`${name}: ${item.test} has no case ${JSON.stringify(item.case)}`);
    const explicit = item.kind === 'explicit';
    const namedTest = filled(item.case) && (item.kind === 'kap' || item.kind === 'engine');
    if (!explicit && !(expectsBreak && namedTest)) continue;
    if (!parsed.has(item.test)) parsed.set(item.test, declarations(item.test, text));
    const { calls, error } = parsed.get(item.test);
    if (error) {
      problems.push(`${name}: cannot check cache declarations in ${item.test}: ${error}`);
      continue;
    }
    if (explicit && entry.promise === 'keeps' && calls.length) problems.push(`${name}: ${item.test} declares a cache break, but the promise is keeps`);
    if (!expectsBreak) continue;
    const matching = calls.filter((call) =>
      call.reason === entry.break.reason && (explicit ? call.scenario : call.title === item.case),
    );
    if (explicit && matching.length === 0) {
      problems.push(`${name}: ${item.test} must declare the break with model.expectCacheBreak(${JSON.stringify(entry.break.reason)}, …)`);
    } else if (matching.some((call) => call.at !== entry.break.at)) {
      problems.push(`${name}: ${item.test} must declare ${JSON.stringify(entry.break.reason)} at ${entry.break.at}`);
    } else if (matching.length) hasDeclaration = true;
  }
  if (expectsBreak && !hasDeclaration && !problems.length) {
    problems.push(`${name}: no listed case declares model.expectCacheBreak(${JSON.stringify(entry.break.reason)}, { at: '${entry.break.at}' })`);
  }
  return problems;
}

export function catalogProblems({ entries, scenarios, readText }) {
  const parsed = new Map();
  const problems = entries.flatMap((entry, index) => entryProblems(entry, index, readText, parsed));
  const ids = entries.map((entry) => entry?.id).filter(filled);
  for (const id of new Set(ids.filter((id, index) => ids.indexOf(id) !== index))) problems.push(`${id} is listed twice`);
  const covered = new Set(entries.flatMap((entry) => (Array.isArray(entry?.coverage) ? entry.coverage : [])).filter((item) => item?.kind === 'explicit').map((item) => item.test));
  for (const scenario of scenarios) {
    if (!covered.has(scenario)) problems.push(`${scenario} is a cache scenario, but no entry in ${CATALOG_FILE} lists it as explicit coverage`);
  }
  return problems;
}

function sourceFieldProblems(source, key, ids) {
  const problems = Object.keys(source ?? {})
    .filter((field) => !SOURCE_FIELDS.includes(field))
    .map((field) => `${key}: unknown field ${field}; a source takes ${SOURCE_FIELDS.join(', ')}`);
  if (!SOURCE_KINDS.includes(source?.kind)) problems.push(`${key}: kind must be one of ${SOURCE_KINDS.join(', ')}`);
  if (!filled(source?.name)) problems.push(`${key}: name must say which ${source?.kind ?? 'source'} it is`);
  if (source?.kind === 'rebuild' && !filled(source.file)) problems.push(`${key}: a rebuild needs the file of its call site`);
  if (source?.kind !== 'rebuild' && source?.file !== undefined) problems.push(`${key}: only a rebuild takes a file`);
  const entries = source?.entries ?? [];
  if (!Array.isArray(entries)) return [...problems, `${key}: entries must be a list of entry ids`];
  if (source?.affects === 'request') {
    if (entries.length === 0 && !filled(source.gap)) problems.push(`${key}: a source that can change the request needs the entries that cover what it changes, or a gap that says what no test covers yet`);
    for (const id of entries.filter((id) => !ids.has(id))) problems.push(`${key}: entry ${JSON.stringify(id)} does not exist`);
  } else if (source?.affects === 'nothing') {
    if (!filled(source.reason)) problems.push(`${key}: a source that cannot change the request needs a reason that says why`);
    if (entries.length > 0 || source.gap !== undefined) problems.push(`${key}: a source that cannot change the request takes no entries and no gap`);
  } else {
    problems.push(`${key}: affects must be one of ${EFFECTS.join(', ')}`);
  }
  return problems;
}

export function sourceProblems({ sources, entries, found }) {
  const ids = new Set(entries.map((entry) => entry?.id).filter(filled));
  const listed = new Set();
  const problems = [];
  sources.forEach((source, index) => {
    const key = filled(source?.kind) && filled(source?.name) ? sourceKey(source) : `source ${index + 1}`;
    problems.push(...sourceFieldProblems(source, key, ids));
    if (listed.has(key)) problems.push(`${key} is listed twice`);
    listed.add(key);
  });
  const present = new Set(found.map(sourceKey));
  for (const source of found.filter((candidate) => !listed.has(sourceKey(candidate)))) {
    problems.push(
      `${sourceKey(source)} (${source.where}) is not in sources; list it with affects: request and the entries that cover what it changes (or a gap), ` +
        'or with affects: nothing and the reason it cannot change what the product sends to the model service',
    );
  }
  for (const key of [...listed].filter((candidate) => !present.has(candidate) && !candidate.startsWith('source '))) {
    problems.push(`${key} is in sources, but the code no longer has it; remove it`);
  }
  return problems;
}

function cacheScenarios() {
  return readdirSync(join(ROOT, CACHE_SCENARIOS))
    .filter((name) => name.endsWith('.spec.ts'))
    .map((name) => `${CACHE_SCENARIOS}${name}`)
    .toSorted();
}

export function main(args) {
  if (args.length > 0) {
    process.stderr.write(`✗ e2e-cache-catalog: unsupported arguments ${args.join(' ')}\n`);
    return 2;
  }
  const { entries, sources, problems: readProblems } = readCatalog(readFileSync(join(ROOT, CATALOG_FILE), 'utf8'));
  const scenarios = cacheScenarios();
  const readText = (file) => (existsSync(join(ROOT, file)) ? readFileSync(join(ROOT, file), 'utf8') : undefined);
  const { found, problems: codeProblems } = findSources(trackedFiles(ROOT, isProductCode), readText);
  const problems = [...readProblems, ...catalogProblems({ entries, scenarios, readText }), ...codeProblems, ...sourceProblems({ sources, entries, found })];
  if (problems.length > 0) {
    process.stderr.write(
      [
        `✗ e2e-cache-catalog: ${problems.length} problem(s) in ${CATALOG_FILE}`,
        '  Why: the catalog is the list of everything that may change what the product sends to the model service, and its sources list is the code that can make such a change. ' +
          'An entry without a test, a cache scenario that is not listed, or a source nobody has classified is a hole nobody sees.',
        ...problems.map((problem) => `  - ${problem}`),
      ].join('\n') + '\n',
    );
    return 1;
  }
  const gaps = entries.filter((entry) => filled(entry.gap)).length;
  const changing = sources.filter((source) => source.affects === 'request');
  const sourceGaps = changing.filter((source) => filled(source.gap)).length;
  process.stdout.write(
    `✓ e2e-cache-catalog: ${entries.length} entries, ${scenarios.length} cache scenarios listed, ${gaps} entries with a recorded gap; ` +
      `${sources.length} sources, ${changing.length} of them can change the request (${sourceGaps} with a recorded gap)\n`,
  );
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  process.exitCode = main(process.argv.slice(2));
}
