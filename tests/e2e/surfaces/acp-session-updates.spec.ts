import { expect } from '@playwright/test';

import { test } from '../probes/acp-editor';

const terminalCard = {
  sessionUpdate: 'tool_call_update', toolCallId: 'shell', status: 'completed',
  content: [{ type: 'terminal', terminalId: 'old-terminal' }],
};

test('a completed card cannot display a terminal after the editor released it', async ({ editor }) => {
  await editor.driver.open(undefined);
  editor.request('terminal/create', { sessionId: 'a', command: process.execPath, args: ['--version'] });
  await expect.poll(() => editor.answers[0]).toMatchObject({ terminalId: expect.any(String) });
  const { terminalId } = editor.answers[0] as { terminalId: string };
  const card = { ...terminalCard, content: [{ type: 'terminal', terminalId }] };
  editor.request('terminal/wait_for_exit', { sessionId: 'a', terminalId });
  await expect.poll(() => editor.answers[1]).toMatchObject({ exitCode: 0 });
  editor.notify('a', { ...card, sessionUpdate: 'tool_call', title: 'Bash', status: 'in_progress' });
  editor.request('terminal/release', { sessionId: 'a', terminalId });
  await expect.poll(() => editor.answers[2]).toEqual({});

  editor.onPrompt = (id) => editor.notify(id, card);
  await expect(async () => {
    await editor.driver.send('Run the command.');
    await editor.driver.waitIdle();
  }).rejects.toThrow(`card shell refers to unavailable terminal ${terminalId}`);
});

test('ignores a late tool update and open background cards from the session the editor left', async ({ editor }) => {
  await editor.driver.open(undefined);
  editor.onPrompt = (id) => editor.notify(id, {
    sessionUpdate: 'tool_call', toolCallId: 'job', title: 'Bash', kind: 'execute', status: 'in_progress',
    rawInput: { command: 'make', run_in_background: true },
  });
  await editor.driver.send('Build in the background.');
  await editor.driver.waitIdle();
  editor.onCreate = (id) => editor.commands(id, 'tasks');
  await editor.driver.newSession();
  editor.notify('a', terminalCard);
  editor.onPrompt = (id) => editor.reply(id, 'No background tasks.');
  await editor.driver.listEditorTasks([]);
});

test('a successful retry does not finish the earlier tool card, even if another update follows the prompt response', async ({ editor }) => {
  await editor.driver.open(undefined);
  editor.onPrompt = (id) => {
    editor.notify(id, { sessionUpdate: 'tool_call', toolCallId: 'discarded', title: 'Bash', status: 'pending' });
    editor.notify(id, { sessionUpdate: 'tool_call_update', toolCallId: 'discarded', status: 'in_progress' });
    editor.notify(id, { sessionUpdate: 'tool_call', toolCallId: 'retry', title: 'Bash', status: 'completed' });
  };
  await editor.driver.send('Run the build.');
  editor.notify('a', { sessionUpdate: 'tool_call_update', toolCallId: 'discarded', status: 'failed' });
  await expect(editor.driver.waitIdle()).rejects.toThrow('unfinished tool arguments on card(s) discarded.');
});

test('accepts a failed attempt and a successful retry, ignoring new work after the prompt response', async ({ editor }) => {
  await editor.driver.open(undefined);
  editor.onPrompt = (id) => {
    editor.notify(id, { sessionUpdate: 'tool_call', toolCallId: 'first', title: 'Bash', status: 'pending' });
    editor.notify(id, { sessionUpdate: 'tool_call_update', toolCallId: 'first', status: 'failed' });
    editor.notify(id, { sessionUpdate: 'tool_call', toolCallId: 'retry', title: 'Bash', status: 'pending' });
    editor.notify(id, { sessionUpdate: 'tool_call_update', toolCallId: 'retry', status: 'completed' });
  };
  await editor.driver.send('Run the build.');
  editor.notify('a', { sessionUpdate: 'tool_call', toolCallId: 'later', title: 'Read', status: 'pending' });
  await editor.driver.waitIdle();
});

test('keeps the command list of a new session when it arrives before the editor switches sessions', async ({ editor }) => {
  editor.onCreate = (id) => editor.commands(id, 'skill:handoff');
  await editor.driver.open(undefined);
  editor.onCreate = (id) => {
    editor.commands(id, 'skill:handoff');
    editor.commands('a', 'skill:other');
  };
  await editor.driver.newSession();
  await editor.driver.useSkill('handoff');
  await editor.driver.waitIdle();
  expect(editor.requests).toEqual(['b']);
});

test('does not borrow a command offered only by the previous session', async ({ editor }) => {
  editor.onCreate = (id) => editor.commands(id, 'skill:handoff');
  await editor.driver.open(undefined);
  editor.onCreate = (id) => editor.commands(id, 'tasks');
  await editor.driver.newSession();
  await expect(editor.driver.useSkill('handoff')).rejects.toThrow('found no /skill:handoff');
  expect(editor.requests).toEqual([]);
  editor.onPrompt = (id) => editor.reply(id, 'No background tasks.');
  await editor.driver.listEditorTasks([]);
  expect(editor.requests).toEqual(['b']);
});

test('starts replay with a clean transcript while still counting earlier notifications', async ({ editor }) => {
  editor.onCreate = (id) => editor.commands(id, 'skill:original');
  await editor.driver.open(undefined);
  editor.onPrompt = (id) => editor.reply(id, 'before reload');
  await editor.driver.useSkill('original');
  await editor.driver.waitIdle();
  await editor.driver.newSession();
  editor.onLoad = (id) => {
    editor.commands(id, 'skill:reloaded');
    editor.replay(id);
  };
  await editor.driver.openSession('question');
  await editor.driver.expectReply('earlier answer');
  await editor.driver.expectAbsent('before reload');
  await expect(editor.driver.useSkill('original')).rejects.toThrow('found no /skill:original');
  await editor.driver.useSkill('reloaded');
  await editor.driver.waitIdle();
  expect(editor.requests).toEqual(['a', 'a']);
});

test('retry notices discard just the streamed attempts, including one sent in several chunks', async ({ editor }) => {
  await editor.driver.open(undefined);
  editor.onPrompt = (id) => {
    const chunk = (messageId: string, text: string) => editor.notify(id, { sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } });
    chunk('first', 'Leav');
    chunk('first', 'ing');
    editor.notify(id, { sessionUpdate: 'tool_call', toolCallId: 'preview', title: 'Bash', status: 'pending' });
    editor.notify(id, { sessionUpdate: 'tool_call_update', toolCallId: 'preview', status: 'failed' });
    editor.notify(id, { sessionUpdate: 'notice', severity: 'warning', title: 'Model request failed; retrying (attempt 2)' });
    chunk('second', 'Leaving');
    editor.reply(id, 'Model request failed; retrying (attempt 3) · immediately');
    chunk('third', 'Leaving at nine.');
  };
  await editor.driver.send('When?');
  await editor.driver.waitIdle();
  expect((await editor.driver.shownConversation()).entries).toEqual([{ from: 'user', text: 'When?' }, { from: 'model', text: 'Leaving at nine.' }]);
});

test('a retry after a submitted call keeps the text that preceded that call', async ({ editor }) => {
  await editor.driver.open(undefined);
  editor.onPrompt = (id) => {
    editor.reply(id, 'Checking the file.');
    editor.notify(id, { sessionUpdate: 'tool_call', toolCallId: 'read', title: 'Read', status: 'pending' });
    editor.notify(id, { sessionUpdate: 'tool_call_update', toolCallId: 'read', rawInput: { path: 'a.txt' }, status: 'completed' });
    editor.notify(id, { sessionUpdate: 'notice', severity: 'warning', title: 'Model request failed; retrying (attempt 2)' });
    editor.reply(id, 'Done.');
  };
  await editor.driver.send('Read it.');
  await editor.driver.waitIdle();
  expect((await editor.driver.shownConversation()).entries).toEqual([
    { from: 'user', text: 'Read it.' }, { from: 'model', text: 'Checking the file.' }, { from: 'tools', text: 'Read done' }, { from: 'model', text: 'Done.' },
  ]);
});

test('keeps unexpected replayed messages even when they say the same thing as a local notice', async ({ editor }) => {
  editor.onLoad = (id) => {
    editor.replay(id);
    editor.notify(id, { sessionUpdate: 'notice', severity: 'warning', title: 'Try again.' });
    const content = { type: 'text', text: 'Compaction cancelled.' };
    editor.notify(id, { sessionUpdate: 'agent_message_chunk', messageId: 'local_00112233-4455-4677-8899-aabbccddeeff', content });
    editor.notify(id, { sessionUpdate: 'user_message_chunk', messageId: 'extra-question', content: { type: 'text', text: 'Try again.' } });
    editor.notify(id, { sessionUpdate: 'agent_message_chunk', messageId: 'extra-answer', content });
  };
  await editor.driver.open('a');
  expect((await editor.driver.shownConversation()).entries).toEqual([
    { from: 'user', text: 'question' }, { from: 'model', text: 'earlier answer' },
    { from: 'user', text: 'Try again.' }, { from: 'model', text: 'Compaction cancelled.' },
  ]);
});
