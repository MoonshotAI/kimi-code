import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { ContentBlock, RequestPermissionRequest } from '@agentclientprotocol/sdk';
import { bash, call, say, todoList, write } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, useNetworkGuard, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base, vi } from 'vitest';

import { editorFixtures, type Editor, type EditorFixtures, type SessionUpdate } from './_helpers/editor';

useNetworkGuard();

const test = base.extend<HomeFixtures & ModelFixtures & EditorFixtures>({
  ...homeFixtures(),
  ...modelFixtures(),
  ...editorFixtures(),
});

const T = { timeout: 30_000 };

function approvals(editor: Editor): RequestPermissionRequest[] {
  const asked: RequestPermissionRequest[] = [];
  editor.client.onRequest('session/request_permission', (params) => {
    asked.push(params as RequestPermissionRequest);
    return { outcome: { outcome: 'selected', optionId: 'reject' } };
  });
  return asked;
}

test('gives a mentioned file, selection and link back to the editor when the session is loaded', T, async ({ openEditor, model, testHome }) => {
  const editor = await openEditor();
  const session = await editor.openSession();
  const main = pathToFileURL(join(testHome.workspace, 'main file.ts')).href;
  const prompt: ContentBlock[] = [
    { type: 'text', text: 'Explain ' },
    { type: 'resource', resource: { uri: `${main}?symbol=run&kind="x"#L1:3`, text: 'const a = "<b>";\n</resource> & more\n' } },
    { type: 'text', text: ' and ' },
    { type: 'resource_link', uri: 'https://example.com/a?b=1&c=2', name: 'Issue "7" & <notes>' },
  ];
  model.script(say('It runs.'));
  await editor.client.send('session/prompt', { sessionId: session.id, prompt });
  await vi.waitFor(() => { expect(session.updates().some((update) => update.sessionUpdate === 'session_info_update')).toBe(true); });
  const before = session.updates().length;

  await editor.client.send('session/load', { sessionId: session.id, cwd: testHome.workspace, mcpServers: [] });

  const replayed = session.updates().slice(before).flatMap((update) => (update.sessionUpdate === 'user_message_chunk' ? [update.content] : []));
  expect(replayed).toEqual(prompt);
  const { sessions } = (await editor.client.send('session/list', { cwd: testHome.workspace })) as { sessions: { title?: string | null }[] };
  expect(sessions.map((listed) => listed.title)).toEqual(['Explain @main file.ts and @Issue "7" & <notes>']);
});

test.for([
  ['a notice', { session: { notices: {} } }, (description: string) => ({ sessionUpdate: 'notice', severity: 'warning', title: 'Attachment left out', description })],
  ['a line in the conversation', {}, (text: string) => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `\n\nWarning: ${text}\n\n` } })],
] as const)('tells the user with %s which attachments the model does not get', { timeout: 30_000 }, async ([, capabilities, shown], { openEditor, model }) => {
  const { client, openSession } = await openEditor({ capabilities });
  const session = await openSession();
  model.script(say('There is no attachment.'));

  await client.send('session/prompt', {
    sessionId: session.id,
    prompt: [
      { type: 'text', text: 'Summarize this.' },
      { type: 'resource', resource: { uri: 'file:///work/my%20spec.pdf', mimeType: 'application/pdf', blob: 'JVBERi0=' } },
      { type: 'audio', mimeType: 'audio/wav', data: 'AAAA' },
    ],
  });

  const warning = 'Kimi cannot read this kind of attachment, so it was left out of the message: my spec.pdf (application/pdf), audio (audio/wav)';
  expect(session.updates()).toContainEqual(expect.objectContaining(shown(warning)));
});

test('gives the todo cards the same titles when the session is loaded', { timeout: 30_000 }, async ({ openEditor, model, testHome }) => {
  const { client, openSession } = await openEditor({ config: { defaultPermissionMode: 'yolo' } });
  const session = await openSession();
  const titles = (updates: readonly SessionUpdate[]): (string | null | undefined)[] => {
    const cards = new Map<string, string | null | undefined>();
    for (const update of updates) {
      if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') continue;
      cards.set(update.toolCallId, update.title ?? cards.get(update.toolCallId));
    }
    return [...cards.values()];
  };
  model.script(todoList([{ title: 'Review', status: 'pending' }]), todoList([]), call('TodoList', {}), say('Done.'));
  await session.prompt('Plan it.');
  const live = titles(session.updates());
  const seen = session.updates().length;

  await client.send('session/load', { sessionId: session.id, cwd: testHome.workspace, mcpServers: [] });

  expect(live).toEqual(['Updating todo list', 'Clearing todo list', 'Reading todo list']);
  expect(titles(session.updates().slice(seen))).toEqual(live);
});
