#!/usr/bin/env node

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import { extractImports } from './app-boundaries.mjs';
import { trackedFiles } from './ratchet.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const CONTRACT_ENTRY = 'packages/agent-core-v2/src/kap/protocol/index.ts';
const PROTOCOL_PREFIX = 'packages/agent-core-v2/src/kap/protocol/';
const TYPE_ONLY_CONSUMER_PREFIXES = [
  'apps/desktop/src/renderer/core/',
  'packages/klient/src/',
  'packages/node-sdk/src/',
];
const TYPE_ONLY_CONSUMER_MANIFESTS = [
  'apps/desktop/package.json',
  'packages/klient/package.json',
  'packages/node-sdk/package.json',
];
const ALLOWED_CONTRACT_EXTERNALS = new Set(['zod']);
const ENGINE_PACKAGE = '@moonshot-ai/agent-core-v2';
const ENGINE_ALIAS = '#/';

function resolveLocalImport(fromFile, specifier) {
  const base = resolve(dirname(join(ROOT, fromFile)), specifier);
  for (const candidate of [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')]) {
    if (existsSync(candidate)) return relative(ROOT, candidate);
  }
  return undefined;
}

export function checkContractClosure({ readText, resolveLocal }) {
  const findings = [];
  const visited = new Set();
  const queue = [CONTRACT_ENTRY];
  while (queue.length > 0) {
    const file = queue.shift();
    if (visited.has(file)) continue;
    visited.add(file);
    for (const { specifier, typeOnly } of extractImports(file, readText(file))) {
      if (specifier.startsWith('.')) {
        if (typeOnly) continue;
        const target = resolveLocal(file, specifier);
        if (target === undefined) {
          findings.push(`${file}: unresolved local runtime import "${specifier}"`);
        } else {
          queue.push(target);
        }
        continue;
      }
      if (typeOnly) continue;
      if (!ALLOWED_CONTRACT_EXTERNALS.has(specifier)) {
        findings.push(`${file}: forbidden runtime import "${specifier}" in protocol closure`);
      }
    }
  }
  return { findings, visited };
}

export function checkProtocolDirectory({ files, readText }) {
  const findings = [];
  for (const file of files) {
    for (const { specifier, typeOnly } of extractImports(file, readText(file))) {
      if (specifier.startsWith('./')) continue;
      if (specifier.startsWith('.') || specifier.startsWith(ENGINE_ALIAS) || specifier === ENGINE_PACKAGE || specifier.startsWith(`${ENGINE_PACKAGE}/`)) {
        findings.push(`${file}: import of "${specifier}" in pure protocol directory; the protocol does not depend on the engine, even for types`);
        continue;
      }
      if (typeOnly) continue;
      if (!ALLOWED_CONTRACT_EXTERNALS.has(specifier)) {
        findings.push(`${file}: forbidden runtime import "${specifier}" in pure protocol directory`);
      }
    }
  }
  return findings;
}

export function checkTypeOnlyConsumers({ files, readText, readManifest }) {
  const findings = [];
  for (const file of files) {
    for (const { specifier, typeOnly } of extractImports(file, readText(file))) {
      if (specifier.startsWith('@moonshot-ai/kap-server') && !typeOnly) {
        findings.push(`${file}: @moonshot-ai/kap-server must be imported with import type / export type only`);
      }
    }
  }
  for (const manifestPath of TYPE_ONLY_CONSUMER_MANIFESTS) {
    const manifest = JSON.parse(readManifest(manifestPath));
    for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
      if (manifest[field]?.['@moonshot-ai/kap-server'] !== undefined) {
        findings.push(`${manifestPath}: @moonshot-ai/kap-server must stay in devDependencies, not ${field}`);
      }
    }
  }
  return findings;
}

export function main() {
  const readText = (file) => readFileSync(join(ROOT, file), 'utf8');
  const resolveLocal = (fromFile, specifier) => resolveLocalImport(fromFile, specifier);
  const closure = checkContractClosure({ readText, resolveLocal });
  const sourceFiles = trackedFiles(
    ROOT,
    (file) => file.endsWith('.ts') || file.endsWith('.tsx') || file.endsWith('.vue'),
  );
  const protocolFindings = checkProtocolDirectory({
    files: sourceFiles.filter((file) => file.startsWith(PROTOCOL_PREFIX) && file.endsWith('.ts')),
    readText,
  });
  const consumerFindings = checkTypeOnlyConsumers({
    files: sourceFiles.filter((file) => TYPE_ONLY_CONSUMER_PREFIXES.some((prefix) => file.startsWith(prefix))),
    readText,
    readManifest: readText,
  });
  const findings = [...closure.findings, ...protocolFindings, ...consumerFindings];
  if (findings.length > 0) {
    process.stderr.write(`✗ contract-boundaries:\n${findings.map((line) => `  - ${line}`).join('\n')}\n`);
    return 1;
  }
  process.stdout.write(
    `✓ contract-boundaries: the protocol's runtime closure is pure (${closure.visited.size} modules); browser/SDK consumers use import type only\n`,
  );
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  process.exitCode = main();
}
