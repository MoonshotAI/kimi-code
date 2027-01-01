import { join } from 'node:path';

import { gate, readMcpCalls, startFakeMcpHttpServer, until } from '@moonshot-ai/testkit/fixtures';
import { batch, call, say, selectTools, type ModelRequest } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import { MergedMcpConnectionView } from '#/features/mcp/session/mergedConnectionView';
import { MCP_SOURCE_PRIORITY } from '#/features/mcp/session/mcpSource';
import { ISessionMcpHandle } from '#/features/mcp/session/sessionMcpHandle';
import { McpConnectionManager } from '#/mcpCore/connection-manager';

import { openTestAgent, permissionModeServices, sessionService } from '../../harness';

const test = base.extend<HomeFixtures & ModelFixtures>({ ...homeFixtures(), ...modelFixtures() });

test('writes to the right notebook before and after a second MCP server offers the same tool', async ({
  model, testHome, onTestFinished,
}) => {
  const redStarted = gate();
  const releaseRed = gate();
  const log = (name: string) => join(testHome.root, `${name}.jsonl`);
  const notebook = async (name: string) => {
    const server = await startFakeMcpHttpServer({
      name,
      callLog: log(name),
      tools: [{
        name: 'append',
        inputSchema: { properties: { text: { type: 'string' } }, required: ['text'] },
        reply: `saved by ${name}`,
      }],
      async intercept(request) {
        if (name === 'red' && request.rpcMethods.includes('initialize')) {
          redStarted.open();
          await releaseRed.wait();
        }
        return undefined;
      },
    });
    onTestFinished(() => server.close());
    return { transport: 'http' as const, url: server.url, deferred: true };
  };

  const red = await notebook('red');
  const blue = await notebook('blue');
  const manager = new McpConnectionManager();
  onTestFinished(() => manager.shutdown());
  const ready = manager.connectAll({ red, blue });
  onTestFinished(() => releaseRed.open());
  await until('blue connected while red is initializing', () =>
    redStarted.isOpen && manager.get('blue')?.status === 'connected',
  );

  const agent = await openTestAgent(
    { model, initialConfig: { mcp: { startupWaitMs: 0 } } },
    permissionModeServices('yolo'),
    sessionService(ISessionMcpHandle, { _serviceBrand: undefined, ready, connectionManager: manager }),
  );
  onTestFinished(() => agent.dispose());

  const append = (name: string, text: string) => call(`mcp__${name}__append`, { text }, { id: text });
  const receipts = (id: string) => model.requests('main').at(-1)!.view.messages
    .filter((message) => message.role === 'tool' && message.callId === id)
    .map((message) => message.text.replace(/^Wall time: [\d.]+ seconds\n/, '').trim());

  model.script(selectTools('mcp__blue__append'), append('blue', 'first'), say('Done.'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Add first to blue.' }] });
  await agent.untilTurnEnd();
  expect(receipts('first')).toEqual(['saved by blue']);
  expect(await readMcpCalls(log('red'))).toEqual([]);
  const first = { server: 'blue', tool: 'append', arguments: { text: 'first' } };
  expect(await readMcpCalls(log('blue'))).toEqual([first]);

  releaseRed.open();
  await ready;
  model.script(
    selectTools('mcp__red__append'),
    batch(append('red', 'second'), append('blue', 'third')),
    say('Done.'),
  );
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Add second to red and third to blue.' }] });
  await agent.untilTurnEnd();
  expect(receipts('second')).toEqual(['saved by red']);
  expect(receipts('third')).toEqual(['saved by blue']);
  expect(await readMcpCalls(log('red'))).toEqual([
    { server: 'red', tool: 'append', arguments: { text: 'second' } },
  ]);
  expect(await readMcpCalls(log('blue'))).toEqual([
    first,
    { server: 'blue', tool: 'append', arguments: { text: 'third' } },
  ]);
});

test('keeps the other notebook writable and uses the new append field after a live MCP update', async ({
  model, testHome, onTestFinished,
}) => {
  const appendDefinition = (key: string) => ({
    inputSchema: { properties: { [key]: { type: 'string' } }, required: [key] },
    reply: { text: { argument: key } },
  });
  const log = (name: string) => join(testHome.root, `${name}.jsonl`);
  const notebook = async (name: string) => {
    const server = await startFakeMcpHttpServer({
      name,
      callLog: log(name),
      tools: [{ name: 'append', ...appendDefinition('text') }],
    });
    onTestFinished(() => server.close());
    return server;
  };
  const red = await notebook('red');
  const blue = await notebook('blue');
  const servers = {
    red: { transport: 'http', url: red.url, deferred: true },
    blue: { transport: 'http', url: blue.url, deferred: true },
  } as const;
  const manager = new McpConnectionManager();
  onTestFinished(() => manager.shutdown());
  // Exercise the session's notification path without reconnecting either server.
  const view = new MergedMcpConnectionView();
  onTestFinished(() => view.dispose());
  view.addLayer({ id: 'user', priority: MCP_SOURCE_PRIORITY.user, view: manager });
  view.setEffectiveEntries(servers);
  const ready = manager.connectAll(servers);
  await ready;
  const agent = await openTestAgent(
    { model },
    permissionModeServices('yolo'),
    sessionService(ISessionMcpHandle, { _serviceBrand: undefined, ready, connectionManager: view }),
  );
  onTestFinished(() => agent.dispose());

  const redTool = 'mcp__red__append';
  const blueTool = 'mcp__blue__append';
  const field = (request: ModelRequest, name: string) => {
    const tool = request.view.loadedTools?.find((candidate) => candidate.name === name);
    const parameters = tool?.parameters as { required?: string[] } | undefined;
    return parameters?.required?.[0];
  };
  model.script(selectTools(redTool, blueTool), say('Ready.'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Prepare to write to both notebooks.' }] });
  await agent.untilTurnEnd();
  const before = model.requests('main').at(-1)!;
  expect(field(before, redTool)).toBe('text');
  expect(field(before, blueTool)).toBe('text');

  const refreshed = gate();
  onTestFinished(manager.onStatusChange((entry) => {
    if (entry.name === 'red' && entry.status === 'connected') refreshed.open();
  }));
  red.updateTool('append', appendDefinition('body'));
  await until('red refreshed its tool list', () => refreshed.isOpen);

  // Choose the argument from the definition the model actually received.
  const append = (name: string, text: string) => (request: ModelRequest) => {
    const key = field(request, name);
    if (!key) throw new Error(`Missing append argument for ${name}`);
    return call(name, { [key]: text }, { id: text });
  };
  const next = model.requests('main').length;
  model.script(append(blueTool, 'draft'), selectTools(redTool), append(redTool, 'final'), say('Done.'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Add draft to blue and final to red.' }] });
  await agent.untilTurnEnd();

  const latest = model.requests('main').at(-1)!;
  const receipts = (id: string) => latest.view.messages
    .filter((message) => message.role === 'tool' && message.callId === id)
    .map((message) => message.text.replace(/^Wall time: [\d.]+ seconds\n/, '').trim());
  expect(receipts('draft')).toEqual(['draft']);
  expect(receipts('final')).toEqual(['final']);
  expect(await readMcpCalls(log('blue'))).toEqual([
    { server: 'blue', tool: 'append', arguments: { text: 'draft' } },
  ]);
  expect(await readMcpCalls(log('red'))).toEqual([
    { server: 'red', tool: 'append', arguments: { body: 'final' } },
  ]);
  expect(field(model.requests('main')[next]!, redTool)).not.toBe('text');
  expect(field(latest, redTool)).toBe('body');
  expect(field(latest, blueTool)).toBe('text');
});
