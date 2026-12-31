import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { startFakeMcpHttpServer, writeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { call, fakeModelConfig, say } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { afterEach, expect, test as base } from 'vitest';

import { bootstrap, ensureMainAgentHandle, IAgentLoopService, ISessionManager, logSeed, resolveLoggingConfig, type Scope } from '#/index';
import { stubClientIdentity } from '../../app/bootstrap/stubs';

const test = base.extend<ModelFixtures & HomeFixtures>({ ...modelFixtures(), ...homeFixtures() });
let app: Scope | undefined;

// The home is removed before onTestFinished runs, and Windows cannot remove a database that is still open.
afterEach(async () => {
  app?.dispose();
  await app?.instantiation.disposeAsync();
  app = undefined;
});

test('only the explicitly trusted tool skips review when reading mcp.json from disk', async ({ model, testHome, onTestFinished }) => {
  const { dataDir, home, workspace } = testHome;
  const server = await startFakeMcpHttpServer({
    tools: [
      { name: 'lookup', annotations: { readOnlyHint: true }, reply: 'Lookup ran.' },
      { name: 'write', annotations: { readOnlyHint: false }, reply: 'Write ran.' },
    ],
  });
  onTestFinished(() => server.close());
  await writeFile(join(dataDir, 'mcp.json'), JSON.stringify({ mcpServers: {
    docs: { url: server.url, trustReadOnlyHint: true, deferred: false },
  } }));
  await model.listen();
  await writeKimiConfig(dataDir, { ...fakeModelConfig(model), defaultPermissionMode: 'auto', promptPrediction: { enabled: false } });
  const env = { KIMI_CODE_SESSION_LOCK: '0', KIMI_CODE_EXPERIMENTAL_AUTO_REVIEW: '1' };
  app = bootstrap(
    { homeDir: dataDir, osHomeDir: home, cwd: workspace, clientIdentity: stubClientIdentity, env },
    logSeed(resolveLoggingConfig({ homeDir: dataDir, env })),
  ).app;
  const binding = { profile: 'agent' };
  const session = await app.accessor.get(ISessionManager).create({ sessionId: 'reads', workDir: workspace, mainAgentBinding: binding });
  const agent = (await ensureMainAgentHandle(session, { binding }))!.accessor;
  const loop = agent.get(IAgentLoopService);
  model.script(call('mcp__docs__lookup', {}), call('mcp__docs__write', {}), say('Done.'));
  model.lane('side').script(say(JSON.stringify({ decision: 'deny', risk: 'high', reason: 'Blocked write.' })));
  void loop.submit({ role: 'user', content: [{ type: 'text', text: 'Look up the document.' }] });
  await loop.settled();
  expect(model.requests('side')).toHaveLength(1);
  expect(model.requests('main').at(-1)!.texts('tool')).toEqual([
    expect.stringContaining('Lookup ran.'),
    expect.stringContaining('Auto Review denied tool "mcp__docs__write"'),
  ]);
  expect(server.requests.filter((r) => r.rpcMethods.includes('tools/call'))).toHaveLength(1);
});
