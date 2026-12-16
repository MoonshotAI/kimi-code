import { expect, test } from '@playwright/test';

import { EditorSessionUpdates } from './acp';

function commands(name: string) {
  return { sessionUpdate: 'available_commands_update' as const, availableCommands: [{ name, description: name }] };
}

test('keeps the command list of a new session when it arrives before the editor switches sessions', () => {
  const updates = new EditorSessionUpdates();
  updates.record('previous', commands('skill:handoff'));
  updates.record('new', commands('skill:handoff'));
  updates.record('previous', commands('skill:other'));
  expect(updates.forSession('new')).toEqual([commands('skill:handoff')]);
  expect(updates.count).toBe(3);
});

test('does not borrow a command offered only by the previous session', () => {
  const updates = new EditorSessionUpdates();
  updates.record('previous', commands('skill:handoff'));
  expect(updates.forSession('new')).toEqual([]);
  updates.record('new', commands('tasks'));
  expect(updates.forSession('new')).toEqual([commands('tasks')]);
});

test('starts replay with a clean transcript while still counting earlier notifications', () => {
  const updates = new EditorSessionUpdates();
  updates.record('first', commands('skill:original'));
  updates.record('other', commands('tasks'));
  updates.beginReplay('first');
  expect(updates.forSession('first')).toEqual([]);
  updates.record('first', commands('skill:reloaded'));
  expect(updates.forSession('first')).toEqual([commands('skill:reloaded')]);
  expect(updates.forSession('other')).toEqual([commands('tasks')]);
  expect(updates.count).toBe(3);
});
