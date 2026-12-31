import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { SessionNotification } from '@agentclientprotocol/sdk';
import { useFileWatching } from '@moonshot-ai/testkit/vitest/preset';
import { getLiveSessionById, ISessionSkillCatalog } from '@moonshot-ai/agent-core-v2';
import { FAKE_PROVIDER_DEFAULTS, bash, batch, call, disconnect, held, httpError, paced, say, think, todoList, type ReplyStep } from '@moonshot-ai/testkit/model';
import {
  homeFixtures,
  modelFixtures,
  useNetworkGuard,
  type HomeFixtures,
  type ModelFixtures,
} from '@moonshot-ai/testkit/vitest';
import { expect, test as base, vi } from 'vitest';

import { editorFixtures, type Editor, type EditorFixtures, type EditorSession } from './_helpers/editor';

useFileWatching();

useNetworkGuard();

const test = base.extend<HomeFixtures & ModelFixtures & EditorFixtures>({
  ...homeFixtures(),
  ...modelFixtures(),
  ...editorFixtures(),
});

const TERMINALS = { config: { defaultPermissionMode: 'yolo' }, capabilities: { terminal: true } } as const;

interface TerminalRequest {
  readonly sessionId: string;
  readonly args: readonly string[];
}

function signal(): { readonly done: Promise<void>; fire(): void } {
  let fire = (): void => {};
  const done = new Promise<void>((resolve) => { fire = resolve; });
  return { done, fire: () => { fire(); } };
}

function serveTerminals(
  editor: Editor,
  create: (request: TerminalRequest) => Promise<string>,
  exitCode: (terminalId: string) => number = () => 0,
): void {
  const terminalOf = (params: unknown): string => (params as { terminalId: string }).terminalId;
  editor.client.onRequest('terminal/create', async (params) => ({ terminalId: await create(params as TerminalRequest) }));
  editor.client.onRequest('terminal/output', (params) => ({
    output: 'output\n', truncated: false, exitStatus: { exitCode: exitCode(terminalOf(params)), signal: null },
  }));
  editor.client.onRequest('terminal/wait_for_exit', (params) => ({ exitCode: exitCode(terminalOf(params)), signal: null }));
  editor.client.onRequest('terminal/release', () => ({}));
}

function cards(session: EditorSession): { title: string | null | undefined; status: string | null | undefined; terminals: string[] }[] {
  const byId = new Map<string, { title: string | null | undefined; status: string | null | undefined; terminals: string[] }>();
  for (const update of session.updates()) {
    if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') continue;
    const card = byId.get(update.toolCallId) ?? { title: undefined, status: undefined, terminals: [] };
    card.title = update.title ?? card.title;
    card.status = update.status ?? card.status;
    for (const part of update.content ?? []) {
      if (part.type === 'terminal' && !card.terminals.includes(part.terminalId)) card.terminals.push(part.terminalId);
    }
    byId.set(update.toolCallId, card);
  }
  return [...byId.values()];
}

test('streams the thinking apart from the answer', { timeout: 30_000 }, async ({ openEditor, model }) => {
  const session = await (await openEditor()).openSession();
  model.script(think(['Reading ', 'first.'], say('It returns a tree.')));

  await session.prompt('Explain the parser.');

  const chunks = session.updates().flatMap((update) =>
    (update.sessionUpdate === 'agent_thought_chunk' || update.sessionUpdate === 'agent_message_chunk') && update.content.type === 'text'
      ? [{ kind: update.sessionUpdate, id: update.messageId, text: update.content.text }]
      : [],
  );
  const thoughts = chunks.filter((chunk) => chunk.kind === 'agent_thought_chunk');
  const answers = chunks.filter((chunk) => chunk.kind === 'agent_message_chunk');
  expect(thoughts.map((chunk) => chunk.text).join('')).toBe('Reading first.');
  expect(answers.map((chunk) => chunk.text).join('')).toBe('It returns a tree.');
  expect(new Set(thoughts.map((chunk) => chunk.id)).size).toBe(1);
  expect(answers[0]?.id).toEqual(expect.any(String));
  expect(answers[0]?.id).not.toBe(thoughts[0]?.id);
});

test('shows the todo list as the plan of the editor', { timeout: 30_000 }, async ({ openEditor, model }) => {
  const session = await (await openEditor()).openSession();
  model.script(
    todoList([
      { title: 'Read the parser', status: 'done' },
      { title: 'Fix the bug', status: 'in_progress' },
      { title: 'Run the tests', status: 'pending' },
    ]),
    say('Fixing it.'),
  );

  await session.prompt('Fix the parser.');

  expect(session.updates().filter((update) => update.sessionUpdate === 'plan')).toEqual([
    {
      sessionUpdate: 'plan',
      entries: [
        { content: 'Read the parser', priority: 'medium', status: 'completed' },
        { content: 'Fix the bug', priority: 'medium', status: 'in_progress' },
        { content: 'Run the tests', priority: 'medium', status: 'pending' },
      ],
    },
  ]);
});

test('puts each terminal on the card of its own command, whichever the editor opens first', { timeout: 30_000 }, async ({ openEditor, model }) => {
  const editor = await openEditor(TERMINALS);
  const session = await editor.openSession();
  const secondOpened = signal();
  serveTerminals(
    editor,
    async ({ args }) => {
      if (args[1]?.endsWith('echo one') === true) {
        await secondOpened.done;
        return 'terminal-one';
      }
      setTimeout(() => { secondOpened.fire(); }, 20);
      return 'terminal-two';
    },
    (terminalId) => (terminalId === 'terminal-one' ? 0 : 3),
  );
  model.script(batch(bash('echo one'), bash('echo two')), say('Done.'));

  await session.prompt('Run both.');

  expect(cards(session)).toEqual([
    { title: 'Running: echo one', status: 'completed', terminals: ['terminal-one'] },
    { title: 'Running: echo two', status: 'failed', terminals: ['terminal-two'] },
  ]);
});

test('keeps terminals apart when two sessions run the same command', { timeout: 30_000 }, async ({ openEditor, model }) => {
  const editor = await openEditor(TERMINALS);
  const sessions = [await editor.openSession(), await editor.openSession()];
  const bothRequested = signal();
  const requested = new Set<string>();
  serveTerminals(editor, async ({ sessionId }) => {
    requested.add(sessionId);
    if (requested.size === 2) bothRequested.fire();
    await bothRequested.done;
    return `terminal of ${sessionId}`;
  });
  model.script(bash('echo same'), bash('echo same'), say('Done.'), say('Done.'));

  await Promise.all(sessions.map((session) => session.prompt('Run it.')));

  for (const session of sessions) {
    expect(cards(session)).toEqual([
      { title: 'Running: echo same', status: 'completed', terminals: [`terminal of ${session.id}`] },
    ]);
  }
});

test('answers again in a new message when the connection drops halfway', { timeout: 30_000 }, async ({ openEditor, model }) => {
  const session = await (await openEditor()).openSession();
  model.script(
    think('First try.', disconnect(paced(20, say(['It returns ', 'a list ', 'of tokens.'])))),
    think('Second try.', say('It returns a tree.')),
  );

  await session.prompt('Explain the parser.');

  const messages = new Map<string, string>();
  for (const update of session.updates()) {
    if (update.sessionUpdate !== 'agent_message_chunk' && update.sessionUpdate !== 'agent_thought_chunk') continue;
    if (update.content.type !== 'text' || typeof update.messageId !== 'string') continue;
    messages.set(update.messageId, (messages.get(update.messageId) ?? '') + update.content.text);
  }
  const texts = [...messages.values()];
  expect(texts).toHaveLength(4);
  expect(texts[0]).toBe('First try.');
  expect(texts[1]).toMatch(/^It returns /);
  expect(texts.slice(2)).toEqual(['Second try.', 'It returns a tree.']);
});

test.for([
  ['another id', 'call_retried', [['0:call_dropped', 'failed'], ['0:call_cut', 'failed'], ['0:call_retried', 'completed']]],
  ['the same id', 'call_dropped', [['0:call_dropped', 'completed'], ['0:call_cut', 'failed']]],
] as const)('leaves no open card for a call that was cut off when the model repeats it with %s', { timeout: 30_000 }, async ([, id, cards], { openEditor, model, testHome }) => {
  const { openSession } = await openEditor({ config: { defaultPermissionMode: 'yolo' } });
  const session = await openSession();
  model.script(
    disconnect(paced(5, batch(
      call('Write', { path: 'notes.txt', content: 'first try' }, { id: 'call_dropped' }),
      call('Write', { path: 'other.txt', content: 'This call is cut off before it is complete.' }, { id: 'call_cut' }),
    ))),
    call('Write', { path: 'notes.txt', content: 'written' }, { id }),
    say('Done.'),
  );

  expect(await session.prompt('Take a note.')).toEqual({ stopReason: 'end_turn' });

  const statuses = new Map<string, string | undefined>();
  const ended: string[] = [];
  const written: string[] = [];
  for (const update of session.updates()) {
    if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') continue;
    statuses.set(update.toolCallId, update.status ?? undefined);
    if (update.status === 'completed' || update.status === 'failed') ended.push(update.toolCallId);
    written.push(JSON.stringify(update.content ?? ''));
  }
  expect([...statuses]).toEqual(cards);
  expect(ended.toSorted()).toEqual([...statuses.keys()].toSorted());
  expect(written.filter((text) => text.includes('first try'))).not.toEqual([]);
  expect(written.filter((text) => text.split('notes.txt').length > 2)).toEqual([]);
  expect(await readFile(join(testHome.workspace, 'notes.txt'), 'utf8')).toBe('written');
});

test('answers a running prompt as cancelled when the editor closes the session', { timeout: 30_000 }, async ({ openEditor, model }) => {
  const editor = await openEditor();
  const session = await editor.openSession();
  model.script(held('answer', say('Never shown.')));
  const answer = session.prompt('Explain the parser.');
  await model.hold('answer').reached();

  await editor.client.send('session/close', { sessionId: session.id });

  expect(await answer).toEqual({ stopReason: 'cancelled' });
  model.hold('answer').release();
  expect(session.shownTexts()).toEqual([]);
});

test('measures the context against the model in use', { timeout: 30_000 }, async ({ openEditor, model }) => {
  const editor = await openEditor({
    config: { models: { small: { provider: 'testkit', model: 'small-model', maxContextSize: 50_000 } } },
  });
  const session = await editor.openSession();
  const sizes = (): unknown[] =>
    session.updates().flatMap((update) => (update.sessionUpdate === 'usage_update' ? [update.size] : []));
  model.script(say('One.'), say('Two.'));

  await session.prompt('First.');
  await vi.waitFor(() => { expect(sizes().at(-1)).toBe(FAKE_PROVIDER_DEFAULTS.maxContextSize); });

  await editor.client.send('session/set_config_option', { sessionId: session.id, configId: 'model', value: 'small' });
  await session.prompt('Second.');
  await vi.waitFor(() => { expect(sizes().at(-1)).toBe(50_000); });
});

test('/status says whether thinking is on', { timeout: 30_000 }, async ({ openEditor }) => {
  const editor = await openEditor({ modelOptions: { capabilities: ['thinking'] } });
  const session = await editor.openSession();
  const setThinking = (value: string) =>
    editor.client.send('session/set_config_option', { sessionId: session.id, configId: 'thinking', value });

  await setThinking('on');
  await session.prompt('/status');
  expect(session.shownTexts().at(-1)).toContain('(thinking: on)');

  await setThinking('off');
  await session.prompt('/status');
  expect(session.shownTexts().at(-1)).toContain('(thinking: off)');
});

test('offers and accepts the thinking levels of the model in use', { timeout: 30_000 }, async ({ openEditor }) => {
  const editor = await openEditor({
    config: {
      models: {
        deep: {
          provider: 'testkit', model: 'deep-model', maxContextSize: 50_000,
          capabilities: ['thinking'], supportEfforts: ['low', 'high'], defaultEffort: 'high',
        },
        always: { provider: 'testkit', model: 'always-model', maxContextSize: 50_000, capabilities: ['always_thinking'] },
      },
    },
  });
  const session = await editor.openSession();
  const set = async (configId: string, value: string): Promise<unknown> => {
    const { configOptions } = (await editor.client.send('session/set_config_option', {
      sessionId: session.id, configId, value,
    })) as { configOptions: { id: string; currentValue: string; options: { value: string }[] }[] };
    const thinking = configOptions.find((option) => option.id === 'thinking');
    return { offered: thinking?.options.map((option) => option.value), current: thinking?.currentValue };
  };

  await set('model', 'deep');
  expect(await set('thinking', 'low')).toEqual({ offered: ['off', 'low', 'high'], current: 'low' });

  await set('model', 'always');
  await expect(set('thinking', 'off')).rejects.toThrow('Unknown thinking value: off');
  expect(await set('thinking', 'on')).toEqual({ offered: ['on'], current: 'on' });
});

test('writes the approval review warning into the conversation when the editor has no notices', { timeout: 30_000 }, async ({ openEditor, model }) => {
  const editor = await openEditor({
    config: { defaultPermissionMode: 'auto', extra: { experimental: { cli: { auto_review: true } } } },
  });
  const session = await editor.openSession();
  model.script(bash('mkdir -p .tmp/acp-review'), say('Done.'));
  model.lane('side').script(httpError(400, { message: 'prompt is too long', type: 'context_length_exceeded' }));

  await session.prompt('Create the directory.');

  expect(session.shownTexts()).toEqual([
    expect.stringContaining('Warning: Tool approval review is unavailable'),
    'Done.',
  ]);
  expect(session.updates().map((update) => update.sessionUpdate)).not.toContain('notice');
});

test('offers a skill that was added while the session is open', { timeout: 30_000 }, async ({ openEditor, testHome }) => {
  const editor = await openEditor();
  const session = await editor.openSession();
  const commands = (): string[] =>
    session
      .updates()
      .flatMap((update) => (update.sessionUpdate === 'available_commands_update' ? [update.availableCommands.map((command) => command.name)] : []))
      .at(-1) ?? [];
  await vi.waitFor(() => { expect(commands()).toContain('compact'); });
  expect(commands()).not.toContain('skill:release-notes');

  const directory = join(testHome.workspace, '.kimi-code', 'skills', 'release-notes');
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'SKILL.md'), '---\nname: release-notes\ndescription: Write the release notes\n---\n\nWrite them.\n');
  await getLiveSessionById(editor.client.server.core.accessor, session.id)?.accessor.get(ISessionSkillCatalog).reload();

  await vi.waitFor(() => { expect(commands()).toContain('skill:release-notes'); });
});

test('releases a terminal only after the last update that shows it', { timeout: 30_000 }, async ({ openEditor, model }) => {
  const editor = await openEditor(TERMINALS);
  let created = 0;
  serveTerminals(editor, async () => `terminal-${String(++created)}`, (terminalId) => (terminalId === 'terminal-2' ? 3 : 0));
  const session = await editor.openSession();
  model.script(bash('make'), bash('make test'), say('One target fails.'));

  await session.prompt('Build it.');

  await vi.waitFor(() => {
    expect(terminalMessages(editor)).toEqual([
      'show terminal-1', 'show terminal-1 completed', 'release terminal-1',
      'show terminal-2', 'show terminal-2 failed', 'release terminal-2',
    ]);
  });
});

test('releases the terminal of a command the user cancels', { timeout: 30_000 }, async ({ openEditor, model }) => {
  const editor = await openEditor(TERMINALS);
  serveTerminals(editor, async () => 'terminal-1');
  const killed = signal();
  editor.client.onRequest('terminal/wait_for_exit', async () => {
    await killed.done;
    return { exitCode: null, signal: 'SIGTERM' };
  });
  editor.client.onRequest('terminal/kill', () => {
    killed.fire();
    return {};
  });
  const session = await editor.openSession();
  model.script(bash('make watch'));

  const answer = session.prompt('Watch it.');
  await vi.waitFor(() => { expect(cards(session)).toMatchObject([{ terminals: ['terminal-1'] }]); });
  session.cancel();

  expect(await answer).toMatchObject({ stopReason: 'cancelled' });
  await vi.waitFor(() => { expect(terminalMessages(editor).at(-1)).toBe('release terminal-1'); });
});

async function startTerminalTurn({ openEditor, model, testHome }: HomeFixtures & ModelFixtures & EditorFixtures, ...rest: readonly ReplyStep[]) {
  const editor = await openEditor(TERMINALS);
  const exits = new Map<string, () => void>();
  const exited = new Map(['terminal-1', 'terminal-2'].map((id) => [id, new Promise<void>((resolve) => { exits.set(id, resolve); })]));
  const terminalOf = (params: unknown) => (params as { terminalId: string }).terminalId;
  const printed = { text: '' };
  editor.client.onRequest('terminal/create', (params) => ({ terminalId: JSON.stringify(params).includes('echo prepare') ? 'terminal-1' : 'terminal-2' }));
  editor.client.onRequest('terminal/output', () => ({ output: printed.text, truncated: false, exitStatus: null }));
  editor.client.onRequest('terminal/wait_for_exit', async (params) => {
    await exited.get(terminalOf(params));
    return { exitCode: 0, signal: null };
  });
  editor.client.onRequest('terminal/kill', (params) => {
    exits.get(terminalOf(params))?.();
    return {};
  });
  editor.client.onRequest('terminal/release', () => ({}));
  const session = await editor.openSession();
  model.script(
    bash({ command: 'echo prepare', run_in_background: true, description: 'Prepare' }),
    say('Started.'),
    bash('echo running'),
    ...rest,
  );
  await session.prompt('Prepare.');
  exits.get('terminal-1')?.();
  await vi.waitFor(() => { expect(terminalMessages(editor)).toContain('show terminal-2'); });
  const before = session.updates().length;
  await editor.client.send('session/resume', { sessionId: session.id, cwd: testHome.workspace, mcpServers: [] });
  const shown = () => session.updates().slice(before).flatMap((update) => update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update' ? [[update.sessionUpdate, update.status, update.content?.map((part) => part.type)]] : []);
  return { editor, session, exits, printed, shown };
}

test('keeps the terminal in the card of a running command until it ends when the editor resumes the session', { timeout: 30_000 }, async ({ openEditor, model, testHome }) => {
  const { editor, session, exits, printed, shown } = await startTerminalTurn({ openEditor, model, testHome }, say('All done.'));
  const polled = () => editor.client.received.filter(({ method, params }) => method === 'terminal/output' && (params as { terminalId: string }).terminalId === 'terminal-2').length;
  const polls = polled();
  printed.text = 'running\n';
  await vi.waitFor(() => { expect(polled()).toBeGreaterThan(polls + 1); });
  expect(shown()).toEqual([]);
  exits.get('terminal-2')?.();
  await vi.waitFor(() => { expect(session.shownTexts().at(-1)).toBe('All done.'); });

  expect(shown()).toEqual([['tool_call', 'completed', ['content']]]);
  await vi.waitFor(() => { expect(terminalMessages(editor)).toContain('release terminal-2'); });
});

test('leaves the old terminal out of the card when the user stops the command twice after the editor resumed the session', { timeout: 30_000 }, async ({ openEditor, model, testHome }) => {
  const { session, shown } = await startTerminalTurn({ openEditor, model, testHome });

  session.cancel();
  session.cancel();

  await vi.waitFor(() => { expect(shown()).toContainEqual(expect.arrayContaining(['failed'])); });
  expect(shown().flat(2)).not.toContain('terminal');
});

function terminalMessages(editor: Editor): string[] {
  return editor.client.received.flatMap((message) => {
    if (message.method === 'terminal/release') return [`release ${(message.params as { terminalId: string }).terminalId}`];
    if (message.method !== 'session/update') return [];
    const { update } = message.params as SessionNotification;
    if (update.sessionUpdate !== 'tool_call_update') return [];
    return (update.content ?? []).flatMap((part) =>
      part.type === 'terminal' ? [`show ${part.terminalId}${update.status === undefined || update.status === null ? '' : ` ${update.status}`}`] : []);
  });
}
