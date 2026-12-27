import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { bash, held, httpError, read, say, withUsage } from '@moonshot-ai/testkit/model';
import {
  homeFixtures,
  modelFixtures,
  useNetworkGuard,
  type HomeFixtures,
  type ModelFixtures,
} from '@moonshot-ai/testkit/vitest';
import { expect, test as base, vi } from 'vitest';

import { editorFixtures, type EditorFixtures, type EditorSession } from './_helpers/editor';

useNetworkGuard();

const test = base.extend<HomeFixtures & ModelFixtures & EditorFixtures & { session: EditorSession }>({
  ...homeFixtures(),
  ...modelFixtures(),
  ...editorFixtures(),
  session: async ({ openEditor, testHome }, use) => {
    await writeFile(join(testHome.workspace, 'parser.ts'), 'export const parser = 1;');
    const editor = await openEditor({
      modelOptions: { maxContextSize: 40_000 },
      config: { loopControl: { compaction_trigger_ratio: 0.7, compaction_max_attempts: 1 } },
    });
    await use(await editor.openSession());
  },
});

test('tells the user an automatic compaction started and finished without asking for a retry', { timeout: 30_000 }, async ({ session, model }) => {
  model.lane('compaction').script(say('Summary: the parser was read.'));
  model.script(withUsage({ input: 30_000, output: 10 }, read('parser.ts')), say('It returns a tree.'));

  expect(await session.prompt('Explain the parser.')).toEqual({ stopReason: 'end_turn' });

  expect(session.shownTexts()).toEqual([
    'Compacting conversation context…',
    expect.stringMatching(/^Compaction completed\.\n/),
    'It returns a tree.',
  ]);
});

test('gives a command its own card when the model reuses a call id after a compaction within the turn', { timeout: 30_000 }, async ({ openEditor, model }) => {
  const { client, openSession } = await openEditor({
    modelOptions: { maxContextSize: 40_000 },
    config: { loopControl: { compaction_trigger_ratio: 0.7, compaction_max_attempts: 1 } },
  });
  const session = await openSession();
  const approvals: string[] = [];
  client.onRequest('session/request_permission', (params) => {
    approvals.push((params as { toolCall: { toolCallId: string } }).toolCall.toolCallId);
    return { outcome: { outcome: 'selected', optionId: 'approve_once' } };
  });
  model.lane('compaction').script(say('Summary: the first command ran.'));
  model.script(
    withUsage({ input: 30_000, output: 10 }, bash('mkdir first', { id: 'Bash_0' })),
    bash('mkdir second', { id: 'Bash_0' }),
    say('Both ran.'),
  );

  await session.prompt('Make both folders.');

  const cards = session.updates().flatMap((update) => (update.sessionUpdate === 'tool_call' ? [update.toolCallId] : []));
  expect(new Set(cards).size).toBe(2);
  expect(approvals).toEqual(cards);
  const finished = session.updates().flatMap((update) => (update.sessionUpdate === 'tool_call_update' && update.status === 'completed' ? [update.toolCallId] : []));
  expect(finished).toEqual(cards);
});

test('tells the user why a requested compaction failed', { timeout: 30_000 }, async ({ session, model }) => {
  model.lane('compaction').script(httpError(400, { message: 'The summary request was refused.' }));
  model.script(say('The parser reads tokens.'), say('Still here.'));
  await session.prompt('Explain the parser.');

  expect(await session.prompt('/compact')).toEqual({ stopReason: 'end_turn' });

  expect(session.shownTexts().at(-1)).toMatch(/^Compaction failed: .*The summary request was refused\./);
  expect(session.shownTexts()).not.toContain('Compaction cancelled.');
  expect(await session.prompt('Go on.')).toEqual({ stopReason: 'end_turn' });
});

test('answers /compact when the compaction is done, so the next prompt is accepted', { timeout: 30_000 }, async ({ session, model }) => {
  model.lane('compaction').script(held('summary', say('Summary: the parser was read.')));
  model.script(say('The parser reads tokens.'), say('It returns a tree.'));
  await session.prompt('Explain the parser.');
  const answered = vi.fn();
  const compacted = session.prompt('/compact').then(answered);
  await model.hold('summary').reached();
  await session.prompt('/status');
  expect(answered).not.toHaveBeenCalled();

  model.hold('summary').release();
  await compacted;

  expect(answered).toHaveBeenCalledWith({ stopReason: 'end_turn' });
  expect(session.shownTexts().at(-1)).toMatch(/^Compaction completed\.\n/);
  expect(await session.prompt('What does it return?')).toEqual({ stopReason: 'end_turn' });
});

test('keeps the files and the text after them in the instructions of /compact', { timeout: 30_000 }, async ({ openEditor, model }) => {
  const { client, openSession } = await openEditor();
  const session = await openSession();
  model.lane('compaction').script(say('Summary: the parser was read.'));
  model.script(say('The parser reads tokens.'));
  await session.prompt('Explain the parser.');

  await client.send('session/prompt', {
    sessionId: session.id,
    prompt: [
      { type: 'text', text: '/compact keep what concerns ' },
      { type: 'resource_link', uri: 'file:///work/src/parser.ts', name: 'parser.ts' },
      { type: 'text', text: ' and its tests' },
    ],
  });

  expect(model.lane('compaction').requests().at(-1)!.texts('user').at(-1)).toMatch(/keep what concerns \/work\/src\/parser\.ts\s+and its tests/);
});

test.for([401, 403])('tells the user why a requested compaction failed when the service answers %i', { timeout: 30_000 }, async (status, { session, model }) => {
  model.lane('compaction').script(httpError(status, { message: 'The key was turned down.' }));
  model.script(say('The parser reads tokens.'));
  await session.prompt('Explain the parser.');

  expect(await session.prompt('/compact')).toEqual({ stopReason: 'end_turn' });

  expect(session.shownTexts().slice(1)).toEqual(['Compacting conversation context…', expect.stringMatching(/^Compaction failed: .*The key was turned down\./)]);
});

test('reports a failed compaction as failed after an earlier answer was cancelled', { timeout: 30_000 }, async ({ session, model }) => {
  model.lane('compaction').script(httpError(400, { message: 'The summary request was refused.' }));
  model.script(say('The parser reads tokens.'), held('answer', say('Never.')));
  await session.prompt('Explain the parser.');
  const cancelled = session.prompt('Go on.');
  await model.hold('answer').reached();
  session.cancel();
  expect(await cancelled).toEqual({ stopReason: 'cancelled' });

  await session.prompt('/compact');

  expect(session.shownTexts()).not.toContain('Compaction cancelled.');
  expect(session.shownTexts().at(-1)).toMatch(/^Compaction failed: /);
});

test('reports a compaction that failed during an answer as failed, not cancelled', { timeout: 30_000 }, async ({ session, model }) => {
  model.lane('compaction').script(httpError(400, { message: 'The summary request was refused.' }));
  model.script(withUsage({ input: 30_000, output: 10 }, read('parser.ts')));

  await expect(session.prompt('Explain the parser.')).rejects.toThrow('The summary request was refused.');
  await session.prompt('/status');

  expect(session.shownTexts().slice(0, -1)).toEqual(['Compacting conversation context…', expect.stringMatching(/^Compaction failed: .*The summary request was refused\./)]);
});

test('says why a session cannot be forked while its compaction runs', { timeout: 30_000 }, async ({ openEditor, model, testHome }) => {
  const { client, openSession } = await openEditor();
  const session = await openSession();
  model.lane('compaction').script(held('summary', say('Summary: the parser was read.')));
  model.script(say('Read the parser.'));
  await session.prompt('Read the parser.');
  const compacted = session.prompt('/compact');
  await model.hold('summary').reached();

  await expect(client.send('session/fork', { sessionId: session.id, cwd: testHome.workspace })).rejects.toThrow(/"code":-32600.*cannot be forked while compaction/);

  model.hold('summary').release();
  await compacted;
});

test('stops a requested compaction when the user cancels, and accepts the next prompt', { timeout: 30_000 }, async ({ session, model }) => {
  model.lane('compaction').script(held('summary', say('Summary: the parser was read.')));
  model.script(say('The parser reads tokens.'), say('It returns a tree.'));
  await session.prompt('Explain the parser.');
  const compacted = session.prompt('/compact');
  await model.hold('summary').reached();

  session.cancel();

  expect(await compacted).toEqual({ stopReason: 'cancelled' });
  expect(session.shownTexts().slice(-2)).toEqual(['Compacting conversation context…', 'Compaction cancelled.']);
  expect(await session.prompt('What does it return?')).toEqual({ stopReason: 'end_turn' });
});

test('stops a compaction cancelled in the same moment it was requested', { timeout: 30_000 }, async ({ session, model }) => {
  model.script(say('The parser reads tokens.'), say('It returns a tree.'));
  await session.prompt('Explain the parser.');
  const compacted = session.prompt('/compact');

  session.cancel();

  expect(await compacted).toEqual({ stopReason: 'cancelled' });
  expect(session.shownTexts().join('\n')).not.toContain('Compaction completed.');
  expect(await session.prompt('What does it return?')).toEqual({ stopReason: 'end_turn' });
});

test('runs a compaction requested during a turn after that turn, and answers it then', { timeout: 30_000 }, async ({ session, model }) => {
  model.lane('compaction').script(say('Summary: the parser was read.'));
  model.script(held('reply', say('The parser reads tokens.')));
  const answer = session.prompt('Explain the parser.');
  await model.hold('reply').reached();
  const compacted = session.prompt('/compact');
  await vi.waitFor(() => { expect(session.shownTexts()).toContainEqual(expect.stringContaining('Context compaction scheduled')); });

  model.hold('reply').release();

  expect(await answer).toEqual({ stopReason: 'end_turn' });
  expect(await compacted).toEqual({ stopReason: 'end_turn' });
  expect(session.shownTexts().at(-1)).toMatch(/^Compaction completed\.\n/);
});

test('cancels both the turn and the compaction waiting for it', { timeout: 30_000 }, async ({ session, model }) => {
  model.script(held('reply', say('The parser reads tokens.')));
  const answer = session.prompt('Explain the parser.');
  await model.hold('reply').reached();
  const compacted = session.prompt('/compact');
  await vi.waitFor(() => { expect(session.shownTexts()).toContainEqual(expect.stringContaining('Context compaction scheduled')); });

  session.cancel();

  expect(await answer).toEqual({ stopReason: 'cancelled' });
  expect(await compacted).toEqual({ stopReason: 'cancelled' });
});

test('cancels an automatic compaction that a requested one is waiting for', { timeout: 30_000 }, async ({ session, model }) => {
  model.lane('compaction').script(held('automatic', say('Summary: the parser was read.')), say('Summary: the parser was read.'));
  model.script(withUsage({ input: 30_000, output: 10 }, held('reply', say('The parser reads tokens.'))), say('It returns a tree.'));
  const answer = session.prompt('Explain the parser.');
  await model.hold('reply').reached();
  const compacted = session.prompt('/compact');
  await vi.waitFor(() => { expect(session.shownTexts()).toContainEqual(expect.stringContaining('Context compaction scheduled')); });
  model.hold('reply').release();
  expect(await answer).toEqual({ stopReason: 'end_turn' });
  await model.hold('automatic').reached();

  session.cancel();

  expect(await compacted).toEqual({ stopReason: 'cancelled' });
  expect(await session.prompt('What does it return?')).toEqual({ stopReason: 'end_turn' });
});

test('reports a compaction the user stopped as cancelled, not failed', { timeout: 30_000 }, async ({ session, model }) => {
  model.lane('compaction').script(held('summary', say('Summary: the parser was read.')));
  model.script(withUsage({ input: 30_000, output: 10 }, read('parser.ts')));
  const answer = session.prompt('Explain the parser.');
  await model.hold('summary').reached();

  session.cancel();

  expect(await answer).toEqual({ stopReason: 'cancelled' });
  expect(session.shownTexts()).toEqual(['Compacting conversation context…', 'Compaction cancelled.']);
});

test('does not blame compaction for a prompt that failed on its own', { timeout: 30_000 }, async ({ session, model }) => {
  model.script(httpError(400, { message: 'The request was refused.' }));

  await expect(session.prompt('Explain the parser.')).rejects.toThrow('The request was refused.');
  await session.prompt('/status');

  expect(session.shownTexts()).toEqual([expect.stringContaining('(thinking:')]);
});

const longAnswer = () => withUsage({ input: 30_000, output: 10 }, say('It returns a tree.'));

test('runs a message sent while the compaction that follows an answer is running', { timeout: 30_000 }, async ({ session, model }) => {
  model.lane('compaction').script(held('summary', say('Summary: the parser was read.')));
  model.script(longAnswer(), say('Going on.'));
  await session.prompt('Explain the parser.');
  await model.hold('summary').reached();

  const answer = session.prompt('Go on.');
  model.hold('summary').release();

  expect(await answer).toEqual({ stopReason: 'end_turn' });
  expect(session.shownTexts().at(-1)).toBe('Going on.');
});

test.for(['no message waits', 'a message waits'])('stops the compaction that follows an answer when the user cancels while %s', { timeout: 30_000 }, async (when, { session, model }) => {
  model.lane('compaction').script(held('summary', say('Never.')), say('Summary: the parser was read.'));
  model.script(longAnswer(), say('Going on.'));
  await session.prompt('Explain the parser.');
  await model.hold('summary').reached();
  const waiting = when === 'a message waits' ? session.prompt('Wait.') : Promise.resolve({ stopReason: 'cancelled' });

  session.cancel();

  expect(await waiting).toEqual({ stopReason: 'cancelled' });
  await vi.waitFor(() => { expect(session.shownTexts().at(-1)).toBe('Compaction cancelled.'); });
  expect(await session.prompt('Go on.')).toEqual({ stopReason: 'end_turn' });
  expect(session.shownTexts().at(-1)).toBe('Going on.');
});

test('keeps each compaction notice apart from the answer and updates the usage after it', { timeout: 30_000 }, async ({ session, model }) => {
  model.lane('compaction').script(say('Summary.'));
  model.script(say('It returns a tree.'));
  await session.prompt('Explain the parser.');
  const usageUpdates = () => session.updates().filter(({ sessionUpdate }) => sessionUpdate === 'usage_update').length;
  await vi.waitFor(() => { expect(usageUpdates()).toBe(1); });

  await session.prompt('/compact');

  const ids = session.updates().flatMap((update) => (update.sessionUpdate === 'agent_message_chunk' ? [update.messageId] : []));
  expect(ids).toHaveLength(3);
  expect(new Set(ids).size).toBe(3);
  expect(ids).not.toContain(undefined);
  await vi.waitFor(() => { expect(usageUpdates()).toBe(2); });
});
