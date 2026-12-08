import { say } from '@moonshot-ai/testkit/model';
import { expect, test as base, vi } from 'vitest';

import { testkitAgentFixtures, type TestAgentContext, type TestkitAgentFixtures } from '../../harness';

import { ContextClear } from '#/agent/contextMemory/contextEvents';
import {
  AGENT_LLM_EXCHANGES_RECORD_KEY,
  IAgentLlmExchangeLogService,
} from '#/agent/llmExchange/llmExchange';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IEventBus } from '#/app/event/eventBus';
import { CONTEXT_INSPECTOR_FLAG_ENV } from '#/features/tokenCounting/flag';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';

const test = base.extend<TestkitAgentFixtures>(testkitAgentFixtures());

const completed = expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) });

async function ask(agent: TestAgentContext, text: string): Promise<void> {
  await agent.rpc.prompt({ input: [{ type: 'text', text }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);
}

function publishContextClear(agent: TestAgentContext): void {
  const { agentContext } = agent;
  agent.get(IEventBus).publish(new ContextClear({ agentId: agentContext.agentId }), agentContext);
}

async function ledgerEntryTypes(agent: TestAgentContext): Promise<string[]> {
  await agent.get(IAgentLlmExchangeLogService).readExchanges();
  const store = agent.get(IAppendLogStore);
  const scope = agent.get(IAgentScopeContext).scope();
  const types: string[] = [];
  for await (const entry of store.read<{ readonly type: string }>(scope, AGENT_LLM_EXCHANGES_RECORD_KEY)) {
    types.push(entry.type);
  }
  return types;
}

function withoutChunks(types: readonly string[]): string[] {
  return types.filter((type) => type !== 'chunk');
}

async function recordedUserTexts(agent: TestAgentContext): Promise<string[][]> {
  const exchanges = await agent.get(IAgentLlmExchangeLogService).readExchanges();
  return exchanges.map((exchange) =>
    exchange.messages
      .filter((message) => message.role === 'user')
      .flatMap((message) => message.content.flatMap((part) => (part.type === 'text' ? [part.text] : []))),
  );
}

test('writes nothing to the exchange ledger while the context inspector flag is off', async ({ agent, model }) => {
  vi.stubEnv(CONTEXT_INSPECTOR_FLAG_ENV, undefined);
  model.script(say('First answer.'), say('Second answer.'));
  await ask(agent, 'first');
  await ask(agent, 'second');
  await agent.rpc.undoHistory({ count: 1 });
  publishContextClear(agent);

  expect(await ledgerEntryTypes(agent)).toEqual([]);
  expect(await agent.get(IAgentLlmExchangeLogService).readExchanges()).toEqual([]);
});

test('starts recording with the next request once the flag is switched on mid-session', async ({ agent, model }) => {
  vi.stubEnv(CONTEXT_INSPECTOR_FLAG_ENV, undefined);
  model.script(say('First answer.'), say('Second answer.'));
  await ask(agent, 'first');
  vi.stubEnv(CONTEXT_INSPECTOR_FLAG_ENV, '1');
  await ask(agent, 'second');

  expect(withoutChunks(await ledgerEntryTypes(agent))).toEqual(['exchange']);
  expect(await recordedUserTexts(agent)).toEqual([['first', 'second']]);
});

test('still records undo and clear for a ledger written before the flag was switched off', async ({ agent, model }) => {
  vi.stubEnv(CONTEXT_INSPECTOR_FLAG_ENV, '1');
  model.script(say('First answer.'), say('Second answer.'));
  await ask(agent, 'first');
  await ask(agent, 'second');
  vi.stubEnv(CONTEXT_INSPECTOR_FLAG_ENV, '0');

  await agent.rpc.undoHistory({ count: 1 });
  expect(withoutChunks(await ledgerEntryTypes(agent))).toEqual(['exchange', 'exchange', 'undo']);

  publishContextClear(agent);
  expect(withoutChunks(await ledgerEntryTypes(agent))).toEqual(['exchange', 'exchange', 'undo', 'clear']);
  expect(await recordedUserTexts(agent)).toEqual([]);
});
