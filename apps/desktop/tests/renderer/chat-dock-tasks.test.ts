// @vitest-environment jsdom
import { computed, h, ref } from 'vue';
import { expect, it } from 'vitest';

import type { TaskItem } from '../../src/renderer/core/client/types';
import ChatDock from '../../src/renderer/components/chat/ChatDock.vue';
import { within } from './features/helpers/dom';
import { settle, useLiveUi } from './support/liveUi';

const ui = useLiveUi({ sessions: [{ id: 's1' }] });

it('keeps the stopped task in the list while the other task and running count stay current, and drops the count once every task ended', async () => {
  await ui.openSession('s1');
  const tasks = ref<TaskItem[]>([
    { id: 'build', name: 'Release build', kind: 'bash', state: 'run', timing: '', meta: 'build command' },
    { id: 'watch', name: 'Watch logs', kind: 'bash', state: 'run', timing: '', meta: 'watch command' },
  ]);
  const running = computed(() => tasks.value.filter(task => task.state === 'run').length);
  const panel = ref<'bash' | null>(null);
  const { screen } = await ui.mount(() => h(ChatDock, {
    dockPanel: panel.value,
    bashTasks: tasks.value,
    subagentTasks: [],
    bashRunning: running.value,
    subagentRunning: 0,
    todoDoneCount: 0,
    hasDockWork: true,
    todos: [],
    'onToggle-dock-panel': () => { panel.value = panel.value === null ? 'bash' : null; },
  }));

  const pill = screen.getByRole('button', { name: 'Bash 2 running' });
  expect(pill.textContent).toMatch(/Bash\s*2/);
  pill.click();
  await settle();
  const row = (name: string) => {
    const line = screen.getByRole('button', { name }).parentElement!;
    expect(line.textContent, 'the task name is written on its row').toContain(name);
    return within(line);
  };
  expect(row('Release build').getByRole('img', { name: 'running' })).toBeTruthy();
  expect(row('Watch logs').getByRole('img', { name: 'running' })).toBeTruthy();
  row('Watch logs').getByRole('button', { name: 'stop' }).click();
  await settle();
  expect(ui.sent('events.stopTask')).toEqual([['s1', 'main', 'watch']]);

  tasks.value = tasks.value.map(task => task.id === 'watch' ? { ...task, state: 'cancelled' } : task);
  await settle();
  expect(row('Watch logs').getByRole('img', { name: 'Stopped' })).toBeTruthy();
  expect(row('Watch logs').queryByRole('button', { name: 'stop' })).toBeNull();
  expect(row('Release build').getByRole('img', { name: 'running' })).toBeTruthy();
  expect(row('Release build').getByRole('button', { name: 'stop' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Bash 1 running' }).textContent).toMatch(/Bash\s*1/);
  expect(screen.queryByRole('button', { name: 'Bash 2 running' })).toBeNull();

  tasks.value = tasks.value.map(task => task.id === 'build' ? { ...task, state: 'done' } : task);
  await settle();
  expect(row('Release build').getByRole('img', { name: 'Done' })).toBeTruthy();
  expect(row('Release build').queryByRole('button', { name: 'stop' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Bash' }).textContent?.trim()).toBe('Bash');
  expect(screen.queryByRole('button', { name: /^Bash / })).toBeNull();
});
