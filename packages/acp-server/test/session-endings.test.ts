import type { LoadSessionResponse, SessionNotification } from '@agentclientprotocol/sdk';
import { agent, askUserQuestion, bash, say, thinkSigned } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, useNetworkGuard, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, onTestFinished, test as base, vi } from 'vitest';

import { createTestClient } from './_helpers/acpClient';
import { editorFixtures, type EditorFixtures, type SessionUpdate } from './_helpers/editor';

useNetworkGuard();

const test = base.extend<HomeFixtures & ModelFixtures & EditorFixtures>({
  ...homeFixtures(),
  ...modelFixtures(),
  ...editorFixtures(),
});

const T = { timeout: 30_000 };

function lastStatuses(updates: readonly SessionUpdate[]): Map<string, string | null | undefined> {
  const statuses = new Map<string, string | null | undefined>();
  for (const update of updates) {
    if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') continue;
    statuses.set(update.toolCallId, update.status ?? statuses.get(update.toolCallId));
  }
  return statuses;
}

test('ends the running card and takes the open question back when the editor closes the session', T, async ({ openEditor, model }) => {
  const { client, openSession } = await openEditor({ capabilities: { elicitation: { form: {} } } });
  const session = await openSession();
  const asked = vi.fn(() => new Promise(() => {}));
  client.onRequest('elicitation/create', asked);
  model.script(askUserQuestion({ questions: [{ question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }] }));
  const prompt = session.prompt('Ask me.');
  await vi.waitFor(() => { expect(asked).toHaveBeenCalled(); });

  await client.send('session/close', { sessionId: session.id });

  expect(await prompt).toEqual({ stopReason: 'cancelled' });
  expect([...lastStatuses(session.updates()).values()]).toEqual(['failed']);
  await vi.waitFor(() => { expect(client.received.map((message) => message.method)).toContain('$/cancel_request'); });
});

test.for(['session/load', 'session/resume'])('closes a session whose %s is still running', T, async (method, { openEditor, model, testHome }) => {
  const { client, openSession } = await openEditor();
  const { id: sessionId, prompt } = await openSession();
  model.script(say('Hi.'));
  await prompt('Hello.');
  await client.close();
  const reopened = await createTestClient({ homeDir: testHome.dataDir });
  onTestFinished(() => reopened.close());
  await reopened.send('initialize', { protocolVersion: 1, clientCapabilities: {} });

  const opened = reopened.send(method, { sessionId, cwd: testHome.workspace, mcpServers: [] });
  await reopened.send('session/close', { sessionId });

  await opened;
  await expect(reopened.send('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'Again.' }] })).rejects.toThrow('Unknown sessionId');
});

test.for([
  ['allows', 'approve_once', 'completed'],
  ['refuses', 'reject', 'failed'],
] as const)('finishes the card of a sub agent call once the user %s it', T, async ([, optionId, status], { openEditor, model }) => {
  const { client, openSession } = await openEditor();
  const session = await openSession();
  const cards: string[] = [];
  client.onRequest('session/request_permission', (params) => {
    cards.push((params as { toolCall: { toolCallId: string } }).toolCall.toolCallId);
    return { outcome: { outcome: 'selected', optionId } };
  });
  model.lane('subagent').script(bash('echo hi > hi.txt'), say('Tried.'));
  model.script(agent({ prompt: 'Write it.', description: 'Write a file' }), say('Done.'));

  await session.prompt('Delegate.');

  expect(cards).toHaveLength(1);
  expect(lastStatuses(session.updates()).get(cards[0]!)).toBe(status);
});

test('finishes the card of a sub agent call when the turn is cancelled while it runs', T, async ({ openEditor, model }) => {
  const { client, openSession } = await openEditor();
  const session = await openSession();
  const cards: string[] = [];
  client.onRequest('session/request_permission', (params) => {
    cards.push((params as { toolCall: { toolCallId: string } }).toolCall.toolCallId);
    setTimeout(session.cancel, 0);
    return { outcome: { outcome: 'selected', optionId: 'approve_once' } };
  });
  model.lane('subagent').script(bash('sleep 20'));
  model.script(agent({ prompt: 'Wait.', description: 'Wait' }));

  expect(await session.prompt('Delegate.')).toEqual({ stopReason: 'cancelled' });

  await vi.waitFor(() => { expect(lastStatuses(session.updates()).get(cards[0]!)).toBe('failed'); });
});

test('reports the context usage of a forked session', T, async ({ openEditor, model, testHome }) => {
  const { client, openSession } = await openEditor();
  const session = await openSession();
  model.script(say('Hi.'));
  await session.prompt('Hello.');

  const { sessionId } = (await client.send('session/fork', { sessionId: session.id, cwd: testHome.workspace })) as { sessionId: string };

  await vi.waitFor(() => {
    const updates = client.sessionUpdates().map((message) => message.params as SessionNotification);
    expect(updates.filter((update) => update.sessionId === sessionId).map((update) => update.update.sessionUpdate)).toContain('usage_update');
  });
});

test('sends no empty chunks for signed thinking', T, async ({ openEditor, model }) => {
  const { openSession } = await openEditor({ modelOptions: { type: 'anthropic', capabilities: ['thinking'] } });
  const session = await openSession();
  model.script(thinkSigned('Let me see.', 'signature', say('Hi.')));

  await session.prompt('Hello.');

  const texts = session.updates().flatMap((update) =>
    (update.sessionUpdate === 'agent_thought_chunk' || update.sessionUpdate === 'agent_message_chunk') && update.content.type === 'text' ? [update.content.text] : [],
  );
  expect(texts.join('')).toBe('Let me see.Hi.');
  expect(texts).not.toContain('');
});

test.for([
  ['plan', 'default'],
  ['plan', 'auto'],
  ['plan', 'default', 'plan'],
])('ends in the last mode when the editor switches quickly through %s, %s', T, async (modes, { openEditor }) => {
  const { client, openSession } = await openEditor();
  const session = await openSession();

  await Promise.all(modes.map((modeId) => client.send('session/set_mode', { sessionId: session.id, modeId })));

  const shown = session.updates().flatMap((update) => (update.sessionUpdate === 'current_mode_update' ? [update.currentModeId] : []));
  expect(shown.at(-1)).toBe(modes.at(-1));
});

test('cancels a prompt whose cancellation arrives together with it', T, async ({ openEditor }) => {
  const { client, openSession } = await openEditor();
  const session = await openSession();

  const prompt = session.prompt('Never mind.');
  client.cancelRequest('session/prompt');

  expect(await prompt).toEqual({ stopReason: 'cancelled' });
});

test('updates the context usage when the user switches the model', T, async ({ openEditor, model, testHome }) => {
  const { client, openSession } = await openEditor();
  const session = await openSession();
  model.script(say('Hi.'));
  await session.prompt('Hello.');
  const { configOptions } = (await client.send('session/load', { sessionId: session.id, cwd: testHome.workspace, mcpServers: [] })) as LoadSessionResponse;
  const value = configOptions?.find(({ id }) => id === 'model')?.currentValue;
  const usageUpdates = () => session.updates().filter(({ sessionUpdate }) => sessionUpdate === 'usage_update').length;
  const before = usageUpdates();

  await client.send('session/set_config_option', { sessionId: session.id, configId: 'model', value });

  await vi.waitFor(() => { expect(usageUpdates()).toBeGreaterThan(before); });
});
