#!/usr/bin/env node

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { compareCounts, reportChanges, trackedFiles } from './ratchet.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const RETIRED = /^(?:apps\/(?:desktop\/(?:test\/)?e2e|kimi-code\/test\/e2e)|packages\/(?:server-e2e|klient\/test\/e2e))\//;
const RETIRED_FILES = new Set([
  'tests/protected.yaml', 'tests/quarantine.yaml',
  '.github/workflows/desktop-e2e.yml', '.github/workflows/e2e-smoke.yml', '.github/workflows/layered-qa.yml',
  'scripts/checks/baselines/test-doubles.json',
  'apps/desktop/scripts/e2e-lint-plugin.mjs',
  'packages/klient/test/legacy-server-settings.test.ts',
  'packages/agent-core-v2/test/harness/scripted-generate.ts',
]);

export function retiredTestPath(file) {
  return RETIRED.test(file) || RETIRED_FILES.has(file);
}

const SOURCE_FILE = /\.(?:[cm]?[jt]sx?)$/;
const TEST_FILE = /(?:^|\/)(?:test|tests|e2e|__tests__)\/|\.(?:test|spec|e2e)\.[cm]?[jt]sx?$/;
const TEST_ENTRY = /(?:^|\/)(?:package\.json|vitest(?:\.[\w-]+)?\.config\.[cm]?[jt]s)$|^\.github\/workflows\/[^/]+\.ya?ml$/;
const RETIRED_REFERENCE = /\b(?:DaemonClient|daemonReachable|KIMI_E2E(?:_REAL|_HEADED|_HEADLESS)?|startStubModel|StubModel|mockNext(?:Provider)?Response)\b|\btest\/e2e\/(?:harness|legacy)\b/;

function isTestSource(file) {
  if (file.startsWith('scripts/checks/') || file.includes('node_modules/')) return false;
  return SOURCE_FILE.test(file) && TEST_FILE.test(file);
}

export function retiredTestReference(file, text) {
  if (!isTestSource(file) && !TEST_ENTRY.test(file)) return undefined;
  if (file === 'apps/desktop/package.json' && text.includes('e2e/run.mjs')) return 'e2e/run.mjs';
  return text.match(RETIRED_REFERENCE)?.[0];
}

const EXCLUDED_PREFIXES = [
  'packages/testkit/',
  'packages/agent-core-v2/test/harness/',
];
const KIMI_SERVICE_PROTOCOL = /chat_title|\/coding\/v1\/(?:tools|feedback)\b|upload_url|upload_complete|(?<!\/api\/v1)\/(?:client|resource)_configs\b|KIMI_CODE_BASE_URL['"]?\s*[:,=]\s*`https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\$\{/g;
const REMOTE_CONTROL_RELAY_PROTOCOL = /register_(?:ack|nak)|\/v1\/remote\/(?:create|http)\b|\bbody_base64\b|set-cookie['"]?\s*:\s*['"`]rc_session=/gi;
const MCP_SERVER_CONSTRUCTION = /\bnew (?:McpServer|StdioServerTransport|StreamableHTTPServerTransport|SSEServerTransport)\(/g;
const PLUGIN_MARKETPLACE_REPLY = /(?:new Response\(\s*JSON\.stringify\(|Response\.json\(|\.end\(\s*JSON\.stringify\()\s*(?:\{\s*plugins\b|(?:catalog|marketplace)\w*\b)/g;
const PROXY_TUNNEL_REPLY = /\b200 Connection Established\b/gi;
const MODELS_DEV_UPSTREAM_HOOK = /\bsetModelsDevUpstreamForTest\(/;
const HAND_BUILT_RESPONSE = /\bnew Response\(|\bResponse\.json\(/g;

export const ENGINE_HARNESS_IMPORTERS = new Map([
  [
    'packages/product/test/survey-turns.test.ts',
    'the survey counts turns, compactions and restores through engine services that only the harness agent exposes; its model replies come from a testkit model',
  ],
]);

export const KIMI_CLIENT_PROTOCOL_TESTS = new Map([
  ['packages/account/test/', 'the managed title and feedback clients test their own wire format'],
  ['packages/product/test/client-configs.test.ts', 'ClientConfigClient tests its own request, envelope, cache and region handling'],
  ['packages/product/test/survey-popup-config.test.ts', 'the survey popup config tests how its client parses the client_configs envelope'],
  ['apps/kimi-code/test/utils/model-switch-confirm-config.test.ts', 'the CLI tests how it parses the model_switch_confirm envelope'],
  ['apps/kimi-code/test/utils/recommended-effort-config.test.ts', 'the CLI tests how it parses the effort_switch_confirm envelope'],
]);

export const REMOTE_CONTROL_CLIENT_PROTOCOL_TESTS = new Map([
  ['packages/remote-control/test/', 'the tunnel and device clients test their own relay protocol, including the frames and failures the fake relay does not model'],
]);

export const PLUGIN_MARKETPLACE_CLIENT_PROTOCOL_TESTS = new Map([
  ['packages/agent-core-v2/test/features/plugin/app/', 'the marketplace, archive and plugin manager clients test their own requests, redirects and download failures'],
  ['apps/kimi-code/test/utils/plugin-marketplace.test.ts', 'the CLI marketplace loader tests the token and headers it adds to its own requests'],
]);

export const PROXY_CLIENT_PROTOCOL_TESTS = new Map([
  ['packages/agent-core-v2/test/_base/utils/proxy.test.ts', 'the proxy dispatcher tests its own CONNECT and PAC handling against proxies that misbehave on purpose'],
]);

export const MODEL_CATALOG_CLIENT_PROTOCOL_TESTS = new Map([
  ['packages/agent-core-v2/test/features/providerCatalog/config/', 'the models.dev upstream and registry import clients test their own fetching, caching and parsing'],
]);

const isListed = (listed, file) => [...listed.keys()].some((prefix) => file.startsWith(prefix));

export const LEGACY_DOUBLES = [
  {
    id: 'inline-openai-stream',
    instead: 'script the reply with the testkit fake model (@moonshot-ai/testkit/model) instead of writing OpenAI stream chunks by hand',
    applies: (file) => !file.startsWith('packages/core/test/llm/'),
    count: (text) => occurrences(text, /chat\.completion\.chunk/g),
  },
  {
    id: 'kimi-service-stub',
    instead: `script session titles, feedback and client or resource configs with the testkit fake Kimi services (@moonshot-ai/testkit/services): createKimiServices() answers through its fetch, startKimiServices() over HTTP, and verify() checks every request. Only the clients' own protocol tests listed in KIMI_CLIENT_PROTOCOL_TESTS write the wire format by hand`,
    applies: (file) => !isListed(KIMI_CLIENT_PROTOCOL_TESTS, file),
    count: (text) => occurrences(text, KIMI_SERVICE_PROTOCOL),
  },
  {
    id: 'remote-control-relay-stub',
    instead: 'start the testkit fake Remote Control relay (@moonshot-ai/testkit/services): startRemoteControlRelay() answers registration, the HTTP tunnel and the device endpoints, and verify() checks every request. Only the clients\' own protocol tests listed in REMOTE_CONTROL_CLIENT_PROTOCOL_TESTS write relay frames by hand',
    applies: (file) => !isListed(REMOTE_CONTROL_CLIENT_PROTOCOL_TESTS, file),
    count: (text) => occurrences(text, REMOTE_CONTROL_RELAY_PROTOCOL),
  },
  {
    id: 'mcp-server-stub',
    instead: 'start fake MCP servers with the testkit (@moonshot-ai/testkit/fixtures): fakeMcpServer() runs one over stdio with scripted tools and lifecycle faults, startFakeMcpHttpServer() serves streamable HTTP or SSE and lets intercept answer a request itself',
    applies: () => true,
    count: (text) => occurrences(text, MCP_SERVER_CONSTRUCTION),
  },
  {
    id: 'plugin-marketplace-stub',
    instead: 'script the catalog and plugin archives with the testkit fake Kimi services (@moonshot-ai/testkit/services): pluginMarketplace() answers /plugins/marketplace, pluginArchive() hosts a zip built with zipArchive() from @moonshot-ai/testkit/fixtures, and verify() checks both were requested. Only the clients\' own protocol tests listed in PLUGIN_MARKETPLACE_CLIENT_PROTOCOL_TESTS answer the catalog by hand',
    applies: (file) => !isListed(PLUGIN_MARKETPLACE_CLIENT_PROTOCOL_TESTS, file),
    count: (text) => occurrences(text, PLUGIN_MARKETPLACE_REPLY),
  },
  {
    id: 'http-proxy-stub',
    instead: 'start the testkit fake HTTP proxy (@moonshot-ai/testkit/services): startHttpProxy() tunnels CONNECT to the local port the client asked for, targets() lists the hosts and verify() fails on anything else. Only the proxy dispatcher\'s own tests listed in PROXY_CLIENT_PROTOCOL_TESTS write a CONNECT reply by hand',
    applies: (file) => !isListed(PROXY_CLIENT_PROTOCOL_TESTS, file),
    count: (text) => occurrences(text, PROXY_TUNNEL_REPLY),
  },
  {
    id: 'model-catalog-stub',
    instead: 'serve models.dev or custom registry catalogs with the testkit fake model catalog (@moonshot-ai/testkit/services): createModelCatalog() answers through catalog.fetch, which you hand to setModelsDevUpstreamForTest, startModelCatalog() over HTTP, and verify() checks it was requested. In a test that feeds the models.dev upstream, every hand-built Response counts; a fetchImpl that only throws to simulate an unreachable catalog does not. Only the clients\' own tests listed in MODEL_CATALOG_CLIENT_PROTOCOL_TESTS answer the catalog by hand',
    applies: (file) => !isListed(MODEL_CATALOG_CLIENT_PROTOCOL_TESTS, file),
    count: (text) => (MODELS_DEV_UPSTREAM_HOOK.test(text) ? occurrences(text, HAND_BUILT_RESPONSE) : 0),
  },
  {
    id: 'engine-harness-import',
    instead: 'use @moonshot-ai/testkit; the agent-core-v2 test harness is internal to that package. A test that must drive the harness agent directly is listed in ENGINE_HARNESS_IMPORTERS with its reason',
    applies: (file) => !file.startsWith('packages/agent-core-v2/') && !ENGINE_HARNESS_IMPORTERS.has(file),
    count: (text) => occurrences(text, /agent-core-v2\/test\/harness/g),
  },
];

export function isCheckedFile(file) {
  return isTestSource(file) && !EXCLUDED_PREFIXES.some((prefix) => file.startsWith(prefix));
}

export function countLegacyDoubles(files) {
  const counts = {};
  for (const { file, text } of files) {
    if (!isCheckedFile(file)) continue;
    for (const double of LEGACY_DOUBLES) {
      if (!double.applies(file)) continue;
      const found = double.count(text);
      if (found === 0) continue;
      counts[double.id] ??= {};
      counts[double.id][file] = found;
    }
  }
  return counts;
}

export function formatReport(changes) {
  return reportChanges(changes, {
    added: (added) => [
      '✗ test-doubles: new tests use a legacy test double instead of the testkit',
      ...added.flatMap((change) => [
        `  ${change.rule} in ${change.file}: ${change.from} → ${change.to}`,
        `    instead: ${LEGACY_DOUBLES.find((candidate) => candidate.id === change.rule)?.instead ?? 'use @moonshot-ai/testkit'}`,
      ]),
      '  Use the shared fixture. If it cannot express this case, extend packages/testkit and test the new behavior there.',
    ],
    removed: () => [],
  });
}

function occurrences(text, pattern) {
  return [...text.matchAll(pattern)].length;
}

export function main(args) {
  if (args.length > 0) {
    process.stderr.write('test-doubles takes no arguments. Retired test systems cannot be re-enabled with a baseline.\n');
    return 2;
  }
  const files = trackedFiles(ROOT, (file) => isTestSource(file) || TEST_ENTRY.test(file) || retiredTestPath(file));
  const problems = [];
  const sources = [];
  for (const file of files) {
    if (retiredTestPath(file)) {
      problems.push(`Retired test path: ${file}. Use testkit and the test placement guide in tests/AGENTS.md.`);
      continue;
    }
    const text = readFileSync(join(ROOT, file), 'utf8');
    const reference = retiredTestReference(file, text);
    if (reference) problems.push(`Retired test reference: ${reference} in ${file}. Use testkit and the test placement guide in tests/AGENTS.md.`);
    if (isCheckedFile(file)) sources.push({ file, text });
  }
  problems.push(...formatReport(compareCounts({}, countLegacyDoubles(sources))));
  if (problems.length) {
    process.stderr.write(problems.join('\n') + '\n');
    return 1;
  }
  process.stdout.write('✓ test-doubles: no retired test paths, references or legacy doubles\n');
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  process.exitCode = main(process.argv.slice(2));
}
