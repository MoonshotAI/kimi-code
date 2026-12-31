import { join } from 'node:path';

import { gate, readMcpCalls, startFakeMcpHttpServer, until } from '@moonshot-ai/testkit/fixtures';
import { batch, call, say, selectTools } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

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
