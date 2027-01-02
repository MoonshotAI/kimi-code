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

await test('isCheckedFile includes test support code and skips the shared kit', () => {
  assert.equal(isCheckedFile('packages/kap-server/test/sessions.test.ts'), true);
  assert.equal(isCheckedFile('tests/e2e/scenarios/conversation/chinese-prompt-and-reply.spec.ts'), true);
  assert.equal(isCheckedFile('tests/scenarios/support/scenario.ts'), true);
  assert.equal(isCheckedFile('packages/kap-server/src/server.ts'), false);
  assert.equal(isCheckedFile('packages/testkit/test/model.test.ts'), false);
  assert.equal(isCheckedFile('packages/agent-core-v2/test/harness/agent.ts'), true);
  assert.equal(isCheckedFile('tests/e2e/README.md'), false);
  assert.equal(isCheckedFile('scripts/checks/test-doubles.test.mjs'), false);
});

await test('countLegacyDoubles counts each legacy double per file', () => {
  const counts = countLegacyDoubles([
    { file: 'packages/klient/test/e2e/matrix.test.ts', text: "object: 'chat.completion.chunk'" },
    { file: 'packages/core/test/llm/openai/fixtures/transport/stream-text.ts', text: "object: 'chat.completion.chunk'" },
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
    { file: 'packages/agent-core-v2/test/features/sessionTitle/titleClient.test.ts', text: stub },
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
    {
      file: 'packages/kap-server/test/uiPlugins.test.ts',
      text: "fetch('/api/v1/plugins/sample/net:fetch', { body: JSON.stringify({ url: 'https://api.example.com', body_base64: 'AQID' }) });",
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

await test('unified service rules cover helpers, examples and harnesses outside test entry files', () => {
  for (const file of [
    'packages/klient/examples/kimi-select-tools.ts',
    'apps/kimi-code/scripts/smoke.mjs',
    'packages/agent-core-v2/test/harness/provider.ts',
    'tests/support/oauth.py',
    'packages/example/src/client.integration.ts',
    'apps/demo/src/__mocks__/auth.ts',
    'apps/desktop/fixtures/mcp.cjs',
  ]) {
    assert.ok(isCheckedFile(file), file);
    assert.equal(countLegacyDoubles([{ file, text: "res.end('chat.completion.chunk')" }])['inline-openai-stream'][file], 1);
  }
});

await test('the bare JSON, SSE and aliases used by old model servers are caught', () => {
  const file = 'packages/agent-core-v2/test/features/media/mediaResolver.test.ts';
  for (const text of [
    "Response.json({ object: 'chat.completion', choices: [] })",
    'new Response(`{"object":"chat.completion"}`)',
    'res.end(JSON.stringify({ choices: [{ finish_reason: "stop" }] }))',
    "const events = [{ type: 'content_block_delta' }]; return new Response(stream(events))",
    "res.write('data: response.output_text.delta')",
    "response.end('data: [DONE]')",
  ]) assert.ok(countLegacyDoubles([{ file, text }])['model-reply-stub']?.[file], text);
});

await test('handwritten stdio and HTTP issuers cannot sidestep the SDK server rule', () => {
  const file = 'packages/agent-core-v2/test/mcpCore/oauth/service.test.ts';
  for (const text of [
    "import { McpServer as Stub } from 'sdk'; new Stub({})",
    "new sdk.StdioServerTransport ()",
    "if (msg.method === 'tools/list') process.stdout.write(JSON.stringify({jsonrpc: '2.0'}))",
    "createHttpServer((req, res) => { if (req.url === '/register') res.end(JSON.stringify(metadata)) })",
    "const server = createServer(handle); if (path === '/token') res.end(JSON.stringify({error: 'invalid_grant'}))",
  ]) assert.ok(countLegacyDoubles([{ file, text }])['mcp-server-stub']?.[file], text);
});

await test('account, search, upload, catalog and GitHub behavior stays in testkit', () => {
  const file = 'packages/account/test/login-helper.ts';
  for (const text of [
    "new Response(JSON.stringify({ access_token: 'user', refresh_token: 'next' }))",
    "Response.json({ device_code: 'pending' })",
    "new Response(JSON.stringify({ data: [{ id: 'k', limit: { context: 20 } }] }))",
    "const reply = { name: 'effort_switch_confirm', config: rules }; new Response(JSON.stringify(reply))",
    "vi.fn().mockResolvedValue({ json: async () => ({search_results: []}) })",
    "Response.json({upload:{parts:[{part_number:1}]}})",
    "if (url.includes('/storage/')) { if (attempt === 1) return new Response('busy', { status: 503 }) }",
  ]) assert.ok(countLegacyDoubles([{ file, text }])['managed-account-stub']?.[file], text);
  assert.ok(countLegacyDoubles([{ file, text: "new Response('tag:github.com,2008:Grit::Commit/sha')" }])['github-plugin-stub'][file]);
});

await test('protocol client exceptions cover just their own file and service', () => {
  const text = "res.end(JSON.stringify({ method: 'chat_title' }))";
  assert.deepEqual(countLegacyDoubles([{ file: 'packages/agent-core-v2/test/features/sessionTitle/titleClient.test.ts', text }]), {});
  for (const file of ['packages/account/test/other.test.ts', 'packages/agent-core-v2/test/features/sessionTitle/titleClient.test.ts.mock.ts']) {
    assert.ok(countLegacyDoubles([{ file, text }])['kimi-service-stub'][file]);
  }
  const file = 'packages/agent-core-v2/test/features/sessionTitle/titleClient.test.ts';
  assert.ok(countLegacyDoubles([{ file, text: 'new McpServer({})' }])['mcp-server-stub'][file]);
});

await test('normal consumers, request assertions and protocol snapshots are not fake servers', () => {
  const file = 'packages/account/test/consumer.test.ts';
  for (const text of [
    "expect(await response.json()).toEqual({ access_token: value, expires_in: 60 })",
    "account.accountReply('refresh', { status: 200, body: {access_token: 'token'} })",
    "const account = createKimiServices({managedModels: [{limit: {context: 42}}]}); vi.stubGlobal('fetch', account.fetch)",
    "expect(event.type).toBe('content_block_delta')",
    "expect(request.method).toBe('tools/call'); expect(request.jsonrpc).toBe('2.0')",
    "new Response(null, {status: 404}); expect(model.limit).toEqual({context: 100})",
    "vi.spyOn(sdk.McpServer.prototype, 'connect')",
  ]) assert.deepEqual(countLegacyDoubles([{ file, text }]), {}, text);
});

await test('raw HTTP listeners and resource downloads have fixture alternatives', () => {
  const file = 'packages/kap-server/test/extra.test.ts';
  const listener = "import { createServer } from 'node:http'; const s = createServer(handler)";
  const mock = "const archive = zipDirectory(root); const url = 'https://test/demo.zip'; new Response(buffer)";
  const cdn = "const base = 'https://cdn.kimi.com/webbridge/'; const statusSequence = []; new Response(bytes)";
  assert.ok(countLegacyDoubles([{ file, text: listener }])['http-test-service'][file]);
  for (const text of [mock, cdn]) assert.ok(countLegacyDoubles([{ file, text }])['asset-download-stub'][file]);
  assert.deepEqual(countLegacyDoubles([
    { file, text: listener.replace('node:http', 'node:net') },
    { file, text: 'await startHttpFixture(listener); const asset = createAssetDownload(bytes)' },
    { file, text: "const downloads = ['file.zip']; const icon = new Response(new Uint8Array([1]))" },
  ]), {});
});

await test('an HTTP alias, a raw MCP handler and an abbreviated chat reply still count', () => {
  const file = 'tests/helpers/provider.ts';
  for (const [rule, text] of [
    ['http-test-service', "import { createServer as serve } from 'node:http'; serve(handler)"],
    ['http-test-service', "const { createServer: listen } = require('http'); listen(handler)"],
    ['mcp-server-stub', "startHttpFixture((req, res) => { if (req.method === 'tools/list') res.end(JSON.stringify({ jsonrpc: '2.0', result: {} })) })"],
    ['model-reply-stub', "Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] })"],
  ]) assert.ok(countLegacyDoubles([{ file, text }])[rule]?.[file], text);
});

await test('unrelated responses do not turn assertions and testkit inputs into service implementations', () => {
  const file = 'packages/account/test/mixed.test.ts';
  const text = [
    "const asset = new Response('icon')",
    "expect(event.type).toBe('content_block_delta')",
    "expect(data).toMatchObject({ device_code: 'code', search_results: [] })",
    "const services = createKimiServices({ managedModels: [{ limit: { context: 100 } }] })",
    "services.accountReply('refresh', { status: 200, body: { access_token: 'next', expires_in: 100 } })",
    "openDialog({ choices: [{ label: 'Approve' }] }); display({ message: { role: 'assistant' } })",
  ].join(';\n');
  assert.deepEqual(countLegacyDoubles([{ file, text }]), {});
  const added = text + "; Response.json({ device_code: 'hand-written' })";
  assert.ok(countLegacyDoubles([{ file, text: added }])['managed-account-stub']?.[file]);
  const net = "import type { IncomingMessage } from 'node:http'; import { createServer as listen } from 'node:net'; listen(handler)";
  assert.deepEqual(countLegacyDoubles([{ file, text: net }]), {});
});
