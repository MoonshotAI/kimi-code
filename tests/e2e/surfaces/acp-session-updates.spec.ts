import { expect } from '@playwright/test';

import { test } from '../probes/acp-editor';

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
