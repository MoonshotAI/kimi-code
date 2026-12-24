import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { SessionConfigOption } from '@agentclientprotocol/sdk';
import { askUserQuestion, call, edit, finishWith, held, reply, say, think, todoList, write } from '@moonshot-ai/testkit/model';
import {
  homeFixtures,
  modelFixtures,
  useNetworkGuard,
  type HomeFixtures,
  type ModelFixtures,
} from '@moonshot-ai/testkit/vitest';
import { expect, test as base, vi } from 'vitest';

import { editorFixtures, type EditorFixtures, type EditorSession, type SessionUpdate } from './_helpers/editor';
import { solidPngBase64 } from './_helpers/png';

useNetworkGuard();

const test = base.extend<HomeFixtures & ModelFixtures & EditorFixtures>({
  ...homeFixtures(),
  ...modelFixtures(),
  ...editorFixtures(),
});

const T = { timeout: 30_000 };
const YOLO = { config: { defaultPermissionMode: 'yolo' } } as const;

type ToolUpdate = Extract<SessionUpdate, { sessionUpdate: 'tool_call' | 'tool_call_update' }>;

function toolUpdates(updates: readonly SessionUpdate[]): ToolUpdate[] {
  return updates.filter(
    (update): update is ToolUpdate => update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update',
  );
}

function plans(updates: readonly SessionUpdate[]): unknown[] {
  return updates.flatMap((update) => (update.sessionUpdate === 'plan' ? [update.entries.map((entry) => entry.content)] : []));
}

async function reopened(editor: Awaited<ReturnType<EditorFixtures['openEditor']>>, session: EditorSession, cwd: string): Promise<SessionUpdate[]> {
  const before = session.updates().length;
  await editor.client.send('session/load', { sessionId: session.id, cwd, mcpServers: [] });
  return session.updates().slice(before);
}

test('keeps the diff of an edit when the edit completes and when the session is loaded again', T, async ({ openEditor, model, testHome }) => {
  const editor = await openEditor(YOLO);
  const session = await editor.openSession();
  const path = join(testHome.workspace, 'notes.txt');
  await writeFile(path, 'one\ntwo\n');
  model.script(
    call('Read', { path }),
    edit({ path, old_string: 'two', new_string: 'three' }),
    edit({ path, old_string: 'missing', new_string: 'never applied' }),
    say('Done.'),
  );
  await session.prompt('Edit the notes.');

  const diffs = (updates: readonly SessionUpdate[]): unknown[] =>
    toolUpdates(updates)
      .filter((update) => update.status === 'completed' || update.status === 'failed')
      .map((update) => [update.status, update.content?.find((part) => part.type === 'diff')]);
  const expected = [
    ['completed', undefined],
    ['completed', expect.objectContaining({ path: expect.stringContaining('notes.txt'), oldText: 'two', newText: 'three' })],
    ['failed', undefined],
  ];
  expect(diffs(session.updates())).toEqual(expected);
  expect(diffs(await reopened(editor, session, testHome.workspace))).toEqual(expected);
});

test('empties the plan when the todo list is cleared, and shows the current plan after a load', T, async ({ openEditor, model, testHome }) => {
  const editor = await openEditor(YOLO);
  const session = await editor.openSession();
  model.script(todoList([{ title: 'Draft', status: 'in_progress' }]), say('Started.'), todoList([]), say('Cleared.'));

  await session.prompt('Plan it.');
  expect(plans(await reopened(editor, session, testHome.workspace))).toEqual([['Draft']]);
  await session.prompt('Clear it.');
  expect(plans(session.updates()).at(-1)).toEqual([]);
  expect(plans(await reopened(editor, session, testHome.workspace))).toEqual([]);
});

test('shows the plan, the diff and the image again after the editor restarts kimi acp', T, async ({ openEditor, model, testHome }) => {
  const options = { ...YOLO, modelOptions: { capabilities: ['image_in'] } };
  const editor = await openEditor(options);
  const session = await editor.openSession();
  const path = join(testHome.workspace, 'notes.txt');
  await writeFile(path, 'one\n');
  model.script(call('Read', { path }), edit({ path, old_string: 'one', new_string: 'two' }), todoList([{ title: 'Review', status: 'pending' }]), say('Done.'));
  const image = { type: 'image', mimeType: 'image/png', data: solidPngBase64(8, 8) };
  await editor.client.send('session/prompt', { sessionId: session.id, prompt: [image] });
  await editor.client.close();

  const restarted = await openEditor(options);
  await restarted.client.send('session/load', { sessionId: session.id, cwd: testHome.workspace, mcpServers: [] });
  const updates = restarted.client.sessionUpdates().map((message) => (message.params as { update: SessionUpdate }).update);
  expect(updates.flatMap((update) => (update.sessionUpdate === 'user_message_chunk' ? [update.content] : []))).toEqual([image]);
  expect(toolUpdates(updates).filter((update) => update.status === 'completed').flatMap((update) => update.content ?? [])).toContainEqual(
    expect.objectContaining({ type: 'diff', oldText: 'one', newText: 'two' }),
  );
  expect(plans(updates)).toEqual([['Review']]);
});

test('replays the images of a user message in the order they were sent', T, async ({ openEditor, model, testHome }) => {
  const editor = await openEditor({ modelOptions: { capabilities: ['image_in'] } });
  const session = await editor.openSession();
  const data = solidPngBase64(8, 8);
  const prompt = [
    { type: 'text', text: 'Before' },
    { type: 'image', mimeType: 'image/png', data },
    { type: 'text', text: 'After' },
  ];
  model.script(say('Seen.'), say('Seen again.'));
  await editor.client.send('session/prompt', { sessionId: session.id, prompt });
  await editor.client.send('session/prompt', { sessionId: session.id, prompt: [prompt[1]] });

  const replayed = (await reopened(editor, session, testHome.workspace)).flatMap((update) =>
    update.sessionUpdate === 'user_message_chunk' ? [update.content] : [],
  );
  expect(replayed).toEqual([...prompt, prompt[1]]);
});

test('ends with max_tokens when the output limit cuts the answer short, and with end_turn afterwards', T, async ({ openEditor, model }) => {
  const session = await (await openEditor()).openSession();
  model.script(finishWith('truncated', say('Cut off he')), say('Whole.'));

  expect(await session.prompt('Explain.')).toEqual({ stopReason: 'max_tokens' });
  expect(session.shownTexts()).toEqual(['Cut off he']);
  expect(await session.prompt('Go on.')).toEqual({ stopReason: 'end_turn' });
});

test('closes a tool call whose arguments were still streaming when the turn is cancelled', T, async ({ openEditor, model }) => {
  const session = await (await openEditor(YOLO)).openSession();
  model.script(
    held('mid-args', call('Write', { path: 'draft.txt', content: 'abcdefghij' }, { argumentChunks: 4 }), 3),
    say('Next.'),
  );
  const answer = session.prompt('Write it.');
  await vi.waitFor(() => { expect(toolUpdates(session.updates()).length).toBeGreaterThan(0); }, 10_000);
  session.cancel();

  expect(await answer).toEqual({ stopReason: 'cancelled' });
  expect(toolUpdates(session.updates()).at(-1)?.status).toBe('failed');
  expect(await session.prompt('Continue.')).toEqual({ stopReason: 'end_turn' });
});

test('completes the card of a background command when the command ends after the turn', T, async ({ openEditor, model, testHome }) => {
  const session = await (await openEditor(YOLO)).openSession();
  const release = join(testHome.workspace, 'release');
  model.script(
    call('Bash', { command: `until [ -e '${release}' ]; do sleep 0.05; done; echo finished`, run_in_background: true, description: 'wait' }),
    say('Started.'),
    say('Noticed.'),
  );
  expect(await session.prompt('Start it.')).toEqual({ stopReason: 'end_turn' });
  expect(toolUpdates(session.updates()).at(-1)?.status).toBe('in_progress');

  await writeFile(release, '');
  await vi.waitFor(() => {
    expect(toolUpdates(session.updates()).at(-1)).toMatchObject({ status: 'completed', rawOutput: 'finished\n' });
    expect(session.shownTexts().at(-1)).toBe('Noticed.');
  }, 10_000);
});

test('withdraws a question the editor still shows when the turn is cancelled', T, async ({ openEditor, model }) => {
  const editor = await openEditor({ capabilities: { elicitation: { form: {} } } });
  const session = await editor.openSession();
  const asked = vi.fn(() => new Promise(() => {}));
  editor.client.onRequest('elicitation/create', asked);
  model.script(askUserQuestion({
    questions: [{ question: 'Which one?', header: 'Pick', options: [{ label: 'A', description: 'a' }, { label: 'B', description: 'b' }] }],
  }));
  const answer = session.prompt('Ask me.');
  await vi.waitFor(() => { expect(asked).toHaveBeenCalled(); }, 10_000);
  session.cancel();

  expect(await answer).toEqual({ stopReason: 'cancelled' });
  const question = editor.client.received.find((message) => message.method === 'elicitation/create');
  await vi.waitFor(() => {
    expect(editor.client.received).toContainEqual(
      expect.objectContaining({ method: '$/cancel_request', params: { requestId: question?.id } }),
    );
  });
});

test('leaves an approval to the editor, which must answer it itself, when the turn is cancelled', T, async ({ openEditor, model }) => {
  const editor = await openEditor();
  const session = await editor.openSession();
  let settle!: (response: unknown) => void;
  const asked = vi.fn(() => new Promise((resolve) => { settle = resolve; }));
  editor.client.onRequest('session/request_permission', asked);
  model.script(call('Bash', { command: 'echo hi > out.txt' }), say('Next.'));
  const answer = session.prompt('Run it.');
  await vi.waitFor(() => { expect(asked).toHaveBeenCalled(); }, 10_000);
  session.cancel();

  expect(await answer).toEqual({ stopReason: 'cancelled' });
  settle({ outcome: { outcome: 'cancelled' } });
  expect(await session.prompt('Continue.')).toEqual({ stopReason: 'end_turn' });
  expect(editor.client.received.map((message) => message.method)).not.toContain('$/cancel_request');
});

test('reports the thinking level the new model uses, and accepts every value it offers', T, async ({ openEditor }) => {
  const editor = await openEditor({
    config: {
      models: {
        deep: { provider: 'testkit', model: 'deep', maxContextSize: 50_000, capabilities: ['thinking'], supportEfforts: ['low', 'max'], defaultEffort: 'low' },
        plain: { provider: 'testkit', model: 'plain', maxContextSize: 50_000, capabilities: ['thinking'] },
      },
    },
  });
  const session = await editor.openSession();
  const set = async (configId: string, value: string): Promise<SessionConfigOption[]> =>
    ((await editor.client.send('session/set_config_option', { sessionId: session.id, configId, value })) as {
      configOptions: SessionConfigOption[];
    }).configOptions;
  const picker = (options: readonly SessionConfigOption[], id: string): { current: unknown; offered: string[] } => {
    const option = options.find((candidate) => candidate.id === id);
    if (option?.type !== 'select') throw new Error(`no ${id} picker`);
    return { current: option.currentValue, offered: option.options.flatMap((choice) => ('value' in choice ? [choice.value] : [])) };
  };

  await set('model', 'deep');
  await set('thinking', 'max');
  const switched = await set('model', 'plain');
  expect(picker(switched, 'thinking').offered).toEqual(['off', 'on']);
  expect(picker(switched, 'thinking').offered).toContain(picker(switched, 'thinking').current);

  for (const id of ['mode', 'thinking', 'model']) {
    for (const value of picker(await set('model', 'deep'), id).offered) {
      expect(picker(await set(id, value), id).current).toBe(value);
    }
  }
});

test('answers a bad model or working directory with invalid params that say what is wrong', T, async ({ openEditor, testHome }) => {
  const editor = await openEditor();
  const session = await editor.openSession();
  const file = join(testHome.workspace, 'file.txt');
  await writeFile(file, '');
  const rejection = (method: string, params: unknown): Promise<unknown> =>
    editor.client.send(method, params).then(() => 'accepted', (error: unknown) => JSON.parse((error as Error).message) as unknown);

  for (const [method, params] of [
    ['session/set_config_option', { sessionId: session.id, configId: 'model', value: 'gone' }],
    ['session/set_model', { sessionId: session.id, modelId: 'gone' }],
  ] as const) {
    expect(await rejection(method, params)).toMatchObject({ code: -32602, message: expect.stringContaining('Unknown modelId: gone') });
  }
  for (const cwd of ['relative/dir', join(testHome.workspace, 'missing'), file]) {
    expect(await rejection('session/new', { cwd, mcpServers: [] })).toMatchObject({
      code: -32602, message: expect.stringContaining(cwd), data: { cwd },
    });
  }
});

test('recognises a slash command that is followed by a line break', T, async ({ openEditor }) => {
  const session = await (await openEditor()).openSession();
  await session.prompt('/help\nplease');
  expect(session.shownTexts().join('')).toContain('Available commands:');
});

test('sends the command list of a session once, however many sessions are opened after it', T, async ({ openEditor }) => {
  const editor = await openEditor();
  const first = await editor.openSession();
  for (let opened = 0; opened < 3; opened += 1) {
    await editor.openSession();
    await editor.client.waitForSessionUpdate('available_commands_update');
  }
  expect(first.updates().filter((update) => update.sessionUpdate === 'available_commands_update')).toHaveLength(1);
});

test('streams long arguments without resending all of them for every token', T, async ({ openEditor, model }) => {
  const session = await (await openEditor(YOLO)).openSession();
  const content = 'x'.repeat(8000);
  model.script(call('Write', { path: 'long.txt', content }, { argumentChunks: 2000 }), say('Done.'));
  await session.prompt('Write it.');

  const updates = toolUpdates(session.updates());
  expect(updates.length).toBeLessThan(400);
  expect(updates.findLast((update) => update.rawInput !== undefined)?.rawInput).toEqual({ path: 'long.txt', content });
  expect(updates.at(-1)?.status).toBe('completed');
});

test('shows thoughts and text before the tool call they lead to', T, async ({ openEditor, model }) => {
  const session = await (await openEditor(YOLO)).openSession();
  model.script(think('Plan.', reply(say('Writing now.'), write({ path: 'a.txt', content: 'a' }))), say('Done.'));
  await session.prompt('Write it.');

  const order = session.updates().map((update) => update.sessionUpdate).filter((kind) => !kind.endsWith('_update'));
  expect(order).toEqual(['agent_thought_chunk', 'agent_message_chunk', 'tool_call', 'agent_message_chunk']);
});

test('keeps two sessions apart while both work, and an idle cancel leaves the next prompt alone', T, async ({ openEditor, model }) => {
  const editor = await openEditor();
  const first = await editor.openSession();
  const second = await editor.openSession();
  model.script(held('first', say('From the first.')), say('From the second.'), say('Second again.'));
  const pending = first.prompt('One.');
  await model.hold('first').reached();

  expect(await second.prompt('Two.')).toEqual({ stopReason: 'end_turn' });
  second.cancel();
  expect(await second.prompt('Three.')).toEqual({ stopReason: 'end_turn' });
  model.hold('first').release();
  expect(await pending).toEqual({ stopReason: 'end_turn' });
  expect(first.shownTexts()).toEqual(['From the first.']);
  expect(second.shownTexts()).toEqual(['From the second.', 'Second again.']);
});

test('admits a prompt sent the moment the previous one is answered', T, async ({ openEditor, model }) => {
  const session = await (await openEditor()).openSession();
  const answers = Array.from({ length: 10 }, (_, index) => `Answer ${index}.`);
  model.script(...answers.map((answer) => say(answer)));
  for (const answer of answers) {
    expect(await session.prompt(answer)).toEqual({ stopReason: 'end_turn' });
  }
  expect(session.shownTexts()).toEqual(answers);
});
