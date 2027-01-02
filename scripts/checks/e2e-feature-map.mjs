#!/usr/bin/env node

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { COMMAND_TABLES, CONFIG_MANIFEST, configSources, isProductCode, masked, tableElements, tableNames } from './e2e-cache-sources.mjs';
import { trackedFiles } from './ratchet.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
export const MAP_DIR = 'tests/e2e/feature-map';
export const FEATURE_DIR = `${MAP_DIR}/features`;
export const SCENARIO_INDEX = `${MAP_DIR}/scenarios.json`;
export const JOURNEY_FILE = `${MAP_DIR}/journeys.json`;
export const CAPABILITY_FILE = `${MAP_DIR}/capabilities.json`;
export const SCENARIO_DIR = 'tests/e2e/scenarios';
export const PLAYWRIGHT_CONFIG = 'tests/e2e/playwright.config.ts';
export const VERBS_FILE = 'tests/e2e/support/verbs.ts';
export const RECORD_SETUP_FILE = 'tests/e2e/support/scenario.ts';
export const RECORD_FILE = 'tests/e2e/support/run-record.ts';
export const LANES_FILE = 'packages/testkit/src/model/lanes.ts';
export const GENERIC_VERBS = new Set(['send', 'submit', 'waitIdle', 'expectReply', 'expectTranscript', 'expectTool', 'expectAbsent', 'expectNotice', 'expectError']);
export const SURFACES = ['tui', 'desktop', 'web', 'acp', 'cli', 'kap'];
export const E2E_SURFACES = ['tui', 'desktop', 'web', 'acp'];
export const RISKS = ['P0', 'P1', 'P2'];
export const DIMENSIONS = ['old-session', 'restart', 'mid-turn-event', 'cancel-undo-compact', 'two-clients', 'windows-text', 'bad-config'];

const SLASH_KINDS = { BUILTIN_SLASH_COMMANDS: 'tui-command', SLASH_COMMANDS: 'app-command', ACP_BUILTIN_SLASH_COMMANDS: 'acp-command' };
const SETTINGS = { file: 'apps/desktop/src/renderer/lib/settingsTabs.ts', table: 'SETTINGS_TABS', groups: 'SETTINGS_NAV_GROUPS' };
const TOOLS = { file: 'packages/agent-core-v2/src/session/agentLifecycle/profile/profiles.ts', table: 'AGENT_TOOLS' };
const TOOL_SPREADS = new Map([['TOWER_MAIN_EXECUTION_TOOL_NAMES', 'flag:tower']]);
const SKILLS = { file: 'packages/agent-core-v2/src/features/skill/catalog/builtin/builtin.ts', table: 'BUILTIN_SKILLS' };
const ACP_SERVER = 'packages/acp-server/src/server.ts';
const ACP_CODE = /^packages\/acp-server\/src\//;
const ACP_CLIENT_CALL = /\bmethods\.client\.([\w.]+)/g;
const CLI_CODE = /^apps\/kimi-code\/src\//;
const CLI_COMMAND = /\.command\(\s*(?:(['"`])([^'"`]*)\1|([A-Za-z_$][\w$]*))\s*(,\s*\{[^}]*\})?/g;
const CLI_OPTION = /(?:\.option|\.requiredOption|new Option)\(\s*(['"`])([^'"`]*)\1/g;
const CLI_OPTION_END = /\.(?:option|requiredOption|addOption|command|action|argument|arguments)\(|;/;
const CLI_UNDER_HIDDEN = new Map([
  ['kill', 'kimi server kill: registerWebCommand in apps/kimi-code/src/cli/sub/web/index.ts adds it under the hidden server command'],
  ['--open', 'only the hidden kimi server command (defaultOpen: false) takes --open; kimi web and kimi rc take --no-open'],
]);
const SOURCE_SURFACES = {
  'tui-command': ['tui'],
  'app-command': ['desktop', 'web'],
  'settings-tab': ['desktop', 'web'],
  'acp-command': ['acp'],
  'acp-method': ['acp'],
  'acp-client': ['acp'],
  cli: ['cli'],
  kap: ['kap'],
  'kap-ws': ['kap'],
};
const KAP_CONTRACT = 'packages/kap-server/schema/contract.txt';
const FLAG_CODE = /^packages\/(agent-core-v2|kap-server)\/src\//;
const ACP_HANDLER = /\.on(?:Request|Notification)\(\s*(?:methods\.agent\.([\w.]+)|([A-Z][A-Z0-9_]*)\b)/g;
const KAP_OPERATION = /^(GET|HEAD|POST|PUT|PATCH|DELETE) (\S+): operation$/;
const KAP_WS_MESSAGE = /^ws client message ([a-z_]+): /;
const PLAYWRIGHT_PROJECT = /\{\s*name: '([\w-]+)'.*\bsurface: '(\w+)'/;
const FLAG_REGISTRATION = /\bregisterFlagDefinition\(\s*([A-Za-z_$][\w$]*)\s*\)/g;
const FLAG_ID_CONSTANT = /\bexport const ([A-Z][A-Z0-9_]*) = '([a-z0-9_]+)'/g;
const FEATURE_ID = /^(?:[A-Z]\d{2,3}|\d{2,3})$/;
const EVIDENCE_KINDS = ['tool', 'verb', 'setup', 'lane', 'request'];
const EVERY_SCENARIO = { lane: 'main', request: 'finished' };
const JOURNEY_ID = /^J\d+$/;
const CAPABILITY_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const FEATURE_FIELDS = ['id', 'feature', 'surfaces', 'risk', 'sources', 'tests', 'flag', 'blocked', 'lowerLayer', 'note'];
const SCENARIO_FIELDS = ['file', 'features'];
const JOURNEY_FIELDS = ['id', 'name', 'risk', 'surfaces', 'projects', 'golden', 'features', 'dimensions', 'note'];
const DIMENSION_FIELDS = ['dimension', 'scenarios', 'gap', 'notApplicable', 'lowerLayer'];
const STAGE_FIELDS = ['id', 'name'];
const CAPABILITY_FIELDS = ['id', 'name', 'stage', 'features'];
const USER_SURFACES = SURFACES.filter((surface) => surface !== 'kap');

const filled = (value) => typeof value === 'string' && value.trim() !== '';
const entry = (kind, name, where) => ({ key: `${kind}:${name}`, where });
const kindOf = (key) => key.slice(0, key.indexOf(':'));
const userFacing = (feature) => Array.isArray(feature?.surfaces) && feature.surfaces.some((surface) => USER_SURFACES.includes(surface));

export function codeEntries(files, readText) {
  const problems = [];
  const tools = readText(TOOLS.file);
  const entries = [
    ...slashEntries(readText, problems),
    ...namedEntries('settings-tab', SETTINGS, settingsTabNames(readText(SETTINGS.file)), problems),
    ...namedEntries('tool', TOOLS, toolNames(tools), problems),
    ...namedEntries('skill', SKILLS, identifiers(readText(SKILLS.file), SKILLS.table), problems),
    ...configSources(readText(CONFIG_MANIFEST), problems).map(({ name }) => entry('config', name, CONFIG_MANIFEST)),
    ...acpEntries(readText(ACP_SERVER), problems),
    ...acpClientEntries(files, readText, problems),
    ...kapEntries(readText(KAP_CONTRACT), problems),
    ...flagEntries(files, readText, problems),
  ];
  problems.push(...toolSpreadProblems(tools, new Set(entries.map((item) => item.key))));
  const cli = cliEntries(files, readText, problems);
  entries.push(...cli.entries);
  const verbs = verbSurfaces(readText(VERBS_FILE));
  if (verbs === undefined) problems.push(`cannot read VERBS and SURFACES in ${VERBS_FILE}`);
  else {
    for (const name of GENERIC_VERBS) {
      if (!verbs.has(name)) problems.push(`GENERIC_VERBS in scripts/checks/e2e-feature-map.mjs lists ${name}, which is not a verb in ${VERBS_FILE}; remove it`);
    }
  }
  return { entries, problems, cli: cli.names, verbs: verbs ?? new Map(), run: runEvidence(readText, problems) };
}

function runEvidence(readText, problems) {
  const setup = recordSetupKeys(readText(RECORD_SETUP_FILE));
  const lanes = tableElements(readText(LANES_FILE), 'BUILT_IN_LANES')?.map((element) => element.string);
  const states = /\bconst SETTLED\b[^=]*=\s*new Set\(\s*\[([^\]]*)\]/.exec(readText(RECORD_FILE) ?? '')?.[1];
  if (setup === undefined) problems.push(`cannot read the setup a run record keeps in ${RECORD_SETUP_FILE}`);
  if (lanes === undefined || lanes.length === 0 || lanes.includes(undefined)) problems.push(`cannot read BUILT_IN_LANES in ${LANES_FILE}`);
  if (states === undefined) problems.push(`cannot read the request states a run record keeps (SETTLED) in ${RECORD_FILE}`);
  return {
    setup: new Set(setup ?? []),
    lanes: new Set(lanes?.filter((lane) => lane !== undefined) ?? []),
    states: new Set(states === undefined ? [] : quotedNames(states)),
  };
}

function slashEntries(readText, problems) {
  return COMMAND_TABLES.filter(({ table }) => SLASH_KINDS[table] !== undefined).flatMap((source) =>
    namedEntries(SLASH_KINDS[source.table], source, tableNames(readText(source.file), source.table), problems),
  );
}

function settingsTabNames(text) {
  const direct = tableNames(text, SETTINGS.table, 'id');
  if (direct !== undefined) return direct;
  const groups = tableElements(text, SETTINGS.groups);
  if (groups === undefined || groups.length === 0) return undefined;
  const names = [];
  for (const group of groups) {
    const itemsAt = group.raw.indexOf('items:');
    const openAt = itemsAt === -1 ? -1 : group.raw.indexOf('[', itemsAt);
    if (openAt === -1) return undefined;
    const items = tableElements(`const items = ${group.raw.slice(openAt)}`, 'items');
    if (items === undefined) return undefined;
    for (const item of items) {
      if (item.property('kind') !== 'tab') continue;
      names.push(item.property('id'));
    }
  }
  return names;
}

function namedEntries(kind, { file, table }, names, problems) {
  if (names === undefined || names.length === 0 || names.includes(undefined)) {
    problems.push(`cannot read ${table} in ${file}`);
    return [];
  }
  return names.map((name) => entry(kind, name, file));
}

function toolNames(text) {
  const elements = tableElements(text, TOOLS.table)?.filter((element) => !element.raw.startsWith('...'));
  return elements?.map((element) => element.string).filter((name) => name === undefined || !name.includes('*'));
}

function toolSpreadProblems(text, keys) {
  const spreads = (tableElements(text, TOOLS.table) ?? []).filter((element) => element.raw.startsWith('...')).map((element) => element.raw.slice(3).trim());
  return spreads.flatMap((name) => {
    const standIn = TOOL_SPREADS.get(name);
    if (standIn === undefined) {
      return [
        `${TOOLS.table} in ${TOOLS.file} spreads ${name}, which this check cannot read: give its tools a feature in ${FEATURE_DIR}, then add ${name} to TOOL_SPREADS in scripts/checks/e2e-feature-map.mjs with the entry point whose feature covers them`,
      ];
    }
    return keys.has(standIn) ? [] : [`TOOL_SPREADS lets ${name} in ${TOOLS.table} stand for ${standIn}, which is no longer an entry point in the code`];
  });
}

function identifiers(text, table) {
  return tableElements(text, table)?.map((element) => element.identifier);
}

function acpEntries(text, problems) {
  const names = text === undefined ? [] : [...masked(text).matchAll(ACP_HANDLER)].map(([, method, constant]) => method ?? stringConstant(text, constant));
  if (names.length === 0 || names.includes(undefined)) problems.push(`cannot read the ACP methods registered in ${ACP_SERVER}`);
  return [...new Set(names.filter((name) => name !== undefined))].map((name) => entry('acp-method', name, ACP_SERVER));
}

function acpClientEntries(files, readText, problems) {
  const found = new Map();
  for (const file of files.filter((path) => ACP_CODE.test(path) && isProductCode(path))) {
    const text = readText(file);
    if (text === undefined) continue;
    for (const [, name] of masked(text).matchAll(ACP_CLIENT_CALL)) if (!found.has(name)) found.set(name, file);
  }
  if (found.size === 0) problems.push('cannot find any methods.client call in packages/acp-server/src');
  return [...found].map(([name, file]) => entry('acp-client', name, file));
}

function cliEntries(files, readText, problems) {
  const names = new Set();
  const visible = new Map();
  for (const file of files.filter((path) => CLI_CODE.test(path) && isProductCode(path))) {
    const text = readText(file);
    if (text === undefined || !/['"]commander['"]/.test(text)) continue;
    const mask = masked(text);
    const commands = [...mask.matchAll(CLI_COMMAND)].map((match) => {
      const name = match[1] === undefined ? undefined : text.slice(match.index, match.index + match[0].length).match(/(['"`])([^'"`]*)\1/)?.[2].split(' ')[0];
      const hidden = /\bhidden\s*:\s*true\b/.test(match[4] ?? '') || (name ?? '').startsWith('__');
      if (name === undefined && !hidden) problems.push(`cannot read the name of the CLI command ${match[3]} in ${file}`);
      if (name !== undefined) names.add(name);
      if (name !== undefined && !hidden && !visible.has(name)) visible.set(name, { file, aliases: [name] });
      return { index: match.index, hidden };
    });
    for (const match of mask.matchAll(CLI_OPTION)) {
      const flags = text.slice(match.index, match.index + match[0].length).match(/(['"`])([^'"`]*)\1/)?.[2] ?? '';
      const aliases = flags.match(/--[a-z0-9][\w-]*/gi) ?? [];
      if (aliases.length === 0) continue;
      aliases.forEach((alias) => names.add(alias));
      const owner = commands.filter((command) => command.index < match.index && !mask.slice(command.index, match.index).includes(';')).at(-1);
      const rest = mask.slice(match.index + match[0].length);
      const chained = rest.slice(0, rest.search(CLI_OPTION_END) === -1 ? rest.length : rest.search(CLI_OPTION_END));
      if (owner?.hidden || chained.includes('.hideHelp()')) continue;
      const key = aliases.at(-1);
      if (!visible.has(key)) visible.set(key, { file, aliases });
    }
    if (/\.version\(/.test(mask)) {
      names.add('--version');
      if (!visible.has('--version')) visible.set('--version', { file, aliases: ['--version'] });
    }
  }
  if (visible.size === 0) problems.push('cannot find any commander command or option in apps/kimi-code/src');
  for (const name of CLI_UNDER_HIDDEN.keys()) {
    if (!names.has(name)) problems.push(`CLI_UNDER_HIDDEN in scripts/checks/e2e-feature-map.mjs lists ${name}, which the CLI no longer defines; remove it`);
    visible.delete(name);
  }
  return { names, entries: [...visible].map(([key, { file, aliases }]) => ({ ...entry('cli', key, file), aliases })) };
}

export function verbSurfaces(text) {
  if (text === undefined) return undefined;
  const mask = masked(text);
  const start = /\bexport const VERBS\s*=\s*\{/.exec(mask);
  const everywhere = /\bexport const SURFACES\s*=\s*\[([^\]]*)\]/.exec(text);
  if (start === null || everywhere === null) return undefined;
  const literal = literalKeys(text, mask, start.index + start[0].length - 1);
  return literal === undefined ? undefined : verbMap(text, mask, literal.keys, literal.end, quotedNames(everywhere[1]));
}

export function recordSetupKeys(text) {
  if (text === undefined) return undefined;
  const mask = masked(text);
  const start = /\bsetup:\s*\{/.exec(mask);
  return start === null ? undefined : literalKeys(text, mask, start.index + start[0].length - 1)?.keys.map((key) => key.name);
}

function literalKeys(text, mask, open) {
  const keys = [];
  let depth = 0;
  let expectKey = true;
  for (let index = open; index < mask.length; index += 1) {
    const char = mask[index];
    if ('{[('.includes(char)) {
      depth += 1;
      continue;
    }
    if ('}])'.includes(char)) {
      depth -= 1;
      if (depth === 0) return { keys, end: index };
      continue;
    }
    if (depth !== 1) continue;
    if (char === ',') {
      expectKey = true;
      continue;
    }
    if (!expectKey || /\s/.test(char)) continue;
    const key = /^([A-Za-z_$][\w$]*)\s*:/.exec(mask.slice(index)) ?? /^(['"])([^'"]+)\1\s*:/.exec(text.slice(index));
    if (key === null) return undefined;
    keys.push({ name: key[2] ?? key[1], index });
    expectKey = false;
  }
  return undefined;
}

function verbMap(text, mask, keys, end, everywhere) {
  return new Map(
    keys.map(({ name, index }, position) => {
      const until = keys[position + 1]?.index ?? end;
      const on = /\bon\s*:\s*/.exec(mask.slice(index, until));
      const value = on === null ? '' : text.slice(index + on.index + on[0].length, until);
      if (/^SURFACES\b/.test(value)) return [name, everywhere];
      return [name, value.startsWith('[') ? quotedNames(value.slice(0, value.indexOf(']'))) : undefined];
    }),
  );
}

function quotedNames(list) {
  return [...list.matchAll(/(['"])([^'"]+)\1/g)].map((match) => match[2]);
}

function stringConstant(text, name) {
  return new RegExp(`\\bconst ${name} = '([^'\\\\]+)'`).exec(text)?.[1];
}

function kapEntries(text, problems) {
  const lines = text?.split(/\r?\n/) ?? [];
  const operations = lines.map((line) => KAP_OPERATION.exec(line)).filter((match) => match !== null);
  const messages = new Set(lines.map((line) => KAP_WS_MESSAGE.exec(line)?.[1]).filter((name) => name !== undefined));
  if (operations.length === 0) problems.push(`cannot read the KAP operations in ${KAP_CONTRACT}`);
  return [
    ...operations.map(([, method, path]) => entry('kap', `${method} ${path}`, KAP_CONTRACT)),
    ...[...messages].map((name) => entry('kap-ws', name, KAP_CONTRACT)),
  ];
}

function flagEntries(files, readText, problems) {
  const texts = files
    .filter((file) => FLAG_CODE.test(file) && isProductCode(file))
    .map((file) => [file, readText(file)])
    .filter(([, text]) => text !== undefined);
  const constants = new Map(texts.flatMap(([, text]) => [...text.matchAll(FLAG_ID_CONSTANT)].map((match) => [match[1], match[2]])));
  const found = [];
  for (const [file, text] of texts.filter(([, text]) => text.includes('registerFlagDefinition('))) {
    for (const [, name] of masked(text).matchAll(FLAG_REGISTRATION)) {
      const id = flagId(text, name, constants);
      if (id === undefined) problems.push(`cannot read the id of the experimental flag ${name} in ${file}`);
      else found.push(entry('flag', id, file));
    }
  }
  if (found.length === 0) problems.push('cannot find any registerFlagDefinition call in packages/agent-core-v2/src or packages/kap-server/src');
  return found;
}

function flagId(text, name, constants) {
  const body = new RegExp(`\\bconst ${name}\\b[^=]*=\\s*\\{([\\s\\S]*?)\\n\\};`).exec(text)?.[1];
  const id = body === undefined ? null : /\bid:\s*(?:'([a-z0-9_]+)'|([A-Z][A-Z0-9_]*))/.exec(body);
  if (id === null) return undefined;
  return id[1] ?? constants.get(id[2]);
}

export function readMap(featureFiles, readText) {
  const problems = [];
  const documents = [];
  const read = (file, lists) => {
    const text = readText(file);
    const document = parsed(text, file, problems);
    if (document === undefined) return lists.map(() => []);
    const missing = lists.filter((list) => !Array.isArray(document[list]));
    if (missing.length > 0) {
      problems.push(...missing.map((list) => `${file} must be an object with a "${list}" list`));
      return lists.map(() => []);
    }
    documents.push({ file, text, document });
    return lists.map((list) => document[list]);
  };
  const features = featureFiles.flatMap((file) => read(file, ['features'])[0].map((feature) => ({ file, feature })));
  const [scenarios] = read(SCENARIO_INDEX, ['scenarios']);
  const [journeys] = read(JOURNEY_FILE, ['journeys']);
  const [stages, capabilities] = read(CAPABILITY_FILE, ['stages', 'capabilities']);
  return { features, scenarios, journeys, stages, capabilities, documents, problems };
}

export function mapLayout(file, document) {
  if (file === JOURNEY_FILE) return `${JSON.stringify(document, null, 2)}\n`;
  if (file === CAPABILITY_FILE) return `{\n${listLayout('stages', document.stages, STAGE_FIELDS)},\n${listLayout('capabilities', document.capabilities, CAPABILITY_FIELDS)}\n}\n`;
  const [list, fields] = file === SCENARIO_INDEX ? ['scenarios', SCENARIO_FIELDS] : ['features', FEATURE_FIELDS];
  return `{\n${listLayout(list, document[list], fields)}\n}\n`;
}

function listLayout(list, items, fields) {
  const rows = items.map((item) => `    ${inlineObject(item, fields)}`);
  return rows.length === 0 ? `  "${list}": []` : `  "${list}": [\n${rows.join(',\n')}\n  ]`;
}

function inlineObject(value, fields) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return JSON.stringify(value);
  const keys = [...fields.filter((field) => field in value), ...Object.keys(value).filter((field) => !fields.includes(field))];
  return `{${keys.map((key) => `${JSON.stringify(key)}: ${inlineValue(value[key])}`).join(', ')}}`;
}

function inlineValue(value) {
  return Array.isArray(value) ? `[${value.map((item) => JSON.stringify(item)).join(', ')}]` : JSON.stringify(value);
}

export function layoutProblems(documents) {
  return documents
    .filter(({ file, text, document }) => text !== mapLayout(file, document))
    .map(({ file }) => `${file} is not in the map's layout (one entry per line): run node scripts/checks/e2e-feature-map.mjs --write`);
}

function parsed(text, file, problems) {
  if (text === undefined) {
    problems.push(`${file} is missing`);
    return undefined;
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    problems.push(`${file} is not valid JSON: ${error.message}`);
    return undefined;
  }
}

export function playwrightProjects(text) {
  if (text === undefined) return undefined;
  const projects = text.split('\n').map((line) => PLAYWRIGHT_PROJECT.exec(line)).filter((match) => match !== null);
  return projects.length === 0 ? undefined : new Map(projects.map(([, name, surface]) => [name, surface]));
}

export function mapProblems({ map, entries, cli = new Set(), verbs = new Map(), run = { setup: new Set(), lanes: new Set(), states: new Set() }, specs, exists, projects }) {
  const known = new Map(entries.map((item) => [item.key, item]));
  const kinds = new Set([...entries.map((item) => kindOf(item.key)), 'cli', 'verb', 'setup', 'lane', 'request']);
  const configSections = new Set(entries.filter((item) => kindOf(item.key) === 'config').map((item) => item.key.slice('config:'.length)));
  const flags = new Set(entries.filter((item) => kindOf(item.key) === 'flag').map((item) => item.key.slice('flag:'.length)));
  const problems = [];
  const ids = new Set();
  const claimed = new Set();
  const claimedVerbs = new Set();
  for (const { file, feature } of map.features) {
    const name = filled(feature?.id) ? feature.id : `a feature in ${file}`;
    problems.push(...unknownFields(feature, FEATURE_FIELDS, name));
    if (!filled(feature?.id) || !FEATURE_ID.test(feature.id)) problems.push(`${name}: id must be digits, or one capital letter and digits, like 07 or T08`);
    else if (ids.has(feature.id)) problems.push(`${feature.id} is used by more than one feature`);
    else ids.add(feature.id);
    if (!filled(feature?.feature)) problems.push(`${name}: feature must say what the user does or sees`);
    problems.push(...listProblems(feature?.surfaces, SURFACES, `${name}: surfaces`));
    if (!RISKS.includes(feature?.risk)) problems.push(`${name}: risk must be one of ${RISKS.join(', ')}`);
    for (const key of optionalList(feature?.sources, `${name}: sources`, problems)) {
      problems.push(...sourceProblems(key, feature, name, { known, kinds, cli, verbs, run, configSections, claimed, claimedVerbs }));
    }
    problems.push(...testProblems(feature?.tests, name, exists));
    if (feature?.flag !== undefined && !flags.has(feature.flag)) problems.push(`${name}: flag ${feature.flag} is not a registered experimental flag`);
    for (const field of ['blocked', 'lowerLayer', 'note']) {
      if (feature?.[field] !== undefined && !filled(feature[field])) problems.push(`${name}: ${field} must be a non-empty string when present`);
    }
    if (feature?.lowerLayer !== undefined) problems.push(...lowerLayerProblems(feature, name, scenarioFeatures(map.scenarios)));
  }
  for (const item of entries) {
    if (!(item.aliases?.map((alias) => `cli:${alias}`) ?? [item.key]).some((key) => claimed.has(key))) {
      problems.push(`${item.key} (from ${item.where}) has no feature in ${FEATURE_DIR}: add one with "sources": ["${item.key}"], and leave "tests" empty if nothing tests it yet`);
    }
  }
  for (const verb of verbs.keys()) {
    if (!claimedVerbs.has(verb) && !GENERIC_VERBS.has(verb)) {
      problems.push(
        `verb ${verb} in ${VERBS_FILE} is in no feature's sources: add verb:${verb} to the feature it exercises, or add it to GENERIC_VERBS in scripts/checks/e2e-feature-map.mjs if scenarios of every kind use it to send or check`,
      );
    }
  }
  problems.push(
    ...indexProblems(map.scenarios, specs, ids),
    ...journeyProblems(map.journeys, map.scenarios, ids, projects, exists),
    ...capabilityProblems(map.stages, map.capabilities, map.features),
  );
  return problems;
}

function sourceProblems(key, feature, name, { known, kinds, cli, verbs, run, configSections, claimed, claimedVerbs }) {
  const kind = kindOf(key);
  const value = key.slice(kind.length + 1);
  const problems = [];
  if (kind === 'cli') {
    const tokens = value.split(' ').filter(Boolean);
    tokens.forEach((token) => claimed.add(`cli:${token}`));
    const missing = tokens.filter((token) => !cli.has(token));
    if (tokens.length === 0) problems.push(`${name}: source ${key} must name a CLI command or option`);
    else if (missing.length > 0) problems.push(`${name}: source ${key} names ${missing.join(', ')}, which the CLI in apps/kimi-code/src no longer defines; remove it or correct its name`);
  } else if (kind === 'verb') {
    claimedVerbs.add(value);
    const on = verbs.get(value);
    const reach = Array.isArray(feature?.surfaces) ? feature.surfaces.flatMap((surface) => (surface === 'cli' ? ['tui', 'print'] : [surface])) : [];
    if (!verbs.has(value)) problems.push(`${name}: source ${key} is not a verb in ${VERBS_FILE}; verb sources name the E2E verbs that exercise the feature`);
    else if (GENERIC_VERBS.has(value)) problems.push(`${name}: source ${key} is a generic verb that scenarios of every kind use, so it cannot tell whether a scenario exercises this feature; name a verb specific to it`);
    else if (on === undefined) problems.push(`${name}: cannot read the surfaces of the verb ${value} in ${VERBS_FILE}; its on must be SURFACES or a list of surface names`);
    else if (reach.length > 0 && !on.some((surface) => reach.includes(surface))) {
      problems.push(`${name}: source ${key} names a verb that runs on ${on.join(', ')}, but surfaces lists ${feature.surfaces.join(', ')}; name a verb that runs on one of them (cli features run on tui and print in E2E)`);
    }
  } else if (kind === 'setup') {
    problems.push(...setupProblems(key, value, name, run.setup, configSections));
  } else if (kind === 'lane' || kind === 'request') {
    const allowed = kind === 'lane' ? run.lanes : run.states;
    const where = kind === 'lane' ? `the model lanes in ${LANES_FILE}` : `the request states a run record keeps in ${RECORD_FILE}`;
    if (!allowed.has(value)) problems.push(`${name}: source ${key} is not one of ${where}: ${[...allowed].join(', ')}`);
    else if (EVERY_SCENARIO[kind] === value) problems.push(`${name}: source ${key} holds for every scenario, so it cannot tell whether a scenario exercises this feature`);
  } else {
    claimed.add(key);
    if (!kinds.has(kind)) problems.push(`${name}: source ${key} is not one of ${[...kinds].join(', ')}`);
    else if (!known.has(key)) problems.push(`${name}: source ${key} is no longer in the code; remove it or correct its name`);
  }
  const surfaces = SOURCE_SURFACES[kind];
  if (surfaces !== undefined && Array.isArray(feature?.surfaces) && !surfaces.some((surface) => feature.surfaces.includes(surface))) {
    problems.push(`${name}: source ${key} is an entry point of ${surfaces.join(' or ')}, but surfaces lists ${feature.surfaces.join(', ')}`);
  }
  return problems;
}

function setupProblems(key, value, name, options, configSections) {
  if (value.startsWith('config.')) {
    const section = value.slice('config.'.length);
    return configSections.has(section) ? [] : [`${name}: source ${key} names ${section}, which is not a config section in ${CONFIG_MANIFEST}`];
  }
  if (options.has(value)) return [];
  return [`${name}: source ${key} is not a scenario option a run record keeps (${[...options].join(', ')}); use config.<section> for a config section the scenario writes`];
}

function testProblems(tests, where, exists) {
  const problems = [];
  for (const test of optionalList(tests, `${where}: tests`, problems)) {
    if (test.startsWith('tests/e2e/')) problems.push(`${where}: tests lists ${test}; E2E scenarios are linked to features in ${SCENARIO_INDEX}`);
    else if (!exists(test)) problems.push(`${where}: tests lists ${test}, which does not exist`);
  }
  return problems;
}

function scenarioFeatures(scenarios) {
  return new Set(scenarios.flatMap((scenario) => (Array.isArray(scenario?.features) ? scenario.features : [])));
}

function lowerLayerProblems(feature, name, indexed) {
  const problems = [];
  if (!Array.isArray(feature.tests) || feature.tests.length === 0) problems.push(`${name}: lowerLayer says the lower layer is enough, so tests must list the lower-layer tests that guard it`);
  if (feature.blocked !== undefined) problems.push(`${name}: has both blocked and lowerLayer; blocked means E2E cannot build it, lowerLayer means E2E is not the right layer, so keep the one that holds`);
  if (indexed.has(feature.id)) problems.push(`${name}: has lowerLayer, but a scenario in ${SCENARIO_INDEX} covers it; drop lowerLayer`);
  return problems;
}

function indexProblems(scenarios, specs, ids) {
  const problems = [];
  const listed = new Set();
  for (const scenario of scenarios) {
    const name = filled(scenario?.file) ? scenario.file : 'a scenario';
    problems.push(...unknownFields(scenario, SCENARIO_FIELDS, `${SCENARIO_INDEX}: ${name}`));
    if (!filled(scenario?.file)) problems.push(`${SCENARIO_INDEX}: every scenario needs a file`);
    else if (listed.has(scenario.file)) problems.push(`${SCENARIO_INDEX} lists ${scenario.file} more than once`);
    else if (!specs.includes(scenario.file)) problems.push(`${SCENARIO_INDEX} lists ${scenario.file}, but ${SCENARIO_DIR}/${scenario.file} does not exist`);
    if (filled(scenario?.file)) listed.add(scenario.file);
    if (!Array.isArray(scenario?.features) || scenario.features.length === 0) problems.push(`${SCENARIO_INDEX}: ${name} must list the features it covers`);
    else problems.push(...referenceProblems(scenario.features, ids, `${SCENARIO_INDEX}: ${name}`));
  }
  for (const spec of specs) {
    if (!listed.has(spec)) problems.push(`${SCENARIO_DIR}/${spec} is not in ${SCENARIO_INDEX}: add it with the ids of the features it covers`);
  }
  return problems;
}

function journeyProblems(journeys, scenarios, ids, projects, exists) {
  const indexed = new Set(scenarios.map((scenario) => scenario?.file));
  const problems = [];
  const seen = new Set();
  for (const journey of journeys) {
    const name = filled(journey?.id) ? journey.id : 'a journey';
    problems.push(...unknownFields(journey, JOURNEY_FIELDS, `${JOURNEY_FILE}: ${name}`));
    if (!filled(journey?.id) || !JOURNEY_ID.test(journey.id)) problems.push(`${JOURNEY_FILE}: ${name}: id must be J and a number`);
    else if (seen.has(journey.id)) problems.push(`${JOURNEY_FILE}: ${journey.id} is used more than once`);
    else seen.add(journey.id);
    if (!filled(journey?.name)) problems.push(`${JOURNEY_FILE}: ${name}: name must say what the user goes through`);
    if (!RISKS.includes(journey?.risk)) problems.push(`${JOURNEY_FILE}: ${name}: risk must be one of ${RISKS.join(', ')}`);
    problems.push(...listProblems(journey?.surfaces, E2E_SURFACES, `${JOURNEY_FILE}: ${name}: surfaces`));
    for (const file of optionalList(journey?.golden, `${JOURNEY_FILE}: ${name}: golden`, problems)) {
      if (!indexed.has(file)) problems.push(`${JOURNEY_FILE}: ${name}: golden scenario ${file} is not in ${SCENARIO_INDEX}`);
    }
    if (!Array.isArray(journey?.features) || journey.features.length === 0) problems.push(`${JOURNEY_FILE}: ${name}: features must list the features the journey goes through`);
    else problems.push(...referenceProblems(journey.features, ids, `${JOURNEY_FILE}: ${name}`));
    problems.push(...dimensionProblems(journey?.dimensions, indexed, `${JOURNEY_FILE}: ${name}`, journey?.risk === 'P0', exists));
    problems.push(...projectProblems(journey, projects, `${JOURNEY_FILE}: ${name}`));
    if (journey?.note !== undefined && !filled(journey.note)) problems.push(`${JOURNEY_FILE}: ${name}: note must be a non-empty string when present`);
  }
  return problems;
}

function projectProblems(journey, projects, where) {
  if (journey?.projects === undefined) return [];
  if (journey.projects === null || typeof journey.projects !== 'object' || Array.isArray(journey.projects)) return [`${where}: projects must map a surface to the Playwright project whose results its cells read`];
  if (projects === undefined) return [`${where}: cannot read the Playwright projects in ${PLAYWRIGHT_CONFIG}`];
  return Object.entries(journey.projects).flatMap(([surface, project]) => {
    if (!Array.isArray(journey.surfaces) || !journey.surfaces.includes(surface)) return [`${where}: projects names ${surface}, which is not one of the journey's surfaces`];
    if (projects.get(project) !== surface) return [`${where}: projects maps ${surface} to ${project}, which is not a Playwright project on that surface in ${PLAYWRIGHT_CONFIG}`];
    return [];
  });
}

function dimensionProblems(dimensions, indexed, where, everyDimension, exists) {
  if (dimensions !== undefined && !Array.isArray(dimensions)) return [`${where}: dimensions must be a list`];
  const problems = [];
  const seen = new Set();
  for (const item of dimensions ?? []) {
    problems.push(...unknownFields(item, DIMENSION_FIELDS, `${where}: a dimension`));
    if (!DIMENSIONS.includes(item?.dimension)) problems.push(`${where}: dimension must be one of ${DIMENSIONS.join(', ')}`);
    else if (seen.has(item.dimension)) problems.push(`${where}: dimension ${item.dimension} is listed more than once`);
    else seen.add(item.dimension);
    const scenarios = Array.isArray(item?.scenarios) ? item.scenarios : [];
    const lowerLayer = item?.lowerLayer;
    const answers = [scenarios.length > 0, item?.gap !== undefined, item?.notApplicable !== undefined, lowerLayer !== undefined].filter(Boolean).length;
    if (answers > 1) problems.push(`${where}: dimension ${item?.dimension} must use only one of scenarios, gap, notApplicable and lowerLayer`);
    else if (scenarios.length === 0 && !filled(item?.gap) && !filled(item?.notApplicable) && lowerLayer === undefined) {
      problems.push(`${where}: dimension ${item?.dimension} needs scenarios, a gap, notApplicable, or lowerLayer`);
    }
    if (lowerLayer !== undefined) {
      const lowerWhere = `${where}: dimension ${item?.dimension} lowerLayer`;
      problems.push(...unknownFields(lowerLayer, ['reason', 'tests'], lowerWhere));
      if (!filled(lowerLayer?.reason)) problems.push(`${lowerWhere} must explain why the lower layer is enough`);
      if (!Array.isArray(lowerLayer?.tests) || lowerLayer.tests.length === 0) problems.push(`${lowerWhere} must list its tests`);
      else problems.push(...testProblems(lowerLayer.tests, lowerWhere, exists));
    }
    for (const file of scenarios) {
      if (!indexed.has(file)) problems.push(`${where}: dimension ${item.dimension} names ${file}, which is not in ${SCENARIO_INDEX}`);
    }
  }
  const missing = DIMENSIONS.filter((dimension) => !seen.has(dimension));
  if (everyDimension && missing.length > 0) problems.push(`${where}: a P0 journey lists every dimension; add ${missing.join(', ')} with scenarios, a gap, notApplicable or lowerLayer`);
  return problems;
}

function capabilityProblems(stages, capabilities, features) {
  const { problems, stageIds } = stageProblems(stages);
  const byId = new Map(features.map(({ feature }) => [feature?.id, feature]));
  const owners = new Map();
  const seen = new Set();
  const staged = new Set();
  for (const capability of capabilities) {
    const name = filled(capability?.id) ? capability.id : 'a capability';
    const where = `${CAPABILITY_FILE}: ${name}`;
    problems.push(...unknownFields(capability, CAPABILITY_FIELDS, where));
    if (!filled(capability?.id) || !CAPABILITY_ID.test(capability.id)) problems.push(`${where}: id must be lowercase words joined by hyphens, like switch-model`);
    else if (seen.has(capability.id)) problems.push(`${CAPABILITY_FILE}: capability ${capability.id} is listed more than once`);
    else seen.add(capability.id);
    if (!filled(capability?.name)) problems.push(`${where}: name must say what the user can do`);
    if (stageIds.has(capability?.stage)) staged.add(capability.stage);
    else problems.push(`${where}: stage ${capability?.stage} is not one of the stages in ${CAPABILITY_FILE}`);
    if (!Array.isArray(capability?.features) || capability.features.length === 0) {
      problems.push(`${where}: features must list the ids of the features that make up this capability`);
      continue;
    }
    for (const id of new Set(optionalList(capability.features, `${where}: features`, problems))) {
      const problem = memberProblem(id, byId.get(id), owners);
      if (problem === undefined) owners.set(id, name);
      else problems.push(`${where}: ${problem}`);
    }
  }
  for (const id of stageIds) {
    if (!staged.has(id)) problems.push(`${CAPABILITY_FILE}: stage ${id} has no capability`);
  }
  for (const { feature } of features) {
    if (filled(feature?.id) && userFacing(feature) && feature.flag === undefined && !owners.has(feature.id)) {
      problems.push(`${feature.id} (${feature.feature}) is in no capability: add its id to the capability in ${CAPABILITY_FILE} that it belongs to, or add a capability for it`);
    }
  }
  return problems;
}

function stageProblems(stages) {
  const problems = [];
  const stageIds = new Set();
  for (const stage of stages) {
    const name = filled(stage?.id) ? stage.id : 'a stage';
    const where = `${CAPABILITY_FILE}: stage ${name}`;
    problems.push(...unknownFields(stage, STAGE_FIELDS, where));
    if (!filled(stage?.id) || !CAPABILITY_ID.test(stage.id)) problems.push(`${where}: id must be lowercase words joined by hyphens, like first-run`);
    else if (stageIds.has(stage.id)) problems.push(`${CAPABILITY_FILE}: stage ${stage.id} is listed more than once`);
    else stageIds.add(stage.id);
    if (!filled(stage?.name)) problems.push(`${where}: name must say what part of using the product the stage covers`);
  }
  return { problems, stageIds };
}

function memberProblem(id, feature, owners) {
  if (feature === undefined) return `feature ${id} is not in ${FEATURE_DIR}`;
  if (!userFacing(feature)) return `feature ${id} is only reachable over KAP; capabilities group what users do in ${USER_SURFACES.join(', ')}`;
  if (feature.flag !== undefined) return `feature ${id} is behind the experimental flag ${feature.flag}; add it once the flag is removed`;
  if (owners.has(id)) return `feature ${id} is already in ${owners.get(id)}; a feature belongs to one capability`;
  return undefined;
}

function unknownFields(value, fields, where) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return [`${where} must be an object`];
  return Object.keys(value)
    .filter((field) => !fields.includes(field))
    .map((field) => `${where}: unknown field ${field} (allowed: ${fields.join(', ')})`);
}

function listProblems(values, allowed, where) {
  if (!Array.isArray(values) || values.length === 0) return [`${where} must be a non-empty list from ${allowed.join(', ')}`];
  return values.filter((value) => !allowed.includes(value)).map((value) => `${where}: ${value} is not one of ${allowed.join(', ')}`);
}

function optionalList(values, where, problems) {
  if (values === undefined) return [];
  if (!Array.isArray(values) || values.some((value) => !filled(value))) {
    problems.push(`${where} must be a list of non-empty strings`);
    return [];
  }
  if (new Set(values).size !== values.length) problems.push(`${where} lists the same value twice`);
  return values;
}

function referenceProblems(values, ids, where) {
  return values.filter((value) => !ids.has(value)).map((value) => `${where}: feature ${value} is not in ${FEATURE_DIR}`);
}

export function featureFiles(root) {
  const directory = join(root, FEATURE_DIR);
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((file) => file.endsWith('.json'))
    .toSorted()
    .map((file) => `${FEATURE_DIR}/${file}`);
}

export function scenarioSpecs(root) {
  return trackedFiles(root, (file) => file.startsWith(`${SCENARIO_DIR}/`) && file.endsWith('.spec.ts'), [SCENARIO_DIR])
    .map((file) => file.slice(SCENARIO_DIR.length + 1))
    .toSorted();
}

export function main(args) {
  const write = args.length === 1 && args[0] === '--write';
  if (args.length > 0 && !write) {
    process.stderr.write(`✗ e2e-feature-map: unsupported arguments ${args.join(' ')} (the only option is --write, which rewrites the map files in their layout)\n`);
    return 2;
  }
  const readText = (file) => (existsSync(join(ROOT, file)) ? readFileSync(join(ROOT, file), 'utf8') : undefined);
  const map = readMap(featureFiles(ROOT), readText);
  if (write) {
    for (const { file, document } of map.documents) writeFileSync(join(ROOT, file), mapLayout(file, document));
  }
  const code = codeEntries(trackedFiles(ROOT, isProductCode, ['packages/agent-core-v2/src', 'packages/kap-server/src', 'packages/acp-server/src', 'apps/kimi-code/src']), readText);
  const { entries } = code;
  const problems = [
    ...map.problems,
    ...code.problems,
    ...mapProblems({ map, entries, cli: code.cli, verbs: code.verbs, run: code.run, specs: scenarioSpecs(ROOT), exists: (file) => existsSync(join(ROOT, file)), projects: playwrightProjects(readText(PLAYWRIGHT_CONFIG)) }),
    ...(write ? [] : layoutProblems(map.documents)),
  ];
  if (problems.length > 0) {
    process.stderr.write(
      [
        `✗ e2e-feature-map: ${problems.length} problem(s) in ${MAP_DIR}`,
        '  Why: the feature map is the list of what the product lets users do, and the E2E coverage report counts against it. ' +
          'A slash command, setting, tool, KAP operation, ACP method or call to the editor, or CLI command or option that is missing from the map, ' +
          'a source on a surface its feature does not list, a scenario that is not indexed, or a feature that belongs to no capability is a hole the report cannot see. ' +
          'tool:, verb:, setup:, lane: and request: sources say what the run record of a scenario that exercises a feature shows (a tool call, an E2E verb, a scenario option, a model lane or a request state), ' +
          'so the dashboard can check scenario tags against each run; every E2E verb belongs to a feature unless it is generic.',
        ...problems.map((problem) => `  - ${problem}`),
      ].join('\n') + '\n',
    );
    return 1;
  }
  const risks = RISKS.map((risk) => `${risk} ${map.features.filter(({ feature }) => feature.risk === risk).length}`).join(', ');
  process.stdout.write(
    `✓ e2e-feature-map: ${map.features.length} features (${risks}), ${entries.length} entry points in the code, ` +
      `${map.features.filter(({ feature }) => feature.sources?.some((key) => EVIDENCE_KINDS.includes(kindOf(key)))).length} features the run records can check, ` +
      `${map.scenarios.length} scenarios indexed, ${map.journeys.length} journeys, ${map.capabilities.length} capabilities in ${map.stages.length} stages\n`,
  );
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  process.exitCode = main(process.argv.slice(2));
}
