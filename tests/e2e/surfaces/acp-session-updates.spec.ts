import { expect } from '@playwright/test';

import { test } from '../probes/acp-editor';
import { reopenedProblem } from '../support/shown-turns';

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

test('the editor keeps each Agent outcome with its call, including an unfinished background launch', async ({ editor }) => {
  const input = { prompt: 'Count.', run_in_background: true };
  const receipt = 'task_id: count\nstatus: running\nagent_id: agent-2';
  const evidence = [{
    userTextsSinceReply: [] as string[],
    view: { system: '', stream: true, tools: [], messages: [
      { role: 'assistant' as const, text: '', parts: [], calls: [{ id: 'third', name: 'Agent', arguments: JSON.stringify(input) }] },
      { role: 'tool' as const, text: receipt, parts: [], calls: [], callId: 'third' },
    ] },
  }];
  const card = (toolCallId: string, status: string, text: string, rawInput: object = { prompt: 'Count.' }) => ({
    sessionUpdate: 'tool_call', toolCallId, status, title: 'Agent', rawInput,
    content: [{ type: 'content', content: { type: 'text', text } }],
  });
  await editor.driver.open(undefined);
  const replay = async (first: string, second: string, launch: string, requests = evidence, live = 'in_progress') => {
    editor.onPrompt = (id) => {
      editor.notify(id, card('0:first', 'completed', 'agent_id: agent-0'));
      editor.notify(id, card('0:second', 'failed', 'agent_id: agent-1'));
      editor.notify(id, card('0:third', live, live === 'in_progress' ? '' : 'agent_id: agent-2', input));
    };
    await editor.driver.newSession();
    await editor.driver.send('question');
    await editor.driver.waitIdle();
    const seen = await editor.driver.shownConversation(undefined, requests);
    editor.onLoad = (id) => {
      editor.notify(id, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'question' } });
      editor.notify(id, card('replayed:1:first', first, 'agent_id: agent-0'));
      editor.notify(id, card('replayed:1:second', second, 'agent_id: agent-1'));
      editor.notify(id, card('replayed:1:third', 'completed', launch, input));
    };
    await editor.driver.openSession('question');
    return reopenedProblem(seen, await editor.driver.shownConversation(undefined, requests));
  };
  expect(await replay('completed', 'failed', receipt)).toBeUndefined();
  expect(await replay('failed', 'completed', receipt)).toContain('the tools');
  expect(await replay('completed', 'failed', receipt.replace('count', 'other'))).toContain('background task');
  expect(await replay('completed', 'failed', receipt.replace('agent-2', 'agent-1'))).toContain('background task');
  expect(await replay('completed', 'failed', receipt, [])).toContain('the tools');
  const failure = (agent: string) => [{ ...evidence[0]!, userTextsSinceReply: [`<notification id="task:count:failed" source_kind="background_task" source_id="count" agent_id="${agent}">`] }];
  expect(await replay('completed', 'failed', receipt, failure('agent-2'), 'failed')).toBeUndefined();
  expect(await replay('completed', 'failed', receipt, failure('agent-1'), 'failed')).toBeDefined();
  expect(await replay('completed', 'failed', receipt, failure('agent-2'), 'completed')).toBeDefined();
});

test('a background launch receipt belongs to one command and does not replace a rejection or an unconfirmed outcome', async ({ editor }) => {
  const input = { command: 'watch north', run_in_background: true };
  const receipt = 'task_id: north\nstatus: running';
  const notification = (outcome: string, id = 'north') => `<notification id="task:${id}:${outcome}" category="task" type="task.${outcome}" source_kind="background_task" source_id="${id}">`;
  const evidence = [{
    userTextsSinceReply: [notification('killed')],
    view: { system: '', stream: true, tools: [], messages: [
      { role: 'assistant' as const, text: '', parts: [], calls: [{ id: 'launch', name: 'Bash', arguments: JSON.stringify(input) }] },
      { role: 'tool' as const, text: receipt, parts: [], calls: [], callId: 'launch' },
    ] },
  }];
  const card = (status: string, text: string, rawInput = input, title = 'Bash') => ({
    sessionUpdate: 'tool_call', toolCallId: '0:launch', kind: 'execute', title, rawInput, status,
    content: [{ type: 'content', content: { type: 'text', text } }],
  });
  const live = card('failed', 'Route retired');
  const launch = card('completed', receipt);
  const check = async (before: typeof live, after: typeof live | undefined, requests = evidence) => {
    await editor.driver.newSession();
    editor.onPrompt = (id) => editor.notify(id, before);
    await editor.driver.send('question');
    await editor.driver.waitIdle();
    const seen = await editor.driver.shownConversation(undefined, requests);
    expect(seen.entries.map((entry) => entry.from)).toEqual(['user', expect.stringMatching(/^(task|tools)$/)]);
    editor.onLoad = (id) => {
      editor.notify(id, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'question' } });
      if (after) editor.notify(id, { ...after, toolCallId: 'replayed:2:launch' });
    };
    await editor.driver.openSession('question');
    return reopenedProblem(seen, await editor.driver.shownConversation(undefined, requests));
  };
  await editor.driver.open(undefined);
  expect(await check(live, launch)).toBeUndefined();
  for (const outcome of ['failed', 'timed_out']) {
    const confirmed = (id: string) => [{ ...evidence[0]!, userTextsSinceReply: [notification(outcome, id)] }];
    expect(await check(live, launch, confirmed('north'))).toBeUndefined();
    expect(await check(live, launch, confirmed('south'))).toContain('the tools');
    expect(await check(card('completed', 'Finished.'), launch, confirmed('north'))).toBeDefined();
  }
  const second = {
    userTextsSinceReply: [notification('completed', 'south')],
    view: { system: '', stream: true, tools: [], messages: [
      { role: 'assistant' as const, text: '', parts: [], calls: [{ id: 'second', name: 'Bash', arguments: JSON.stringify(input) }] },
      { role: 'tool' as const, text: 'task_id: south\nstatus: running', parts: [], calls: [], callId: 'second' },
    ] },
  };
  const repeated = [second, ...evidence, second];
  expect(await check(live, launch, repeated)).toBeUndefined();
  expect(await check(live, card('completed', 'task_id: south\nstatus: running'), repeated)).toContain('background task');
  expect(await check({ ...live, toolCallId: '0:second' }, launch, repeated)).toBeDefined();
  expect(await check(live, undefined)).toBeDefined();
  expect(await check(live, card('completed', 'task_id: south\nstatus: running'))).toBeDefined();
  expect(await check(live, card('completed', receipt, { ...input, command: 'watch south' }))).toBeDefined();
  expect(await check(live, launch, [])).toContain('the tools');
  expect(await check(live, card('failed', 'was not run because the user rejected the approval request'))).toContain('background task');
  expect(await check(live, card('completed', 'task_id: north\nstatus: killed'))).toContain('background task');
  expect(await check(live, launch, [{ ...evidence[0]!, userTextsSinceReply: [] }])).toContain('the tools');
  expect(await check(live, launch, [{ ...evidence[0]!, view: { system: '', stream: true, tools: [], messages: [] } }])).toContain('the tools');
  expect(await check(live, launch)).toBeUndefined();
  expect(await check(card('completed', 'Finished.'), launch)).toBeDefined();
  expect(await check(card('failed', 'was not run because the user rejected the approval request'), launch)).toBeDefined();
  const foreground = { ...input, run_in_background: false };
  expect(await check(card('failed', 'Stopped.', foreground), card('completed', receipt, foreground))).toBeDefined();
  expect(await check(card('failed', 'Rejected.', foreground, 'TaskStop'), card('completed', 'Stopped.', foreground, 'TaskStop'))).toBeDefined();
});
