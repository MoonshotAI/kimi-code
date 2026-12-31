#!/usr/bin/env node

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

import { parseSync } from 'oxc-parser';

import { extractImports, scriptBlocks } from './app-boundaries.mjs';
import { trackedFiles } from './ratchet.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const ENGINE_SRC = 'packages/agent-core-v2/src/';
const ENGINE_DIR = 'packages/agent-core-v2/';
const WIRE_V1X_DIR = `${ENGINE_SRC}wire/v1x/`;
const ENGINE_PKG = '@moonshot-ai/agent-core-v2';
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|vue)$/;
const SCAN_PREFIXES = ['apps/', 'packages/', 'tests/', 'scripts/'];
const SELF_FILES = new Set([
  'scripts/checks/check-wire-v1x-boundary.mjs',
  'scripts/checks/check-wire-v1x-boundary.test.mjs',
]);

const RETIRED_MODULE_PATHS = [
  'agent/loop/turnOps',
  'agent/contextMemory/contextEvents',
  'agent/replayBuilder',
  'agent/undo/turnUndo',
  'agent/undo/undoAnchor',
  'wire/v1x/messageCodec',
];

const RETIRED_1X_IDENTIFIERS = new Set([
  'TurnPrompt',
  'TurnSteer',
  'TurnCancel',
  'TurnEnded',
  'ToolsSettled',
  'ContextAppendLoopEvent',
  'ContextUndo',
  'turnKey',
]);

const DOMAIN_FOLD_TOKENS_FILE = `${ENGINE_SRC}agent/contextMemory/contextFoldEvents.ts`;
const DOMAIN_FOLD_RECORD_TYPES = new Set([
  'context.append_message',
  'context.clear',
  'context.apply_compaction',
  'context.append_loop_event',
  'context.undo',
]);

const WIRE_V1X_DIRECT_RUNTIME_LEAVES = new Set([
  `${ENGINE_SRC}agent/contextMemory/compactionHandoff.ts`,
  `${ENGINE_SRC}agent/contextMemory/loopEventFold.ts`,
  `${ENGINE_SRC}features/agentProfile/agent/profileReducer.ts`,
]);

const WIRE_V1X_EXTERNAL_RUNTIME_FILES = new Set([
  ...WIRE_V1X_DIRECT_RUNTIME_LEAVES,
  `${ENGINE_SRC}agent/contextMemory/compactionRetention.ts`,
  `${ENGINE_SRC}agent/contextMemory/hookParts.ts`,
  `${ENGINE_SRC}agent/contextMemory/vacuousContent.ts`,
  `${ENGINE_SRC}features/agentProfile/agent/errors.ts`,
  `${ENGINE_SRC}app/config/errors.ts`,
  `${ENGINE_SRC}features/compaction/contextRecovery.ts`,
  `${ENGINE_SRC}features/providerCatalog/catalog/errors.ts`,
  `${ENGINE_SRC}features/reminder/systemReminder.ts`,
  `${ENGINE_SRC}persistence/interface/storageErrors.ts`,
]);

const WIRE_V1X_FORBIDDEN_CLOSURE_PREFIXES = [
  `${ENGINE_SRC}app/event/`,
  `${ENGINE_SRC}_base/di/`,
  `${ENGINE_SRC}state/`,
  `${ENGINE_SRC}session/`,
];

function slashed(path) {
  return path.split(sep).join('/');
}

export function isCheckedFile(file) {
  return (
    SOURCE_FILE.test(file) &&
    !file.endsWith('.d.ts') &&
    !file.includes('node_modules/') &&
    !file.includes('/dist/') &&
    SCAN_PREFIXES.some((prefix) => file.startsWith(prefix)) &&
    !SELF_FILES.has(file)
  );
}

export function modulePathOf(fromFile, specifier) {
  if (specifier.startsWith('#/')) return specifier.slice(2);
  if (specifier.startsWith(`${ENGINE_PKG}/`)) return specifier.slice(ENGINE_PKG.length + 1);
  if (!specifier.startsWith('.') || !fromFile.startsWith(ENGINE_SRC)) return undefined;
  const joined = slashed(relative(join(ROOT, ENGINE_SRC), resolve(join(ROOT, dirname(fromFile)), specifier)));
  return joined.startsWith('../') || joined === '..' ? undefined : joined;
}

export function isRetiredModulePath(modulePath) {
  if (modulePath === undefined) return false;
  const bare = modulePath.replace(/\.(?:ts|tsx|js|mjs)$/, '').replace(/\/index$/, '');
  return RETIRED_MODULE_PATHS.some((retired) => bare === retired || bare.startsWith(`${retired}/`));
}

const OUTSIDE_PRECHECK_RE = /turnOps|contextEvents|replayBuilder|turnUndo|undoAnchor|messageCodec|\b(?:TurnPrompt|TurnSteer|TurnCancel|TurnEnded|ToolsSettled|ContextAppendLoopEvent|ContextUndo|turnKey)\b|static\s+override\s+readonly\s+type\s*=\s*'context\./;

export function scanOutsideSource(file, text, parse = parseSync) {
  if (!OUTSIDE_PRECHECK_RE.test(text)) return [];
  const findings = [];
  const localTypeDeclarations = new Set();
  const skipLocalTypes = !file.startsWith(ENGINE_DIR);
  const checkContextTokens = file !== DOMAIN_FOLD_TOKENS_FILE;
  const visit = (node, parent) => {
    if (node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child, parent);
      return;
    }
    if (
      (node.type === 'ImportDeclaration' || node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration' || node.type === 'ImportExpression') &&
      typeof node.source?.value === 'string'
    ) {
      const specifier = node.source.value;
      if (isRetiredModulePath(modulePathOf(file, specifier))) {
        findings.push(`${file}: forbidden 1.x wire deep import "${specifier}" (use #/wire/v1x/index or @moonshot-ai/agent-core-v2/wire/v1x)`);
      }
    }
    if (node.type === 'TSTypeAliasDeclaration' || node.type === 'TSInterfaceDeclaration') {
      if (node.id?.type === 'Identifier') localTypeDeclarations.add(node.id.name);
    }
    if (
      node.type === 'Property' &&
      node.computed !== true &&
      node.shorthand !== true &&
      node.key?.type === 'Identifier'
    ) {
      visit(node.value, node);
      return;
    }
    if (
      checkContextTokens &&
      node.type === 'PropertyDefinition' &&
      node.static === true &&
      node.key?.type === 'Identifier' &&
      node.key.name === 'type' &&
      node.value?.type === 'Literal' &&
      typeof node.value.value === 'string' &&
      DOMAIN_FOLD_RECORD_TYPES.has(node.value.value)
    ) {
      findings.push(`${file}: durable record token "${node.value.value}" may only be declared in ${DOMAIN_FOLD_TOKENS_FILE}`);
    }
    if (
      node.type === 'Identifier' &&
      RETIRED_1X_IDENTIFIERS.has(node.name) &&
      !(skipLocalTypes && localTypeDeclarations.has(node.name)) &&
      !(skipLocalTypes && (parent?.type === 'TSTypeAliasDeclaration' || parent?.type === 'TSInterfaceDeclaration') && parent.id === node)
    ) {
      const line = text.slice(0, node.start).split('\n').length;
      findings.push(`${file}:${line}: retired 1.x Event2 identifier "${node.name}"`);
    }
    for (const value of Object.values(node)) {
      if (value !== null && typeof value === 'object') visit(value, node);
    }
  };
  for (const [index, { code, lang }] of scriptBlocks(file, text).entries()) {
    const virtualFile = file.endsWith('.vue') ? `${file}#script-${index}.${lang}` : file;
    const { program, errors } = parse(virtualFile, code);
    if (errors.length > 0) throw new Error(`${virtualFile}: ${errors[0].message}`);
    visit(program, undefined);
  }
  return findings;
}

export function checkOutsideV1x(files, readText) {
  const findings = [];
  for (const file of files) {
    if (file.startsWith(WIRE_V1X_DIR)) continue;
    findings.push(...scanOutsideSource(file, readText(file)));
  }
  return findings;
}

export function resolveEngineFile(fromFile, specifier, fileExists) {
  const modulePath = modulePathOf(fromFile, specifier);
  if (modulePath === undefined) return undefined;
  const base = `${ENGINE_SRC}${modulePath}`;
  for (const candidate of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`]) {
    if (fileExists(candidate)) return candidate;
  }
  return undefined;
}

export function checkWireV1xLeaf({ files, readText, fileExists, resolveLocal = resolveEngineFile }) {
  const findings = [];
  const v1xFiles = files.filter((file) => file.startsWith(WIRE_V1X_DIR) && file.endsWith('.ts'));
  for (const file of v1xFiles) {
    for (const { specifier, typeOnly } of extractImports(file, readText(file))) {
      const modulePath = modulePathOf(file, specifier);
      if (modulePath === undefined) continue;
      const upper = /^(agent|features|session|state|app)\//.exec(modulePath)?.[1];
      if (upper === undefined) continue;
      if (upper === 'session' || upper === 'state' || upper === 'app') {
        findings.push(`${file}: wire/v1x must not import "${specifier}" (#/${upper}/ is an upper layer)`);
        continue;
      }
      if (typeOnly) continue;
      const target = resolveLocal(file, specifier, fileExists);
      if (target === undefined || !WIRE_V1X_DIRECT_RUNTIME_LEAVES.has(target)) {
        findings.push(`${file}: wire/v1x runtime import "${specifier}" is not a registered pure reducer leaf`);
      }
    }
  }

  const visited = new Set();
  const queue = v1xFiles.map((file) => ({ file, via: file }));
  while (queue.length > 0) {
    const { file, via } = queue.shift();
    if (visited.has(file)) continue;
    visited.add(file);
    if (file.startsWith(ENGINE_DIR)) {
      if (WIRE_V1X_FORBIDDEN_CLOSURE_PREFIXES.some((prefix) => file.startsWith(prefix))) {
        findings.push(`${via}: wire/v1x runtime closure reaches forbidden upper-layer module ${file}`);
        continue;
      }
      const relativeToSrc = file.slice(ENGINE_SRC.length);
      if (
        !relativeToSrc.startsWith('wire/') &&
        !relativeToSrc.startsWith('_base/') &&
        !WIRE_V1X_EXTERNAL_RUNTIME_FILES.has(file)
      ) {
        findings.push(`${via}: wire/v1x runtime closure reaches unregistered engine module ${file}`);
      }
    }
    for (const { specifier, typeOnly } of extractImports(file, readText(file))) {
      if (typeOnly) continue;
      const target = resolveLocal(file, specifier, fileExists);
      if (target !== undefined && !visited.has(target)) queue.push({ file: target, via });
    }
  }
  return { findings, visited };
}

export function main() {
  const files = trackedFiles(ROOT, isCheckedFile, SCAN_PREFIXES);
  const readText = (file) => readFileSync(join(ROOT, file), 'utf8');
  const fileExists = (file) => existsSync(join(ROOT, file));
  const outside = checkOutsideV1x(files, readText);
  const leaf = checkWireV1xLeaf({ files, readText, fileExists });
  const findings = [...outside, ...leaf.findings];
  if (findings.length > 0) {
    process.stderr.write(`✗ wire-v1x-boundary:\n${findings.map((line) => `  - ${line}`).join('\n')}\n`);
    return 1;
  }
  process.stdout.write(
    `✓ wire-v1x-boundary: zero retired 1.x Event2/deep-path references outside wire/v1x; wire/v1x runtime closure stays pure (${leaf.visited.size} modules)\n`,
  );
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  process.exitCode = main();
}
