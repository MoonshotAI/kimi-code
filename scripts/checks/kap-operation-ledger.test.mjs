import assert from 'node:assert/strict';
import { test } from 'node:test';

import { contractOperations, formatReport, ledgerProblems, summarize } from './kap-operation-ledger.mjs';

const CONTRACT = [
  'KAP contract',
  'GET /api/v1/sessions: operation',
  '  response 200: SessionList',
  'POST /api/v1/sessions/{session_id}/prompts: operation',
  'GET /openapi.json: operation',
  'POST /api/v1/hosts:connect: operation',
  'ws client message subscribe: SubscribeMessage',
].join('\n');

function ledger(operations = {}) {
  return {
    kinds: { product: 'p', network: 'n', host: 'h' },
    statuses: { route: 'r', operation: 'o' },
    domains: { sessions: 's', conversation: 'c', server: 'v', hosts: 'h' },
    operations: {
      'GET /api/v1/sessions': { kind: 'product', domain: 'sessions', status: 'route' },
      'POST /api/v1/sessions/{session_id}/prompts': { kind: 'product', domain: 'conversation', status: 'operation' },
      'GET /openapi.json': { kind: 'network', domain: 'server' },
      'POST /api/v1/hosts:connect': { kind: 'host', domain: 'hosts' },
      ...operations,
    },
  };
}

function problemsFor(candidate) {
  return ledgerProblems(candidate, contractOperations(CONTRACT));
}

await test('contractOperations reads the operation lines of the contract summary', () => {
  assert.deepEqual(contractOperations(CONTRACT), [
    'GET /api/v1/sessions',
    'POST /api/v1/sessions/{session_id}/prompts',
    'GET /openapi.json',
    'POST /api/v1/hosts:connect',
  ]);
  assert.deepEqual(contractOperations('GET /a: operation\r\nPOST /b: operation\r\n'), ['GET /a', 'POST /b']);
});

await test('a ledger that classifies every served operation has no problems', () => {
  assert.deepEqual(problemsFor(ledger()), []);
  assert.deepEqual(formatReport([]), []);
  assert.equal(
    summarize(ledger()),
    '4 KAP operations classified: 2 product (1 moved into harness operations, 1 still in routes), 1 network, 1 host',
  );
});

await test('an operation KAP serves must be in the ledger, and the ledger must not keep one KAP dropped', () => {
  const missing = ledger();
  delete missing.operations['GET /api/v1/sessions'];
  assert.deepEqual(problemsFor(missing), ['GET /api/v1/sessions: served by KAP but missing from the ledger', 'domain sessions: no operation uses it']);
  assert.deepEqual(problemsFor(ledger({ 'DELETE /api/v1/gone': { kind: 'network', domain: 'server' } })), [
    'DELETE /api/v1/gone: in the ledger but KAP no longer serves it',
  ]);
});

await test('kind, domain and status are checked per entry', () => {
  assert.deepEqual(problemsFor(ledger({ 'GET /openapi.json': { kind: 'internal', domain: 'server' } })), [
    'GET /openapi.json: kind must be one of product, network, host',
  ]);
  assert.deepEqual(problemsFor(ledger({ 'GET /openapi.json': { kind: 'network', domain: 'docs' } })), [
    'GET /openapi.json: domain must be one of sessions, conversation, server, hosts',
    'domain server: no operation uses it',
  ]);
  assert.deepEqual(problemsFor(ledger({ 'GET /api/v1/sessions': { kind: 'product', domain: 'sessions' } })), [
    'GET /api/v1/sessions: a product operation needs status route or operation',
  ]);
  assert.deepEqual(problemsFor(ledger({ 'GET /api/v1/sessions': { kind: 'product', domain: 'sessions', status: 'done' } })), [
    'GET /api/v1/sessions: a product operation needs status route or operation',
  ]);
  assert.deepEqual(problemsFor(ledger({ 'GET /openapi.json': { kind: 'network', domain: 'server', status: 'route' } })), [
    'GET /openapi.json: only product operations carry a status',
  ]);
  assert.deepEqual(problemsFor(ledger({ 'GET /openapi.json': { kind: 'network', domain: 'server', owner: 'me' } })), [
    'GET /openapi.json: unknown fields owner',
  ]);
  assert.deepEqual(problemsFor(ledger({ 'GET /openapi.json': 'network' })), ['GET /openapi.json: the entry must be an object with kind and domain', 'domain server: no operation uses it']);
});

await test('the vocabulary of the ledger is fixed', () => {
  assert.deepEqual(problemsFor({ ...ledger(), kinds: { product: 'p', network: 'n' } }), ['kinds must describe exactly: product, network, host']);
  assert.deepEqual(problemsFor({ ...ledger(), statuses: { route: 'r', operation: 'o', planned: 'x' } }), ['statuses must describe exactly: route, operation']);
  assert.deepEqual(problemsFor({ ...ledger(), domains: { ...ledger().domains, billing: 'b' } }), ['domain billing: no operation uses it']);
  assert.deepEqual(problemsFor([]), ['tests/scenarios/capabilities/operations.json must be an object with kinds, statuses, domains and operations']);
  assert.deepEqual(ledgerProblems(ledger(), []).slice(0, 1), ['cannot read the KAP operations in packages/kap-server/schema/contract.txt']);
});

await test('problems are reported with the reason and the fix', () => {
  const report = formatReport(['GET /api/v1/sessions: served by KAP but missing from the ledger']).join('\n');
  assert.match(report, /does not match the KAP contract/);
  assert.match(report, /GET \/api\/v1\/sessions: served by KAP but missing from the ledger/);
  assert.match(report, /What to do: add, fix or remove the entry in tests\/scenarios\/capabilities\/operations\.json/);
});
