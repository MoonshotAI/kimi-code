import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { exitPlanMode, held, httpError, say, todoList, write, writePlan } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, useNetworkGuard, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import { editorFixtures, type EditorFixtures } from './_helpers/editor';

useNetworkGuard();

const test = base.extend<HomeFixtures & ModelFixtures & EditorFixtures>({
  ...homeFixtures(),
  ...modelFixtures(),
  ...editorFixtures(),
});

const HIGH_RISK = 'The request was rejected because it was considered high risk';

test('/undo takes back a rejected message so that the session can go on', { timeout: 30_000 }, async ({ openEditor, model }) => {
  const { openSession } = await openEditor();
  const session = await openSession();
  model.script(say('Noted.'), httpError(400, { message: HIGH_RISK }), say('Fine.'));
  await session.prompt('Keep the first note.');

  const rejected = session.prompt('A long pasted note.');
  await expect(rejected).rejects.toThrow(HIGH_RISK);
  await expect(rejected).rejects.toThrow('/undo');
  expect(await session.prompt('/undo')).toMatchObject({ stopReason: 'end_turn' });
  expect(session.shownTexts().at(-1)).toContain('Took back the last message');
  expect(await session.prompt('Go on.')).toMatchObject({ stopReason: 'end_turn' });

  const sent = model.requests().at(-1)!.texts('user').join('\n');
  expect(sent).toContain('Keep the first note.');
  expect(sent).toContain('Go on.');
  expect(sent).not.toContain('A long pasted note.');
});

test('/undo with a count takes back that many messages, keeps the files and stays undone after a reload', { timeout: 30_000 }, async ({ openEditor, model, testHome }) => {
  const { client, openSession } = await openEditor({ config: { defaultPermissionMode: 'yolo' } });
  const session = await openSession();
  const path = join(testHome.workspace, 'kept.txt');
  model.script(say('One.'), write({ path, content: 'kept' }), say('Two.'), say('Three.'), say('Four.'));
  for (const text of ['First.', 'Second.', 'Third.']) await session.prompt(text);

  await session.prompt('/undo 2');

  expect(session.shownTexts().at(-1)).toContain('Took back the last 2 messages');
  expect(await readFile(path, 'utf8')).toBe('kept');
  const seen = session.updates().length;
  await client.send('session/load', { sessionId: session.id, cwd: testHome.workspace, mcpServers: [] });
  const replayed = JSON.stringify(session.updates().slice(seen));
  expect(replayed).toContain('First.');
  expect(replayed).not.toContain('Second.');
  expect(replayed).not.toContain('Third.');
  model.expectCacheBreak('the undone messages are gone');
  await session.prompt('Fourth.');
  expect(model.requests().at(-1)!.texts('user').join('\n')).not.toMatch(/Second\.|Third\./);
});

test('/undo says why it did nothing', { timeout: 30_000 }, async ({ openEditor, model }) => {
  const { openSession } = await openEditor();
  const session = await openSession();
  await session.prompt('/undo');
  expect(session.shownTexts().at(-1)).toMatch(/nothing to undo/i);
  model.script(say('One.'), held('slow', say('Two.')));
  await session.prompt('First.');
  for (const count of ['0', '-1', 'two', '1.5']) {
    await session.prompt(`/undo ${count}`);
    expect(session.shownTexts().at(-1), count).toBe('Usage: /undo [number of messages], for example /undo 2.');
  }
  await session.prompt('/undo 5');
  expect(session.shownTexts().at(-1)).toMatch(/^\/undo failed: .*1/);
  const running = session.prompt('Second.');
  await model.hold('slow').reached();
  await session.prompt('/undo');
  expect(session.shownTexts().at(-1)).toContain('Cannot undo while a turn is active');
  model.hold('slow').release();
  expect(await running).toMatchObject({ stopReason: 'end_turn' });
});

test('/undo shows the to-do list and the mode from before the message', { timeout: 30_000 }, async ({ openEditor, model }) => {
  const { client, openSession } = await openEditor();
  client.onRequest('session/request_permission', (params) => {
    const { options } = params as { options: Array<{ optionId: string; kind: string }> };
    return { outcome: { outcome: 'selected', optionId: options.find((option) => option.kind === 'allow_once')!.optionId } };
  });
  const session = await openSession();
  const kinds = (kind: string) => session.updates().filter((update) => update.sessionUpdate === kind);
  const todos = (title: string) => todoList([{ title, status: 'pending' }]);
  model.script(todos('Early'), say('One.'), todos('Late'), writePlan('# Plan'), exitPlanMode(), say('Two.'));
  await session.prompt('First.');
  await client.send('session/set_mode', { sessionId: session.id, modeId: 'plan' });
  await session.prompt('Second.');
  expect(kinds('plan').at(-1)).toMatchObject({ entries: [{ content: 'Late' }] });
  expect(kinds('current_mode_update').at(-1)).toMatchObject({ currentModeId: 'default' });

  await session.prompt('/undo');
  expect(kinds('plan').at(-1)).toMatchObject({ entries: [{ content: 'Early' }] });
  expect(kinds('current_mode_update').at(-1)).toMatchObject({ currentModeId: 'plan' });

  await session.prompt('/undo');
  expect(kinds('plan').at(-1)).toMatchObject({ entries: [] });
});
