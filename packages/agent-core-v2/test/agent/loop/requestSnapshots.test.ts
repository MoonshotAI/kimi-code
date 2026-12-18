import { call, say, withUsage } from '@moonshot-ai/testkit/model';
import type { ViewMessage } from '@moonshot-ai/testkit/model';
import type { Message } from '@moonshot-ai/core/llm/message';
import { describe, expect, it } from 'vitest';

import { IAgentLoopService } from '#/agent/loop/loop';
import { collectLoopRequestSnapshots } from '#/agent/loop/requestSnapshots';
import type { AgentCoreTool } from '#/agent/toolExecutor/toolExecutor';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import type { WireRecord } from '#/wire/record';

import { permissionModeServices, testkitAgentFixtures, type TestAgentContext, type TestkitAgentFixtures } from '../../harness';
import { stubNativeTool } from '../../tools/fixtures/execute-tool';
import { submitPromptTurn } from './stubs';

const itWithTestkit = it.extend<TestkitAgentFixtures>(testkitAgentFixtures(permissionModeServices('yolo')));

const lookupTool: AgentCoreTool = stubNativeTool({
  name: 'Lookup',
  description: 'Look up a short test value.',
  parameters: { type: 'object', properties: { query: { type: 'string' } } },
  prepared: { approvalRule: 'Lookup' },
  execute: async () => ({ output: 'lookup-result' }),
});

function wireRecords(agent: TestAgentContext): WireRecord[] {
  return agent.allEvents
    .filter((entry) => entry.type === '[wire]')
    .map((entry) => ({ ...(entry.args as Record<string, unknown>), type: entry.event }) as WireRecord);
}

function textOf(message: Message): string {
  return message.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('');
}

function shapeOfMessage(message: Message): { role: string; text: string; calls: readonly string[]; callId?: string } {
  return {
    role: message.role,
    text: textOf(message),
    calls: message.role === 'assistant' ? message.toolCalls.map((entry) => entry.id) : [],
    ...(message.role === 'tool' ? { callId: message.toolCallId } : {}),
  };
}

function shapeOfView(message: ViewMessage): { role: string; text: string; calls: readonly string[]; callId?: string } {
  return {
    role: message.role,
    text: message.text,
    calls: message.calls.map((entry) => entry.id),
    ...(message.callId === undefined ? {} : { callId: message.callId }),
  };
}

async function runTurn(agent: TestAgentContext, text: string): Promise<void> {
  const { turn } = submitPromptTurn(agent.get(IAgentLoopService), {
    role: 'user',
    content: [{ type: 'text', text }],
    attributes: { origin: { kind: 'user' } },
  });
  await expect(turn.result).resolves.toMatchObject({ type: 'completed' });
}

describe('collectLoopRequestSnapshots', () => {
  itWithTestkit('rebuilds the messages each request sent from the wire records', async ({ agent, model }) => {
    await agent.restorePersisted();
    agent.get(IAgentLoopService).update({ activeToolNames: ['Lookup'] });
    agent.get(IAgentToolRegistryService).register(lookupTool);
    model.script(
      withUsage({ input: 120, output: 8 }, call('Lookup', { query: 'moon' }, { id: 'call_1', invalid: true })),
      withUsage({ input: 160, output: 4 }, say('found it')),
      withUsage({ input: 190, output: 3 }, say('second answer')),
    );

    await runTurn(agent, 'look up the moon');
    await runTurn(agent, 'and again');

    const snapshots = collectLoopRequestSnapshots(wireRecords(agent));
    const requests = model.requests();
    expect(snapshots.map(({ kind, turnId, step, status }) => ({ kind, turnId, step, status }))).toEqual([
      { kind: 'turn', turnId: 0, step: 1, status: 'completed' },
      { kind: 'turn', turnId: 0, step: 2, status: 'completed' },
      { kind: 'turn', turnId: 1, step: 1, status: 'completed' },
    ]);
    expect(snapshots.map((snapshot) => snapshot.messages.map(shapeOfMessage))).toEqual(
      requests.map((request) => request.view.messages.filter((message) => message.role !== 'system').map(shapeOfView)),
    );
    expect(snapshots.map((snapshot) => snapshot.tools.map((tool) => tool.name))).toEqual(
      requests.map((request) => request.view.tools.map((tool) => tool.name)),
    );
    expect(snapshots.map((snapshot) => snapshot.toolsFromRequest)).toEqual([true, false, false]);
    expect(snapshots.map((snapshot) => snapshot.usage?.output)).toEqual([8, 4, 3]);
    expect(snapshots.map((snapshot) => (snapshot.reply === undefined ? undefined : textOf(snapshot.reply)))).toEqual([
      '',
      'found it',
      'second answer',
    ]);
    expect(snapshots[0]?.reply?.role === 'assistant' ? snapshots[0].reply.toolCalls.map((entry) => entry.id) : []).toEqual([
      'call_1',
    ]);
  });

  itWithTestkit('reuses one message object for a message that later requests send again', async ({ agent, model }) => {
    await agent.restorePersisted();
    model.script(say('first answer'), say('second answer'));

    await runTurn(agent, 'first');
    await runTurn(agent, 'second');

    const [first, second] = collectLoopRequestSnapshots(wireRecords(agent));
    expect(second?.messages.map(shapeOfMessage)).toEqual([
      { role: 'user', text: 'first', calls: [] },
      { role: 'assistant', text: 'first answer', calls: [] },
      { role: 'user', text: 'second', calls: [] },
    ]);
    expect(second?.messages[0]).toBe(first?.messages[0]);
    expect(second?.messages[1]).toBe(first?.reply);
  });

  itWithTestkit('drops the requests of a cleared conversation', async ({ agent, model }) => {
    await agent.restorePersisted();
    model.script(say('before clear'), say('after clear'));

    await runTurn(agent, 'first');
    const records = wireRecords(agent);
    await runTurn(agent, 'second');
    const all = wireRecords(agent);
    const cleared = [...records, { type: 'context.clear', agentId: 'main' } as WireRecord, ...all.slice(records.length)];

    const snapshots = collectLoopRequestSnapshots(cleared);
    expect(snapshots.map(({ turnId }) => turnId)).toEqual([1]);
    expect(snapshots[0]?.messages.map(shapeOfMessage)).toEqual([
      { role: 'user', text: 'second', calls: [] },
    ]);
  });
});
