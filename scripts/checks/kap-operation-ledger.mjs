#!/usr/bin/env node

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { runAdvisory } from './advisory.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
export const CONTRACT_FILE = 'packages/kap-server/schema/contract.txt';
export const LEDGER_FILE = 'tests/scenarios/capabilities/operations.json';
export const KINDS = ['product', 'network', 'host'];
export const STATUSES = ['route', 'operation'];
const MOVING_KIND = 'product';
const OPERATION = /^(GET|HEAD|POST|PUT|PATCH|DELETE) (\S+): operation$/;

export function contractOperations(text) {
  return text
    .split(/\r?\n/)
    .map((line) => OPERATION.exec(line))
    .filter((match) => match !== null)
    .map(([, method, path]) => `${method} ${path}`);
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sameNames(record, names) {
  return isRecord(record) && Object.keys(record).toSorted().join(' ') === names.toSorted().join(' ');
}

export function ledgerProblems(ledger, operations) {
  if (!isRecord(ledger) || !isRecord(ledger.operations) || !isRecord(ledger.domains)) {
    return [`${LEDGER_FILE} must be an object with kinds, statuses, domains and operations`];
  }
  const problems = [];
  if (!sameNames(ledger.kinds, KINDS)) problems.push(`kinds must describe exactly: ${KINDS.join(', ')}`);
  if (!sameNames(ledger.statuses, STATUSES)) problems.push(`statuses must describe exactly: ${STATUSES.join(', ')}`);
  if (operations.length === 0) problems.push(`cannot read the KAP operations in ${CONTRACT_FILE}`);
  const served = new Set(operations);
  for (const operation of operations) {
    if (ledger.operations[operation] === undefined) problems.push(`${operation}: served by KAP but missing from the ledger`);
  }
  const usedDomains = new Set();
  for (const [operation, entry] of Object.entries(ledger.operations)) {
    if (!served.has(operation)) {
      problems.push(`${operation}: in the ledger but KAP no longer serves it`);
      continue;
    }
    if (!isRecord(entry)) {
      problems.push(`${operation}: the entry must be an object with kind and domain`);
      continue;
    }
    if (!KINDS.includes(entry.kind)) problems.push(`${operation}: kind must be one of ${KINDS.join(', ')}`);
    if (typeof entry.domain !== 'string' || ledger.domains[entry.domain] === undefined) {
      problems.push(`${operation}: domain must be one of ${Object.keys(ledger.domains).join(', ')}`);
    } else {
      usedDomains.add(entry.domain);
    }
    if (entry.kind === MOVING_KIND && !STATUSES.includes(entry.status)) problems.push(`${operation}: a ${MOVING_KIND} operation needs status ${STATUSES.join(' or ')}`);
    if (KINDS.includes(entry.kind) && entry.kind !== MOVING_KIND && entry.status !== undefined) problems.push(`${operation}: only ${MOVING_KIND} operations carry a status`);
    const extra = Object.keys(entry).filter((key) => !['kind', 'domain', 'status'].includes(key));
    if (extra.length > 0) problems.push(`${operation}: unknown fields ${extra.join(', ')}`);
  }
  for (const domain of Object.keys(ledger.domains)) {
    if (!usedDomains.has(domain)) problems.push(`domain ${domain}: no operation uses it`);
  }
  return problems;
}

export function summarize(ledger) {
  const entries = Object.values(ledger.operations);
  const moving = entries.filter((entry) => entry.kind === MOVING_KIND);
  const moved = moving.filter((entry) => entry.status === 'operation').length;
  const others = KINDS.filter((kind) => kind !== MOVING_KIND).map((kind) => `${entries.filter((entry) => entry.kind === kind).length} ${kind}`);
  return `${entries.length} KAP operations classified: ${moving.length} ${MOVING_KIND} (${moved} moved into harness operations, ${moving.length - moved} still in routes), ${others.join(', ')}`;
}

export function formatReport(problems) {
  if (problems.length === 0) return [];
  return [
    `✗ kap-operation-ledger: ${LEDGER_FILE} does not match the KAP contract`,
    ...problems.map((problem) => `  ${problem}`),
    '  Why: the ledger says for every KAP operation whether it is a harness capability, a network-only concern or a host addition, and whether its logic has moved out of the route. An operation outside the ledger has no owner in the migration.',
    `  What to do: add, fix or remove the entry in ${LEDGER_FILE}. A new ${MOVING_KIND} operation starts with status "operation" when the route only calls a harness operation, and "route" otherwise.`,
  ];
}

export function main(args, root = ROOT) {
  if (args.length > 0) {
    process.stderr.write(`✗ kap-operation-ledger: unsupported arguments ${args.join(' ')}. Run \`pnpm lint\`.\n`);
    return 2;
  }
  let ledger;
  try {
    ledger = JSON.parse(readFileSync(join(root, LEDGER_FILE), 'utf8'));
  } catch (error) {
    process.stderr.write(`✗ kap-operation-ledger: cannot read ${LEDGER_FILE}: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  const report = formatReport(ledgerProblems(ledger, contractOperations(readFileSync(join(root, CONTRACT_FILE), 'utf8'))));
  if (report.length > 0) {
    process.stderr.write(`${report.join('\n')}\n`);
    return 1;
  }
  process.stdout.write(`✓ kap-operation-ledger: ${summarize(ledger)}\n`);
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  process.exitCode = runAdvisory('kap-operation-ledger', process.argv.slice(2), main);
}
