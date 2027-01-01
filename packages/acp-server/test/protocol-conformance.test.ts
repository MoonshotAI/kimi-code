import { readFile, writeFile } from 'node:fs/promises';
import { join, sep } from 'node:path';

import { RequestError, type RequestPermissionRequest, type SessionConfigOption } from '@agentclientprotocol/sdk';
import { fakeMcpServer } from '@moonshot-ai/testkit/fixtures';
import { agent, askUserQuestion, bash, batch, call, edit, exitPlanMode, finishWith, glob, grep, held, read, reply, say, selectTools, skill, think, todoList, write, writePlan } from '@moonshot-ai/testkit/model';
import {
  homeFixtures,
  modelFixtures,
  useNetworkGuard,
  type HomeFixtures,
  type ModelFixtures,
} from '@moonshot-ai/testkit/vitest';
import { expect, onTestFinished, test as base, vi } from 'vitest';

import { createTestClient } from './_helpers/acpClient';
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

test('keeps edit results and diffs live and on reload before and after compaction', T, async ({ openEditor, model, testHome }) => {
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

  model.lane('compaction').script(say('We are editing the notes.'));
  await session.prompt('/compact');
  expect(session.shownTexts().at(-1)).toMatch(/^Compaction completed\./);

  const replay = toolUpdates(await reopened(editor, session, testHome.workspace));
  expect(diffs(replay)).toEqual(expected);
  const callIds = replay.filter((update) => update.sessionUpdate === 'tool_call').map((call) => call.toolCallId);
  const results = replay.filter((update) => update.status === 'completed' || update.status === 'failed');
  expect(new Set(callIds).size).toBe(expected.length);
  expect(results.map((update) => update.toolCallId)).toEqual(callIds);
});

function projectOnlyFiles(editor: Awaited<ReturnType<EditorFixtures['openEditor']>>, project: string): string[] {
  const asked: string[] = [];
  const inProject = (path: string): boolean => {
    asked.push(path);
    return path.startsWith(`${project}${sep}`);
  };
  editor.client.onRequest('fs/read_text_file', async (params) => {
    const { path } = params as { path: string };
    if (!inProject(path)) throw RequestError.resourceNotFound(path);
    return { content: await readFile(path, 'utf8') };
  });
  editor.client.onRequest('fs/write_text_file', async (params) => {
    const { path, content } = params as { path: string; content: string };
    if (!inProject(path)) throw new Error('invalid path');
    await writeFile(path, content);
    return {};
  });
  return asked;
}

test('plans in an editor that only serves project files, without asking it for the plan file', T, async ({ openEditor, model, testHome }) => {
  const editor = await openEditor({ capabilities: { fs: { readTextFile: true, writeTextFile: true } } });
  const asked = projectOnlyFiles(editor, testHome.workspace);
  editor.client.onRequest('session/request_permission', () => ({ outcome: { outcome: 'selected', optionId: 'plan_approve' } }));
  const session = await editor.openSession();
  await editor.client.send('session/set_mode', { sessionId: session.id, modeId: 'plan' });
  model.script(writePlan('# Plan\n1. Do it.\n'), exitPlanMode(), say('Done.'));

  expect(await session.prompt('Plan it.')).toEqual({ stopReason: 'end_turn' });
  expect(toolUpdates(session.updates()).filter((update) => update.status === 'completed' || update.status === 'failed').map((update) => update.status))
    .toEqual(['completed', 'completed']);
  expect(asked.filter((path) => path.startsWith(join(testHome.dataDir, 'sessions')))).toEqual([]);

  const reloadedCalls = toolUpdates(await reopened(editor, session, testHome.workspace)).filter((u) => u.sessionUpdate === 'tool_call');
  expect(reloadedCalls[1]?.content?.[0]).toMatchObject({
    type: 'content',
    content: { type: 'text', text: expect.stringContaining('Plan saved to:') },
  });
});

test('reads a file outside the project from disk when the editor cannot find it, and reports a refused write', T, async ({ openEditor, model, testHome }) => {
  const editor = await openEditor({ ...YOLO, capabilities: { fs: { readTextFile: true, writeTextFile: true } } });
  projectOnlyFiles(editor, testHome.workspace);
  const outside = join(testHome.home, 'rules.md');
  await writeFile(outside, 'House rules.\n');
  const session = await editor.openSession();
  model.script(read(outside), write({ path: outside, content: 'Changed.\n' }), read(join(testHome.home, 'missing.md')), say('Done.'));
  await session.prompt('Read the rules.');

  const results = model.requests('main').at(-1)?.texts('tool') ?? [];
  expect(results[0]).toContain('House rules.');
  expect(results[1]).toContain('invalid path');
  expect(results[2]).toContain('does not exist');
  expect(await readFile(outside, 'utf8')).toBe('House rules.\n');
});

test('keeps tool card titles and lets the editor resume a finished helper from the loaded session', T, async ({ openEditor, model, testHome }) => {
  const denied = ['Glob', 'Grep', 'FetchURL'];
  const editor = await openEditor({
    config: { defaultPermissionMode: 'yolo', extra: { permission: { rules: denied.map((pattern) => ({ decision: 'deny', pattern })) } } },
  });
  const session = await editor.openSession();
  const path = join(testHome.workspace, 'notes.txt');
  const long = 'x'.repeat(60);
  const count = { prompt: 'Count.', description: 'Count files' };
  model.lane('subagent').script(say('Counted.'));
  model.script(
    write({ path, content: 'one\n' }),
    read(path),
    edit({ path, old_string: 'one', new_string: 'two' }),
    bash(`echo ${long} > out.txt`),
    bash({ command: 'echo later > later.txt', run_in_background: true, description: 'later' }),
    glob('*.txt'),
    grep('two'),
    grep({ pattern: 'two', path }),
    call('FetchURL', { url: `https://example.com/${long}` }),
    skill('write-goal'),
    agent(count),
    say('Done.'),
  );
  await session.prompt('Work.');

  const titles = (updates: readonly SessionUpdate[]): (string | undefined)[] => {
    const cards = new Map<string, string | undefined>();
    for (const { toolCallId, title } of toolUpdates(updates)) cards.set(toolCallId, title ?? cards.get(toolCallId));
    return [...cards.values()];
  };
  const live = titles(session.updates());
  expect(live).toHaveLength(11);
  expect(live).toContain(`Reading ${path}`);
  const restored = await reopened(editor, session, testHome.workspace);
  expect(titles(restored)).toEqual(live);

  const cards = toolUpdates(restored);
  const helper = cards.find(({ rawInput }) => typeof rawInput === 'object' && rawInput !== null && 'prompt' in rawInput && rawInput.prompt === count.prompt);
  if (!helper) throw new Error('The loaded session has no card for the count.');
  const result = cards.findLast(update => update.toolCallId === helper.toolCallId && update.status);
  expect(result?.status).toBe('completed');
  const text = result?.content?.flatMap(part => part.type === 'content' && part.content.type === 'text' ? [part.content.text] : []).join('') ?? '';
  expect(text).toContain('Counted.');
  const id = /^agent_id: (\S+)$/m.exec(text)?.[1];
  if (!id) throw new Error('The editor cannot resume the helper without its ID.');

  model.script(agent({ resume: id, prompt: 'Check again.', description: 'Verify the count' }), say('Verified.'));
  model.lane('subagent').script(say('Checked.'));
  await session.prompt('Ask the same helper to double-check.');
  const requests = model.requests('subagent');
  expect(requests).toHaveLength(2);
  expect(requests[1]?.texts('assistant')).toEqual(['Counted.']);
  expect(requests[1]?.userTextsSinceReply).toContain('Check again.');
  expect(model.requests('main').at(-1)?.texts('tool').at(-1)).toContain('Checked.');
});

const REPORTED_LATER = { command: 'echo counted', run_in_background: true, description: 'Count' };

test('keeps the prompt open when a background command ends while the agent still works', T, async ({ openEditor, model }) => {
  const editor = await openEditor(YOLO);
  const session = await editor.openSession();
  model.script(bash(REPORTED_LATER), bash('sleep 0.5; echo a > a.txt'), bash('echo b > b.txt'), say('All done.'));

  expect(await session.prompt('Work.')).toEqual({ stopReason: 'end_turn' });

  expect(session.shownTexts()).toEqual(['All done.']);
});

test('stops the rest of the work when the user cancels after a background command ended', T, async ({ openEditor, model }) => {
  const editor = await openEditor(YOLO);
  const session = await editor.openSession();
  model.script(bash(REPORTED_LATER), bash('sleep 0.5; echo a > a.txt'), held('more', say('Never shown.')));
  const answer = session.prompt('Work.');
  await model.hold('more').reached();

  session.cancel();

  expect(await answer).toEqual({ stopReason: 'cancelled' });
  model.script(say('Next.'));
  expect(await session.prompt('Go on.')).toEqual({ stopReason: 'end_turn' });
});

test('takes the next prompt no matter how early the last one was cancelled', { timeout: 60_000 }, async ({ openEditor, model }) => {
  const editor = await openEditor(YOLO);
  for (let ticks = 0; ticks <= 40; ticks += 4) {
    const session = await editor.openSession();
    const answer = session.prompt('Never mind this one.');
    for (let tick = 0; tick < ticks; tick += 1) await Promise.resolve();
    session.cancel();
    expect(await answer).toEqual({ stopReason: 'cancelled' });

    model.script(say('Next.'));
    expect(await session.prompt('Go on.'), `cancelled after ${ticks} ticks`).toEqual({ stopReason: 'end_turn' });
  }
});

test('lets the user stop a turn the agent started on its own', T, async ({ openEditor, model }) => {
  const editor = await openEditor(YOLO);
  const session = await editor.openSession();
  model.script(bash({ ...REPORTED_LATER, command: 'sleep 0.5; echo counted' }), say('Started.'), held('report', say('Never shown.')));
  await session.prompt('Count in the background.');
  await model.hold('report').reached();

  session.cancel();

  model.script(say('Next.'));
  await expect.poll(async () => session.prompt('Go on.').catch(() => undefined), { timeout: 10_000 }).toEqual({ stopReason: 'end_turn' });
  expect(session.shownTexts()).toEqual(['Started.', 'Next.']);
});

test('keeps showing a turn the agent started on its own when the editor loads the session meanwhile', T, async ({ openEditor, model, testHome }) => {
  const editor = await openEditor(YOLO);
  const session = await editor.openSession();
  model.script(bash({ ...REPORTED_LATER, command: 'sleep 0.5; echo counted' }), say('Started.'), held('report', say('Counted 42 files.')));
  await session.prompt('Count in the background.');
  await model.hold('report').reached();

  const before = session.updates().length;
  await editor.client.send('session/load', { sessionId: session.id, cwd: testHome.workspace, mcpServers: [] });
  model.hold('report').release();

  await expect.poll(() => JSON.stringify(session.updates().slice(before)), { timeout: 10_000 }).toContain('Counted 42 files.');
});

test('tells the editor how full the context is when it loads or resumes a session', T, async ({ openEditor, model, testHome }) => {
  const editor = await openEditor();
  const session = await editor.openSession();
  model.script(say('Hello.'));
  await session.prompt('Hi.');
  const usage = (updates: readonly SessionUpdate[]) => updates.filter((update) => update.sessionUpdate === 'usage_update');
  await vi.waitFor(() => { expect(usage(session.updates())).toHaveLength(1); });
  const [live] = usage(session.updates());

  for (const method of ['session/load', 'session/resume'] as const) {
    const before = session.updates().length;
    await editor.client.send(method, { sessionId: session.id, cwd: testHome.workspace, mcpServers: [] });
    expect(usage(session.updates().slice(before))).toEqual([live]);
  }
});

test('shows what a file write is about to write when it asks for approval', T, async ({ openEditor, model, testHome }) => {
  const editor = await openEditor();
  const session = await editor.openSession();
  const requests: RequestPermissionRequest[] = [];
  editor.client.onRequest('session/request_permission', (params) => {
    requests.push(params as RequestPermissionRequest);
    return { outcome: { outcome: 'selected', optionId: 'approve_once' } };
  });
  const args = { path: join(testHome.workspace, 'notes.txt'), content: 'The whole note.\n' };
  model.script(write(args), say('Done.'));

  await session.prompt('Write it.');

  expect(requests).toHaveLength(1);
  expect(requests[0]?.toolCall.rawInput).toEqual(args);
  expect(requests[0]?.toolCall.content).toContainEqual({ type: 'content', content: { type: 'text', text: args.content } });
});

test('says that another client holds the session instead of an internal error', T, async ({ openEditor, model, testHome }) => {
  const editor = await openEditor();
  const session = await editor.openSession();
  model.script(say('Hello.'));
  await session.prompt('Hi.');
  const second = await createTestClient({ homeDir: testHome.dataDir });
  onTestFinished(() => second.close());
  await second.send('initialize', { protocolVersion: 1, clientCapabilities: {} });

  for (const method of ['session/load', 'session/resume', 'session/fork', 'session/delete']) {
    await expect(second.send(method, { sessionId: session.id, cwd: testHome.workspace, mcpServers: [] }), method)
      .rejects.toThrow(/"code":-32600.*session\.occupied/);
  }
});

test.for(['session/load', 'session/resume'])('opens the current state with %s after another client used the session', T, async (method, { openEditor, model, testHome }) => {
  const editor = await openEditor();
  const session = await editor.openSession();
  const second = await createTestClient({ homeDir: testHome.dataDir });
  onTestFinished(() => second.close());
  await second.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
  const open = { sessionId: session.id, cwd: testHome.workspace, mcpServers: [] };
  model.script(say('One.'), say('Two.'), say('Three.'));
  await session.prompt('First.');
  await expect(second.send(method, open)).rejects.toThrow('session.occupied');
  await vi.waitFor(() => second.send(method, open), { timeout: 10_000, interval: 200 });
  await second.send('session/prompt', { sessionId: session.id, prompt: [{ type: 'text', text: 'Second.' }] });
  await second.send('session/close', { sessionId: session.id });

  await expect(editor.client.send('session/set_mode', { sessionId: session.id, modeId: 'plan' })).rejects.toThrow(/"code":-32600.*session\.stale/);
  await editor.client.send(method, open);

  expect(await session.prompt('Third.')).toEqual({ stopReason: 'end_turn' });
  expect(model.requests('main').at(-1)?.texts('user').join('\n')).toContain('Second.');
});

test('accepts the plan mode it is already in', T, async ({ openEditor }) => {
  const editor = await openEditor();
  const session = await editor.openSession();
  for (let time = 0; time < 2; time += 1) {
    await expect(editor.client.send('session/set_mode', { sessionId: session.id, modeId: 'plan' })).resolves.toEqual({});
  }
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
  const editor = await openEditor(YOLO);
  const session = await editor.openSession();
  const path = join(testHome.workspace, 'notes.txt');
  await writeFile(path, 'one\n');
  model.script(call('Read', { path }), edit({ path, old_string: 'one', new_string: 'two' }), todoList([{ title: 'Review', status: 'pending' }]), say('Done.'));
  const image = { type: 'image', mimeType: 'image/png', data: solidPngBase64(8, 8) };
  await editor.client.send('session/prompt', { sessionId: session.id, prompt: [image] });
  await editor.client.close();

  const restarted = await openEditor(YOLO);
  await restarted.client.send('session/load', { sessionId: session.id, cwd: testHome.workspace, mcpServers: [] });
  const updates = restarted.client.sessionUpdates().map((message) => (message.params as { update: SessionUpdate }).update);
  expect(updates.flatMap((update) => (update.sessionUpdate === 'user_message_chunk' ? [update.content] : []))).toEqual([image]);
  expect(toolUpdates(updates).filter((update) => update.status === 'completed').flatMap((update) => update.content ?? [])).toContainEqual(
    expect.objectContaining({ type: 'diff', oldText: 'one', newText: 'two' }),
  );
  expect(plans(updates)).toEqual([['Review']]);
});

test('shows the picture a tool returned, live and after a load', T, async ({ openEditor, model, testHome }) => {
  const editor = await openEditor({
    config: { ...YOLO.config, extra: { mcp: { startup_wait_ms: 20_000 } } },
  });
  const picture = { type: 'image', mimeType: 'image/png', data: solidPngBase64(8, 8) } as const;
  const { command, args, env } = fakeMcpServer('camera', {
    tools: [{ name: 'shoot', reply: { content: [{ type: 'text', text: 'Taken.' }, picture] } }],
  });
  const session = await editor.openSession({
    mcpServers: [{ name: 'camera', command, args: [...args], env: Object.entries(env ?? {}).map(([name, value]) => ({ name, value })) }],
  });
  await writeFile(join(testHome.workspace, 'photo.png'), Buffer.from(picture.data, 'base64'));
  model.script(call('Read', { path: 'photo.png' }), selectTools('mcp__camera__shoot'), call('mcp__camera__shoot', {}), say('Seen.'));
  const completed = (updates: readonly SessionUpdate[]): unknown[] => toolUpdates(updates).filter((update) => update.status === 'completed').map((update) => update.content);
  const results = (updates: readonly SessionUpdate[]): unknown[] => {
    const finished = new Map(toolUpdates(updates).filter((update) => update.status === 'completed').map((update) => [update.toolCallId, update.content]));
    return [...finished.values()];
  };
  const expected = [
    [{ type: 'content', content: picture }],
    [{ type: 'content', content: { type: 'text', text: expect.stringContaining('mcp__camera__shoot') } }],
    [{ type: 'text', text: 'Taken.' }, picture, { type: 'text', text: expect.any(String) }].map((content) => ({ type: 'content', content })),
  ];

  await session.prompt('Look at the photo and take another.');

  await vi.waitFor(() => { expect(results(session.updates())).toEqual(expected); });
  expect(completed(session.updates())[0]).toEqual([{ type: 'content', content: { type: 'text', text: '[image_url]' } }]);
  expect(results(await reopened(editor, session, testHome.workspace))).toEqual(expected);
});

test('replays the images of a user message in the order they were sent', T, async ({ openEditor, model, testHome }) => {
  const editor = await openEditor();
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

test('answers the next prompt with its reply after a cancelled compaction', T, async ({ openEditor, model }) => {
  const session = await (await openEditor(YOLO)).openSession();
  model.lane('compaction').script(held('summary', say('Never used.')));
  model.script(say('First reply.'), held('reply', say('Here is the reply.')));
  const answer = session.prompt('Work.');
  await vi.waitFor(() => { expect(session.shownTexts()).toContainEqual('First reply.'); });
  expect(await answer).toEqual({ stopReason: 'end_turn' });

  const compacted = session.prompt('/compact');
  await model.hold('summary').reached();
  session.cancel();
  expect(await compacted).toEqual({ stopReason: 'cancelled' });

  const answered = vi.fn();
  const next = session.prompt('Go on.').then(answered);
  await model.hold('reply').reached();
  expect(answered).not.toHaveBeenCalled();
  model.hold('reply').release();
  await next;
  expect(answered).toHaveBeenCalledWith({ stopReason: 'end_turn' });
  expect(session.shownTexts().at(-1)).toBe('Here is the reply.');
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

test('withdraws the approval of a waiting command once the same command is approved for the session', T, async ({ openEditor, model }) => {
  const editor = await openEditor();
  const session = await editor.openSession();
  const answers: Array<(response: unknown) => void> = [];
  editor.client.onRequest('session/request_permission', () => new Promise((resolve) => { answers.push(resolve); }));
  const command = 'echo hi >> out.txt';
  model.script(batch(bash(command), bash(command)), say('Done.'));
  const answer = session.prompt('Run it twice.');
  await vi.waitFor(() => { expect(answers).toHaveLength(2); }, 10_000);

  answers[0]!({ outcome: { outcome: 'selected', optionId: 'approve_always' } });

  expect(await answer).toEqual({ stopReason: 'end_turn' });
  const asked = editor.client.received.filter((message) => message.method === 'session/request_permission');
  await vi.waitFor(() => {
    expect(editor.client.received).toContainEqual(
      expect.objectContaining({ method: '$/cancel_request', params: { requestId: asked[1]?.id } }),
    );
  });
  const cancelled = editor.client.received.filter((message) => message.method === '$/cancel_request');
  expect(cancelled.map((message) => (message.params as { requestId: unknown }).requestId)).toEqual([asked[1]?.id]);
  answers[1]!({ outcome: { outcome: 'cancelled' } });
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
  expect(order.filter((kind, index) => kind !== order[index - 1])).toEqual(['agent_thought_chunk', 'agent_message_chunk', 'tool_call', 'agent_thought_chunk', 'agent_message_chunk']);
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
