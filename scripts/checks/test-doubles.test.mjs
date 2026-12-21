import assert from 'node:assert/strict';
import { test } from 'node:test';

import { compareCounts } from './ratchet.mjs';
import {
  countLegacyDoubles,
  ENGINE_HARNESS_IMPORTERS,
  formatReport,
  isCheckedFile,
  retiredTestPath,
  retiredTestReference,
  KIMI_CLIENT_PROTOCOL_TESTS,
  MODEL_CATALOG_CLIENT_PROTOCOL_TESTS,
  PLUGIN_MARKETPLACE_CLIENT_PROTOCOL_TESTS,
  PROXY_CLIENT_PROTOCOL_TESTS,
  REMOTE_CONTROL_CLIENT_PROTOCOL_TESTS,
} from './test-doubles.mjs';

await test('isCheckedFile looks at test sources only and skips the shared kit and the engine harness', () => {
  assert.equal(isCheckedFile('packages/kap-server/test/sessions.test.ts'), true);
  assert.equal(isCheckedFile('tests/e2e/scenarios/conversation/chinese-prompt-and-reply.spec.ts'), true);
  assert.equal(isCheckedFile('tests/scenarios/support/scenario.ts'), true);
  assert.equal(isCheckedFile('packages/kap-server/src/server.ts'), false);
  assert.equal(isCheckedFile('packages/testkit/test/model.test.ts'), false);
  assert.equal(isCheckedFile('packages/agent-core-v2/test/harness/agent.ts'), false);
  assert.equal(isCheckedFile('tests/e2e/README.md'), false);
  assert.equal(isCheckedFile('scripts/checks/test-doubles.test.mjs'), false);
});

await test('countLegacyDoubles counts each legacy double per file', () => {
  const counts = countLegacyDoubles([
    { file: 'packages/klient/test/e2e/matrix.test.ts', text: "object: 'chat.completion.chunk'" },
    { file: 'packages/core/test/llm/openai.test.ts', text: "object: 'chat.completion.chunk'" },
    { file: 'packages/acp-server/test/helper.ts', text: "import { x } from '../../agent-core-v2/test/harness/agent';" },
    { file: 'packages/agent-core-v2/test/other.test.ts', text: "import { x } from '../harness/agent-core-v2/test/harness';" },
  ]);
  assert.deepEqual(counts, {
    'inline-openai-stream': { 'packages/klient/test/e2e/matrix.test.ts': 1 },
    'engine-harness-import': { 'packages/acp-server/test/helper.ts': 1 },
  });
});

await test('a listed engine harness importer is exempt and names its reason', () => {
  const file = 'packages/product/test/survey-turns.test.ts';
  assert.match(ENGINE_HARNESS_IMPORTERS.get(file) ?? '', /testkit model/);
  const counts = countLegacyDoubles([
    { file, text: "import { testAgent } from '../../agent-core-v2/test/harness';" },
    { file: 'packages/product/test/other.test.ts', text: "import { testAgent } from '../../agent-core-v2/test/harness';" },
  ]);
  assert.deepEqual(counts, { 'engine-harness-import': { 'packages/product/test/other.test.ts': 1 } });
});

await test('a hand-written Kimi service stub counts everywhere except the managed clients\' own protocol tests', () => {
  const stub = [
    "if (url.endsWith('/coding/v1/tools')) return Response.json({ title: 'x' });",
    "expect(JSON.parse(body)).toEqual({ method: 'chat_title', params: {} });",
    "if (path === '/coding/v1/feedback/upload_url') return uploadUrl();",
    "if (path === '/coding/v1/feedback/upload_complete') return done();",
  ].join('\n');
  const counts = countLegacyDoubles([
    { file: 'packages/kap-server/test/feedback.test.ts', text: stub },
    { file: 'packages/account/test/managed-tools.test.ts', text: stub },
    { file: 'packages/agent-core-v2/test/session/title.test.ts', text: "services.title('x');\nconst hold = services.holdNext('title');" },
  ]);
  assert.deepEqual(counts['kimi-service-stub'], { 'packages/kap-server/test/feedback.test.ts': 6 });
  const added = formatReport(compareCounts({}, counts)).join('\n');
  assert.match(added, /instead: script session titles, feedback and client or resource configs with the testkit fake Kimi services/);
});

await test('a hand-written config service counts unless the file is a listed client protocol test', () => {
  const stub = [
    "if (req.url === '/coding/v1/client_configs') res.end(JSON.stringify({ name: 'survey_popup', config }));",
    "const resources = `${base}/resource_configs`;",
    'env: { KIMI_CODE_BASE_URL: `http://127.0.0.1:${port}` },',
    "vi.stubEnv('KIMI_CODE_BASE_URL', `http://localhost:${cloud.port}/coding/v1`);",
  ].join('\n');
  const counts = countLegacyDoubles([
    { file: 'packages/kap-server/test/clientConfigs.test.ts', text: stub },
    { file: 'packages/product/test/client-configs.test.ts', text: stub },
    { file: 'apps/kimi-code/test/utils/recommended-effort-config.test.ts', text: stub },
    {
      file: 'packages/kap-server/test/openapi.test.ts',
      text: "expect(docPaths['/api/v1/client_configs']).toBeUndefined();\nenv: { KIMI_CODE_BASE_URL: services.baseUrl },\nvi.stubEnv('KIMI_CODE_BASE_URL', `${services.origin}/coding/v1`);",
    },
  ]);
  assert.deepEqual(counts['kimi-service-stub'], { 'packages/kap-server/test/clientConfigs.test.ts': 4 });
  for (const reason of KIMI_CLIENT_PROTOCOL_TESTS.values()) assert.ok(reason.length > 0);
  const added = formatReport(compareCounts({}, counts)).join('\n');
  assert.match(added, /client or resource configs with the testkit fake Kimi services/);
});

await test('a hand-written Remote Control relay counts everywhere except the tunnel client\'s own protocol tests', () => {
  const relay = [
    "const target = pathname.endsWith('/v1/remote/create') ? management : http;",
    "ws.send(JSON.stringify({ type: 'register_ack', payload: { success: true } }));",
    "socket.send(JSON.stringify({ request_id: 'r1', type: 'request', is_last: true, body_base64: raw }));",
    "response.writeHead(204, { 'Set-Cookie': 'rc_session=one; Path=/' });",
  ].join('\n');
  const counts = countLegacyDoubles([
    { file: 'packages/kap-server/test/remoteControl.test.ts', text: relay },
    { file: 'packages/remote-control/test/remote-control.test.ts', text: relay },
    {
      file: 'apps/desktop/tests/main/remote-control.test.ts',
      text: "const relay = await startRemoteControlRelay();\nexpect(relay.requests().map((r) => r.pathname)).toEqual(['/auth/exchange']);\nexpect(r.cookie).toBe('rc_session=session-1');",
    },
  ]);
  assert.deepEqual(counts['remote-control-relay-stub'], { 'packages/kap-server/test/remoteControl.test.ts': 4 });
  for (const reason of REMOTE_CONTROL_CLIENT_PROTOCOL_TESTS.values()) assert.ok(reason.length > 0);
  const added = formatReport(compareCounts({}, counts)).join('\n');
  assert.match(added, /instead: start the testkit fake Remote Control relay/);
});

await test('a legacy double fails with the testkit alternative and cannot get a new allowance', () => {
  const baseline = { 'inline-openai-stream': { 'packages/klient/test/a.test.ts': 2 } };
  const added = formatReport(compareCounts(baseline, {
    'inline-openai-stream': { 'packages/klient/test/a.test.ts': 2, 'packages/klient/test/b.test.ts': 1 },
  })).join('\n');
  assert.match(added, /inline-openai-stream in packages\/klient\/test\/b\.test\.ts: 0 → 1/);
  assert.match(added, /instead: script the reply with the testkit fake model/);
  assert.deepEqual(formatReport(compareCounts({}, {})), []);
  assert.equal(retiredTestPath('scripts/checks/baselines/test-doubles.json'), true);
});

await test('a hand-built MCP server counts in every test, while spying on the SDK classes does not', () => {
  const counts = countLegacyDoubles([
    {
      file: 'packages/agent-core-v2/test/mcpCore/fixtures/echo-server.mjs',
      text: "const server = new McpServer({ name: 'echo', version: '0' });\nawait server.connect(new StdioServerTransport());",
    },
    {
      file: 'packages/kap-server/test/mcp.test.ts',
      text: 'const http = new StreamableHTTPServerTransport({});\nconst sse = new SSEServerTransport(path, res);',
    },
    {
      file: 'apps/desktop/tests/main/browser/browser-mcp.test.ts',
      text: "vi.spyOn(StreamableHTTPServerTransport.prototype, 'handleRequest');",
    },
  ]);
  assert.deepEqual(counts['mcp-server-stub'], {
    'packages/agent-core-v2/test/mcpCore/fixtures/echo-server.mjs': 2,
    'packages/kap-server/test/mcp.test.ts': 2,
  });
  const added = formatReport(compareCounts({}, counts)).join('\n');
  assert.match(added, /instead: start fake MCP servers with the testkit/);
});

await test('a hand-written plugin marketplace catalog counts unless the file is a marketplace client protocol test', () => {
  const stub = [
    "if (url === CATALOG_URL) return new Response(JSON.stringify(catalog), { status: 200 });",
    "vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ plugins: [entry] }))));",
    'response.end(JSON.stringify(marketplace));',
  ].join('\n');
  const counts = countLegacyDoubles([
    { file: 'packages/kap-server/test/plugins.test.ts', text: stub },
    { file: 'packages/agent-core-v2/test/features/plugin/app/manager.test.ts', text: stub },
    { file: 'apps/kimi-code/test/utils/plugin-marketplace.test.ts', text: stub },
    {
      file: 'apps/kimi-code/test/tui/commands/plugins-capability.test.ts',
      text: "services.pluginMarketplace({ plugins: [entry] });\nawait writeFile(path, JSON.stringify({ plugins: [entry] }));\nreturn new Response(JSON.stringify(CATALOG));",
    },
  ]);
  assert.deepEqual(counts['plugin-marketplace-stub'], { 'packages/kap-server/test/plugins.test.ts': 3 });
  for (const reason of PLUGIN_MARKETPLACE_CLIENT_PROTOCOL_TESTS.values()) assert.ok(reason.length > 0);
  const added = formatReport(compareCounts({}, counts)).join('\n');
  assert.match(added, /instead: script the catalog and plugin archives with the testkit fake Kimi services/);
});

await test('a hand-written CONNECT proxy counts unless the file is the proxy dispatcher\'s own test', () => {
  const proxy = "server.on('connect', (request, client) => {\n  client.write('HTTP/1.1 200 Connection Established\\r\\n\\r\\n');\n});";
  const counts = countLegacyDoubles([
    { file: 'packages/kap-server/test/feedback.e2e.test.ts', text: proxy },
    { file: 'packages/agent-core-v2/test/_base/utils/proxy.test.ts', text: proxy },
    { file: 'packages/remote-control/test/remote-control.test.ts', text: "const proxy = await startHttpProxy();\nexpect(proxy.targets()).toEqual(['relay.example.test:443']);" },
  ]);
  assert.deepEqual(counts['http-proxy-stub'], { 'packages/kap-server/test/feedback.e2e.test.ts': 1 });
  for (const reason of PROXY_CLIENT_PROTOCOL_TESTS.values()) assert.ok(reason.length > 0);
  const added = formatReport(compareCounts({}, counts)).join('\n');
  assert.match(added, /instead: start the testkit fake HTTP proxy/);
});

await test('a hand-built response counts in a test that feeds the models.dev upstream, while the fake catalog and an unreachable catalog do not', () => {
  const stub = [
    'function catalogFetchOk(): typeof fetch {',
    '  return (async () => new Response(JSON.stringify(CATALOG))) as unknown as typeof fetch;',
    '}',
    'setModelsDevUpstreamForTest({ fetchImpl: catalogFetchOk() });',
    'setModelsDevUpstreamForTest({ fetchImpl: async () => Response.json({ example: { id: \'example\', models: {} } }) });',
    'setModelsDevUpstreamForTest({ fetchImpl: catalog.fetch });',
    'setModelsDevUpstreamForTest({ fetchImpl: (async () => { throw new Error(\'network down\'); }) as unknown as typeof fetch });',
  ].join('\n');
  const counts = countLegacyDoubles([
    { file: 'packages/kap-server/test/modelCatalogCatalog.test.ts', text: stub },
    { file: 'packages/agent-core-v2/test/features/providerCatalog/config/modelsDevImport.test.ts', text: stub },
    { file: 'packages/node-sdk/test/catalog.test.ts', text: "const fetchMock = vi.fn(async () => new Response(JSON.stringify(body)));" },
    {
      file: 'apps/kimi-code/test/cli/provider.test.ts',
      text: "const catalog = createModelCatalog();\nsetModelsDevUpstreamForTest({ fetchImpl: catalog.fetch });\nsetModelsDevUpstreamForTest({ fetchImpl: (async () => { throw new Error('offline'); }) as never });",
    },
  ]);
  assert.deepEqual(counts['model-catalog-stub'], { 'packages/kap-server/test/modelCatalogCatalog.test.ts': 2 });
  for (const reason of MODEL_CATALOG_CLIENT_PROTOCOL_TESTS.values()) assert.ok(reason.length > 0);
  const added = formatReport(compareCounts({}, counts)).join('\n');
  assert.match(added, /instead: serve models.dev or custom registry catalogs with the testkit fake model catalog/);
});

await test('retired runners, their helpers and frozen allowances cannot return', () => {
  for (const file of [
    'packages/server-e2e/package.json',
    'packages/klient/test/e2e/harness/client.ts',
    'apps/kimi-code/test/e2e/new.test.ts',
    'apps/desktop/e2e/one.spec.ts',
    'apps/desktop/test/e2e/support.ts',
    'apps/desktop/scripts/e2e-lint-plugin.mjs',
    'packages/agent-core-v2/test/harness/scripted-generate.ts',
    'packages/klient/test/legacy-server-settings.test.ts',
    '.github/workflows/desktop-e2e.yml',
    'scripts/checks/baselines/test-doubles.json',
    'tests/quarantine.yaml',
  ]) assert.equal(retiredTestPath(file), true, file);
  for (const file of ['tests/e2e/scenarios/turn/send.spec.ts', 'packages/klient/test/invalid-input-matrix.test.ts', 'packages/migration-legacy/test/import.test.ts']) {
    assert.equal(retiredTestPath(file), false, file);
  }
});

await test('moving a retired client, startup flag or model outside its old directory still fails', () => {
  for (const [file, text, match] of [
    ['apps/kimi-code/test/cli/export.test.ts', "process.env['KIMI_E2E'] === '1'", 'KIMI_E2E'],
    ['apps/kimi-code/package.json', '{"scripts":{"smoke":"KIMI_E2E_REAL=1 vitest run"}}', 'KIMI_E2E_REAL'],
    ['packages/klient/test/sessions.test.ts', 'new DaemonClient({ baseUrl })', 'DaemonClient'],
    ['packages/klient/test/resume.test.ts', 'const reachable = await daemonReachable()', 'daemonReachable'],
    ['packages/klient/vitest.config.ts', "reporters: ['./test/e2e/legacy/report/vitest-reporter.ts']", 'test/e2e/legacy'],
    ['.github/workflows/ci.yml', 'run: pnpm vitest run packages/klient/test/e2e/legacy/client.test.ts', 'test/e2e/legacy'],
    ['packages/agent-core-v2/test/harness/agent.ts', 'this.scriptedGenerate.mockNextProviderResponse(input)', 'mockNextProviderResponse'],
    ['packages/agent-core-v2/test/agent/turn.test.ts', 'agent.mockNextResponse(step)', 'mockNextResponse'],
    ['apps/desktop/package.json', '{"scripts":{"e2e":"node e2e/run.mjs"}}', 'e2e/run.mjs'],
    ['apps/desktop/tests/main/model.test.ts', 'const model = await startStubModel()', 'startStubModel'],
  ]) assert.equal(retiredTestReference(file, text), match, file);
  for (const [file, text] of [
    ['apps/kimi-code/test/cli/live-harness-turn.ts', 'process.env.KIMI_E2E_MODEL ?? process.env.KIMI_E2E_PROMPT'],
    ['tests/scenarios/run-v1.mjs', 'const target = env.KIMI_SERVER_URL'],
    ['packages/agent-core-v2/test/agent/turn.test.ts', 'model.script(say("hi"))'],
    ['apps/desktop/tests/main/model.test.ts', 'const stubModelService = vi.fn()'],
    ['.github/workflows/e2e.yml', 'run: pnpm exec playwright test tests/e2e/scenarios'],
    ['packages/klient/src/other.ts', 'class DaemonClient {}'],
  ]) assert.equal(retiredTestReference(file, text), undefined, file);
});
