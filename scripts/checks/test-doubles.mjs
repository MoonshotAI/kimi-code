#!/usr/bin/env node

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { parseSync, Visitor } from 'oxc-parser';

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

const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|py|sh|ps1|go|rs)$/;
const TEST_FILE = /(?:^|\/)(?:test|tests|testing|e2e|__tests__|__mocks__|fixtures|examples|scripts)\/|\.(?:test|spec|integration|e2e)\.[cm]?[jt]sx?$/;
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

const PRODUCT_EXAMPLES = new Set([
  'examples/managed-policy/plugins/org-standards/plugin-info-server.mjs',
  'examples/managed-policy/scripts/time-mcp-server.mjs',
]);
const KIMI_SERVICE_PROTOCOL = /chat_title|\/coding\/v1\/(?:tools|feedback)\b|upload_url|upload_complete|(?<!\/api\/v1)\/(?:client|resource)_configs\b|KIMI_CODE_BASE_URL['"]?\s*[:,=]\s*`https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\$\{/g;
const REMOTE_CONTROL_RELAY_PROTOCOL = /register_(?:ack|nak)|\/v1\/remote\/(?:create|http)\b|\bis_last\b[\s\S]{0,160}?\bbody_base64\b|\bbody_base64\b[\s\S]{0,160}?\bis_last\b|set-cookie['"]?\s*:\s*['"`]rc_session=/gi;
const MCP_SERVER_CONSTRUCTION = /\bnew\s+(?:\w+\.)?(?:McpServer|StdioServerTransport|StreamableHTTPServerTransport|SSEServerTransport)\s*\(/g;
const MCP_SERVER_ALIAS = /\b(?:McpServer|StdioServerTransport|StreamableHTTPServerTransport|SSEServerTransport)\s+as\s+(\w+)/g;
const SERVES_HTTP = /\b(?:create(?:Http|HTTP|Https)?Server|serveHttp|HTTPServer|setupServer)\s*\(|\.listen\(\s*0\b/;
const RETURNS_HTTP = /\b(?:new\s+Response|Response\.json|HttpResponse\.json|respondWith)\s*\(|\b(?:res|response|reply)\.(?:json|send|end|write)\s*\(\s*(?!\s*\))|\bjson\s*:\s*async\s*\(/;
const WRITES_BODY = /\bnew\s+Response\s*\(\s*(?!null\b|\s)|\b(?:Response|HttpResponse)\.json\(|\bjson\s*:\s*async\s*\(|\b(?:res|response|reply|ctx)\.(?:end|send|write|json)\(\s*(?:JSON\.stringify\(|\{)/;
const OAUTH_REPLY = /\baccess_token["']?\s*:/g;
const MODEL_REPLY = /["']?object["']?\s*:\s*["']chat\.completion["']|\b(?:content_block_delta|content_block_start|message_start|response\.output_text\.delta|response\.completed)\b|data: *\[DONE\]/g;
const MANAGED_REPLY = /\b(?:device_code|search_results|authorization_pending|upload_url|part_number)["']?\s*:|\blimit["']?\s*:\s*\{\s*["']?context["']?\s*:|\bname["']?\s*:\s*(?:["'](?:model_switch_confirm|effort_switch_confirm|survey_popup)["']|BUSINESS_SYSTEM_PROMPT_CONFIG_NAME)\s*,\s*["']?config\b/g;

const STORAGE_FAILURE = /\/storage\/['"]\s*\)[^{};]*(?:\{[^{}]*)?new Response\([^;]*?\bstatus\s*:\s*[45]\d\d\b/g;

function replySource(file, text) {
  if (!/\.[cm]?[jt]sx?$/.test(file) || !/expect|KimiServices|accountReply|startFakeMcpHttpServer/.test(text)) return text;
  if (!RETURNS_HTTP.test(text) && !SERVES_HTTP.test(text) && !/startHttpFixture\(/.test(text)) return text;
  const { program, errors } = parseSync(file, text);
  if (errors.length) return text;
  const ranges = [];
  new Visitor({
    CallExpression({ callee, arguments: args }) {
      const direct = callee.type === 'Identifier' && ['startFakeMcpHttpServer', 'createKimiServices', 'startKimiServices'].includes(callee.name);
      const method = callee.type === 'MemberExpression' && callee.property.name;
      if (!direct && method !== 'accountReply' && !/^to(?:Be|Equal|StrictEqual|MatchObject|Contain|ContainEqual)$/.test(method)) return;
      for (const arg of args) {
        if (!RETURNS_HTTP.test(text.slice(arg.start, arg.end))) ranges.push([arg.start, arg.end]);
      }
    },
  }).visit(program);
  let rest = 0;
  const kept = [];
  for (const [start, end] of ranges) {
    if (start < rest) continue;
    kept.push(text.slice(rest, start));
    rest = end;
  }
  return [...kept, text.slice(rest)].join(' ');
}

function countMcpServers(text, replies = text) {
  let count = occurrences(text, MCP_SERVER_CONSTRUCTION);
  for (const [, alias] of text.matchAll(MCP_SERVER_ALIAS)) {
    count += occurrences(text, new RegExp(`\\bnew\\s+${alias}\\s*\\(`, 'g'));
  }
  if (/\btools\/(?:list|call)\b/.test(replies) && /\bjsonrpc\b/.test(replies)
      && (/stdout\.(?:write|buffer)|\bprint\(|startHttpFixture\(/.test(replies) || SERVES_HTTP.test(replies) || WRITES_BODY.test(replies))) count++;
  if ((SERVES_HTTP.test(text) || /startHttpFixture\(/.test(text)) && /\/(?:register|token)['"`?]/.test(text)
      && /\/register\b|grant_type|access_token|invalid_grant|refresh_token/.test(text)) count++;
  return count;
}

const LOCAL_SERVICE = /(?:from\s*|(?:require|import)\(\s*)['"](?:node:)?https?['"]/;
const LOCAL_LISTENER = /\bcreate(?:Http|HTTP|Https)?Server\s*\(/g;
const LISTENER_ALIAS = /\bcreateServer\s*(?:as\s+|:\s*)(\w+)(?=[^{}]*\}\s*(?:from\s*|=\s*require\(\s*)['"](?:node:)?https?['"])/g;
const AUTOMATED_TEST = /(?:^|\/)(?:test|tests|testing|__tests__|__mocks__|fixtures)\/|\.(?:test|spec|integration|e2e)\./;
const DOWNLOAD_RESPONSE = /\bnew\s+Response\(\s*(?:bytes|(?:\w+\.)?buffer|zipBuffer|archive\.bytes|new Uint8Array\(|new TextEncoder\(\)\.encode\()/g;
const CAPABILITY_CDN = /cdn\.kimi\.com\/(?:webbridge|kimi-computer-use)\//;
const STATIC_PAGE_RUNNERS = new Set([
  'apps/desktop/tests/perf/history-window/run.cjs',
  'apps/desktop/tests/perf/layout-jitter/run.cjs',
  'apps/desktop/tests/smoke/screenshot-presentation.cjs',
]);
const PLUGIN_MARKETPLACE_REPLY = /(?:new Response\(\s*JSON\.stringify\(|Response\.json\(|\.end\(\s*JSON\.stringify\()\s*(?:\{\s*plugins\b|(?:catalog|marketplace)\w*\b)/g;
const PROXY_TUNNEL_REPLY = /\b200 Connection Established\b/gi;
const MODELS_DEV_UPSTREAM_HOOK = /\bsetModelsDevUpstreamForTest\(/;
const HAND_BUILT_RESPONSE = /\bnew Response\(|\bResponse\.json\(/g;

export const ENGINE_HARNESS_IMPORTERS = new Map([
  [
    'packages/product/test/survey-turns.test.ts',
    'the survey counts turns, compactions and restores through engine services that only the harness agent exposes; its model replies come from a testkit model',
  ],
  ...['model-retries', 'stopped-turns', 'turn-reports', 'turns'].map((name) => [
    `packages/node-sdk/test/integration/${name}.test.ts`,
    'migrated verbatim from agent-core-v2/test/integration/conversation to guard the SDK-owned v1 turn projector against real engine loop, hook, tool, and subagent lifecycles',
  ]),
  [
    'packages/node-sdk/test/integration/prompt-queue.test.ts',
    'migrated verbatim from agent-core-v2/test/integration/conversation to guard the SDK-owned v1 prompt projector against real engine queue, steer, hook-block, cancel, and subagent lifecycles',
  ],
]);

export const KIMI_CLIENT_PROTOCOL_TESTS = new Map([
  ['packages/agent-core-v2/test/features/feedback/feedbackClient.test.ts', 'the feedback client checks raw endpoints'],
  ['packages/agent-core-v2/test/features/feedback/feedbackUploadClient.test.ts', 'the upload client parses signed URL and part payloads'],
  ['packages/agent-core-v2/test/features/sessionTitle/titleClient.test.ts', 'the title client checks the exact tool body'],
  ['packages/agent-core-v2/test/features/kimi-services-contract.test.ts', 'the managed clients check the testkit service protocol'],
  ['packages/agent-core-v2/test/features/web/error-feedback-followup.test.ts', 'the search provider checks malformed responses and HTTP error bodies'],
  ['packages/product/test/client-configs.test.ts', 'ClientConfigClient tests its own request, envelope, cache and region handling'],
  ['packages/product/test/survey-popup-config.test.ts', 'the survey popup config tests how its client parses the client_configs envelope'],
  ['apps/kimi-code/test/utils/model-switch-confirm-config.test.ts', 'the CLI tests how it parses the model_switch_confirm envelope'],
  ['apps/kimi-code/test/utils/recommended-effort-config.test.ts', 'the CLI tests how it parses the effort_switch_confirm envelope'],
]);

export const REMOTE_CONTROL_CLIENT_PROTOCOL_TESTS = new Map([
  ['packages/remote-control/test/remote-control.test.ts', 'the tunnel and device clients test their own relay protocol, including the frames and failures the fake relay does not model'],
]);

export const PLUGIN_MARKETPLACE_CLIENT_PROTOCOL_TESTS = new Map([
  ['packages/agent-core-v2/test/features/plugin/app/manager.test.ts', 'the marketplace, archive and plugin manager clients test their own requests, redirects and download failures'],
  ['apps/kimi-code/test/utils/plugin-marketplace.test.ts', 'the CLI marketplace loader tests the token and headers it adds to its own requests'],
]);

export const PROXY_CLIENT_PROTOCOL_TESTS = new Map([
  ['packages/agent-core-v2/test/_base/utils/proxy.test.ts', 'the proxy dispatcher tests its own CONNECT and PAC handling against proxies that misbehave on purpose'],
]);

export const MODEL_CATALOG_CLIENT_PROTOCOL_TESTS = new Map([
  ['packages/agent-core-v2/test/features/providerCatalog/config/modelsDevImport.test.ts', 'the models.dev importer checks raw data and errors'],
  ['packages/agent-core-v2/test/features/providerCatalog/config/discovery.test.ts', 'the models.dev upstream and registry import clients test their own fetching, caching and parsing'],
]);

const ACCOUNT_WIRE_TESTS = new Map([
  ['apps/desktop/tests/renderer/core/daemon-client.test.ts', 'the KAP client checks internal envelopes and the config endpoint'],
  ['apps/kimi-code/test/utils/effort-switch-config.test.ts', 'CLI config decoder tests'],
  ['apps/kimi-code/test/utils/catalog-fetch.test.ts', 'CLI model catalog HTTP client'],
  ['packages/agent-core-v2/test/features/providerCatalog/config/custom-registry.test.ts', 'registry parsing and credential handling'],
  ['packages/agent-core-v2/test/features/providerCatalog/config/managedModels.test.ts', 'managed model response parsing'],
  ['packages/account/test/oauth-token-transaction.test.ts', 'SDK token snapshots and partial grants'],
  ['packages/node-sdk/test/catalog.test.ts', 'SDK catalog client input validation and headers'],
  ...MODEL_CATALOG_CLIENT_PROTOCOL_TESTS,
]);

const MODEL_WIRE_TESTS = new Set([
  'packages/core/test/llm/harness.ts',
  'packages/core/test/llm/openai/fixtures/transport/stream-text.ts',
  'packages/core/test/llm/kimi/fixtures/transport/openai-trace-id.ts',
  'packages/core/test/llm/anthropic/fixtures/decode/redacted-thinking.ts',
  'packages/core/test/llm/request-config.test.ts',
  'packages/core/test/llm/lifecycle/run.test.ts',
  'packages/core/test/llm/trait.test.ts',
  'packages/core/test/llm/delta/finish.test.ts',
  'packages/core/test/llm/delta/tool-calls.test.ts',
]);

export const LEGACY_DOUBLES = [
  {
    id: 'inline-openai-stream',
    instead: 'script the reply with the testkit fake model (@moonshot-ai/testkit/model) instead of writing OpenAI stream chunks by hand',
    applies: (file) => !MODEL_WIRE_TESTS.has(file),
    count: (text) => occurrences(text, /chat\.completion\.chunk/g),
  },
  {
    id: 'model-reply-stub',
    instead: 'use @moonshot-ai/testkit/model for JSON completions and streamed model events',
    applies: (file) => !MODEL_WIRE_TESTS.has(file),
    count: (source, text = source) => {
      if (!RETURNS_HTTP.test(text) && !SERVES_HTTP.test(text) && !/text\/event-stream|data: /.test(text)) return 0;
      const wire = text.replaceAll(/\x5c(?=["'])/g, '');
      return occurrences(wire, MODEL_REPLY) || Number(/\bchoices["']?\s*:/.test(wire)
        && (/\bfinish_reason["']?\s*:/.test(wire) || /\bchoices["']?\s*:\s*\[\s*\{[^{}]*\bmessage["']?\s*:\s*\{[^{}]*\brole["']?\s*:\s*["']assistant["']/.test(wire)));
    },
  },
  {
    id: 'managed-account-stub',
    instead: 'use createKimiServices() for device login, managed models, search and configs, or startOAuthServer() for raw OAuth client payloads',
    applies: (file) => !KIMI_CLIENT_PROTOCOL_TESTS.has(file) && !ACCOUNT_WIRE_TESTS.has(file),
    count: (source, text = source) => {
      if (!WRITES_BODY.test(text)) return 0;
      const wire = text.replaceAll(/\x5c(?=["'])/g, '');
      const oauth = /grant_type|token_type|expires_in|\/token\b|\/device_authorization\b/.test(wire) || /(?:\.json|JSON\.stringify)\(\s*\{\s*['"]?access_token\b/.test(wire);
      return occurrences(wire, MANAGED_REPLY) + occurrences(wire, STORAGE_FAILURE) + (oauth ? occurrences(wire, OAUTH_REPLY) : 0);
    },
  },
  {
    id: 'http-test-service',
    instead: 'use the corresponding @moonshot-ai/testkit service, or startHttpFixture() for raw HTTP protocol samples',
    applies: (file) => AUTOMATED_TEST.test(file) && !STATIC_PAGE_RUNNERS.has(file) && !PROXY_CLIENT_PROTOCOL_TESTS.has(file)
      && !REMOTE_CONTROL_CLIENT_PROTOCOL_TESTS.has(file),
    count: (text) => {
      if (!LOCAL_SERVICE.test(text)) return 0;
      const count = occurrences(text, LOCAL_LISTENER);
      if (count) return count;
      return Number([...text.matchAll(LISTENER_ALIAS)].some(([, alias]) => new RegExp('\\b' + alias + '\\s*\\(').test(text)));
    },
  },
  {
    id: 'asset-download-stub',
    instead: 'use createWebbridge(), createAssetDownload() or services.pluginArchive() from @moonshot-ai/testkit/services',
    applies: (file) => file !== 'packages/agent-core-v2/test/features/plugin/app/github-resolver.test.ts',
    count: (text) => {
      if (CAPABILITY_CDN.test(text) && /statusSequence|['"]content-length['"]/.test(text) && WRITES_BODY.test(text)) return 1;
      if (!/zipDirectory|sha256sum|expectedSha256|[Pp]luginManager/.test(text)) return 0;
      return /\.zip\b/.test(text) ? occurrences(text, DOWNLOAD_RESPONSE) : 0;
    },
  },
  {
    id: 'github-plugin-stub',
    instead: 'serve release metadata, commit feeds and zip downloads with createGitHubSource() from @moonshot-ai/testkit/services',
    applies: (file) => file !== 'packages/agent-core-v2/test/features/plugin/app/github-resolver.test.ts',
    count: (text) => occurrences(text, /tag:github\.com,2008:Grit::Commit\//g),
  },
  {
    id: 'kimi-service-stub',
    instead: `script session titles, feedback and client or resource configs with the testkit fake Kimi services (@moonshot-ai/testkit/services): createKimiServices() answers through its fetch, startKimiServices() over HTTP, and verify() checks every request. Only the clients' own protocol tests listed in KIMI_CLIENT_PROTOCOL_TESTS write the wire format by hand`,
    applies: (file) => !KIMI_CLIENT_PROTOCOL_TESTS.has(file),
    count: (text) => occurrences(text, KIMI_SERVICE_PROTOCOL),
  },
  {
    id: 'remote-control-relay-stub',
    instead: 'start the testkit fake Remote Control relay (@moonshot-ai/testkit/services): startRemoteControlRelay() answers registration, the HTTP tunnel and the device endpoints, and verify() checks every request. Only the clients\' own protocol tests listed in REMOTE_CONTROL_CLIENT_PROTOCOL_TESTS write relay frames by hand',
    applies: (file) => !REMOTE_CONTROL_CLIENT_PROTOCOL_TESTS.has(file),
    count: (text) => occurrences(text, REMOTE_CONTROL_RELAY_PROTOCOL),
  },
  {
    id: 'mcp-server-stub',
    instead: 'start fake MCP servers with the testkit (@moonshot-ai/testkit/fixtures): startMcpIssuer() handles standalone registration and token flows, fakeMcpServer() runs one over stdio with scripted tools and lifecycle faults, startFakeMcpHttpServer() serves streamable HTTP or SSE and lets intercept answer a request itself',
    applies: () => true,
    count: countMcpServers,
  },
  {
    id: 'plugin-marketplace-stub',
    instead: 'script the catalog and plugin archives with the testkit fake Kimi services (@moonshot-ai/testkit/services): pluginMarketplace() answers /plugins/marketplace, pluginArchive() hosts a zip built with zipArchive() from @moonshot-ai/testkit/fixtures, and verify() checks both were requested. Only the clients\' own protocol tests listed in PLUGIN_MARKETPLACE_CLIENT_PROTOCOL_TESTS answer the catalog by hand',
    applies: (file) => !PLUGIN_MARKETPLACE_CLIENT_PROTOCOL_TESTS.has(file),
    count: (text) => occurrences(text, PLUGIN_MARKETPLACE_REPLY),
  },
  {
    id: 'http-proxy-stub',
    instead: 'start the testkit fake HTTP proxy (@moonshot-ai/testkit/services): startHttpProxy() tunnels CONNECT to the local port the client asked for, targets() lists the hosts and verify() fails on anything else. Only the proxy dispatcher\'s own tests listed in PROXY_CLIENT_PROTOCOL_TESTS write a CONNECT reply by hand',
    applies: (file) => !PROXY_CLIENT_PROTOCOL_TESTS.has(file),
    count: (text) => occurrences(text, PROXY_TUNNEL_REPLY),
  },
  {
    id: 'model-catalog-stub',
    instead: 'serve models.dev or custom registry catalogs with the testkit fake model catalog (@moonshot-ai/testkit/services): createModelCatalog() answers through catalog.fetch, which you hand to setModelsDevUpstreamForTest, startModelCatalog() over HTTP, and verify() checks it was requested. In a test that feeds the models.dev upstream, every hand-built Response counts; a fetchImpl that only throws to simulate an unreachable catalog does not. Only the clients\' own tests listed in MODEL_CATALOG_CLIENT_PROTOCOL_TESTS answer the catalog by hand',
    applies: (file) => !MODEL_CATALOG_CLIENT_PROTOCOL_TESTS.has(file),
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
  return isTestSource(file) && !file.startsWith('packages/testkit/') && !PRODUCT_EXAMPLES.has(file);
}

export function countLegacyDoubles(files) {
  const counts = {};
  for (const { file, text } of files) {
    if (!isCheckedFile(file)) continue;
    const replies = replySource(file, text);
    for (const double of LEGACY_DOUBLES) {
      if (!double.applies(file)) continue;
      const found = double.count(text, replies);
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
