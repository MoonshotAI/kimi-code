import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { bash, exitPlanMode, held, httpError, say, todoList, write, writePlan } from '@moonshot-ai/testkit/model';
import { nodeShellCommand } from '@moonshot-ai/testkit/fixtures';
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
  expect(session.shownTexts().at(-1)).toBe('Took back your message "A long pasted note." and everything after it. Kimi no longer sees that part, even if it is still shown here. Files, goals, scheduled tasks and running commands are unchanged.');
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

  expect(session.shownTexts().at(-1)).toContain('Took back your last 2 messages, starting with "Second.", and everything after them.');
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

test('/undo back into Plan asks for approval again', { timeout: 30_000 }, async ({ openEditor, model }) => {
  const { client, openSession } = await openEditor();
  const asked: unknown[] = [];
  client.onRequest('session/request_permission', (params) => {
    asked.push(params);
    return { outcome: { outcome: 'cancelled' } };
  });
  const session = await openSession();
  const setMode = (modeId: string) => client.send('session/set_mode', { sessionId: session.id, modeId });
  model.script(say('One.'), say('Two.'), bash('touch ran-in-plan.txt'), say('Stopped.'));
  await session.prompt('First.');
  await setMode('plan');
  await session.prompt('Second.');
  await setMode('yolo');

  await session.prompt('/undo');
  expect(session.updates().filter((update) => update.sessionUpdate === 'current_mode_update').at(-1)).toMatchObject({ currentModeId: 'plan' });
  model.expectCacheBreak('the undone message is gone');
  await session.prompt('Third.');

  expect(asked).toHaveLength(1);
});

test('/undo after a message that a hook blocked keeps the message before it', { timeout: 30_000 }, async ({ openEditor, model }) => {
  const block = nodeShellCommand("let s='';process.stdin.on('data',(d)=>s+=d).on('end',()=>{if(s.includes('BLOCKME')){console.error('No.');process.exit(2)}})");
  const { openSession } = await openEditor({ config: { hooks: [{ event: 'UserPromptSubmit', command: block }] } });
  const session = await openSession();
  model.script(say('One.'), say('Two.'), say('Three.'));
  await session.prompt('First.');
  await session.prompt('Precious.');
  expect(await session.prompt('BLOCKME')).toMatchObject({ stopReason: 'refusal' });

  await session.prompt('/undo');
  expect(session.shownTexts().at(-1)).toBe('Your last message was blocked before it reached Kimi, so there was nothing to take back. Send /undo 2 to take back the last message that did.');
  await session.prompt('Go on.');
  expect(model.requests().at(-1)!.texts('user').join('\n')).toContain('Precious.');

  expect(await session.prompt('BLOCKME')).toMatchObject({ stopReason: 'refusal' });
  model.script(say('Four.'));
  await session.prompt('Go further.');
  await session.prompt('/undo 2');
  expect(session.shownTexts().at(-1)).toContain('"Go further."');
  await session.prompt('/undo');
  expect(session.shownTexts().at(-1)).toContain('Send /undo 2 to take back the last message that did.');
  await session.prompt('/undo 2');
  expect(session.shownTexts().at(-1)).toContain('"Go on."');
});

test('the advice after a rejection leads back to before the first rejected message', { timeout: 30_000 }, async ({ openEditor, model }) => {
  const { openSession } = await openEditor();
  const session = await openSession();
  const rejection = httpError(400, { message: HIGH_RISK });
  model.script(say('Noted.'), rejection, rejection, say('Fine.'), rejection);
  await session.prompt('First.');
  await expect(session.prompt('Pasted note.')).rejects.toThrow('Send /undo to go back to before it.');
  await expect(session.prompt('Hello?')).rejects.toThrow('Send /undo 2 to go back to before it.');
  await session.prompt('/undo 2');
  expect(await session.prompt('Go on.')).toMatchObject({ stopReason: 'end_turn' });
  await expect(session.prompt('Another note.')).rejects.toThrow('Send /undo to go back to before it.');
});

test('/undo is the command even when a skill has the same name', { timeout: 30_000 }, async ({ openEditor, model, testHome }) => {
  const directory = join(testHome.dataDir, 'skills', 'undo');
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'SKILL.md'), '---\nname: undo\ndescription: Reverts a commit\n---\nRevert the last commit.\n');
  const { openSession } = await openEditor();
  const session = await openSession();
  model.script(say('One.'), say('Reverted.'));
  await session.prompt('First.');
  await session.prompt('/undo');
  expect(session.shownTexts().at(-1)).toContain('Took back your message "First."');
  model.expectCacheBreak('the undone message is gone');
  await session.prompt('/skill:undo');
  expect(session.shownTexts().at(-1)).toBe('Reverted.');
});

for (const reopen of ['session/resume', 'session/load', 'session/fork', 'a restart'] as const) {
  test(`/undo keeps the message before a blocked one after ${reopen}`, { timeout: 30_000 }, async ({ openEditor, model, testHome }) => {
    const block = nodeShellCommand("let s='';process.stdin.on('data',(d)=>s+=d).on('end',()=>{if(s.includes('BLOCKME')){console.error('No.');process.exit(2)}})");
    const config = { hooks: [{ event: 'UserPromptSubmit' as const, command: block }] };
    const first = await openEditor({ config });
    const session = await first.openSession();
    model.script(say('One.'), say('Two.'), say('Three.'));
    await session.prompt('First.');
    await session.prompt('Precious.');
    expect(await session.prompt('BLOCKME')).toMatchObject({ stopReason: 'refusal' });

    let { client } = first;
    if (reopen === 'a restart') {
      await client.close();
      ({ client } = await openEditor({ config }));
    }
    const params = { sessionId: session.id, cwd: testHome.workspace, mcpServers: [] };
    const opened = await client.send(reopen === 'a restart' ? 'session/load' : reopen, params) as { sessionId?: string };
    const sessionId = opened.sessionId ?? session.id;
    const prompt = (text: string) => client.send('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });

    await prompt('/undo');
    await prompt('Go on.');
    expect(model.requests().at(-1)!.texts('user').join('\n')).toContain('Precious.');

    await prompt('BLOCKME');
    await prompt('/undo');
    const again = await client.send(reopen === 'a restart' ? 'session/load' : reopen, { ...params, sessionId }) as { sessionId?: string };
    const reopened = again.sessionId ?? sessionId;
    if (reopen !== 'session/fork') model.expectCacheBreak('the undone message is gone');
    model.script(say('Four.'));
    await client.send('session/prompt', { sessionId: reopened, prompt: [{ type: 'text', text: '/undo 2' }] });
    await client.send('session/prompt', { sessionId: reopened, prompt: [{ type: 'text', text: 'Start over.' }] });
    const texts = model.requests().at(-1)!.texts('user').join('\n');
    expect(texts).toContain('Precious.');
    expect(texts).not.toContain('Go on.');
  });
}

test('the advice after a rejection still leads back to the first rejected message after a reload', { timeout: 30_000 }, async ({ openEditor, model, testHome }) => {
  const { client, openSession } = await openEditor();
  const session = await openSession();
  const rejection = httpError(400, { message: HIGH_RISK });
  model.script(say('Noted.'), rejection, rejection);
  await session.prompt('First.');
  await expect(session.prompt('Pasted note.')).rejects.toThrow('Send /undo to go back to before it.');
  await client.send('session/load', { sessionId: session.id, cwd: testHome.workspace, mcpServers: [] });
  await expect(session.prompt('Hello?')).rejects.toThrow('Send /undo 2 to go back to before it.');
});
