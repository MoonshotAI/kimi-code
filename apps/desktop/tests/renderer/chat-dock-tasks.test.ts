// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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

it('gives the Bash and todo panels the same gap below the header as between list rows', async () => {
  const readCss = (file: string) => readFileSync(resolve(__dirname, file), 'utf8').match(/<style[^>]*>([\s\S]*?)<\/style>/)?.[1] ?? '';
  const style = document.createElement('style');
  style.textContent = [
    readCss('../../src/renderer/components/chat/ChatDock.vue'),
    readCss('../../src/renderer/features/chat/dock/TasksPane.vue'),
    readCss('../../src/renderer/features/chat/dock/TodoCard.vue'),
  ].join('\n');
  document.head.append(style);
  try {
    const panel = ref<'bash' | 'todos'>('bash');
    const { host } = await ui.mount(() => h(ChatDock, {
      dockPanel: panel.value,
      bashTasks: [
        { id: 'build', name: 'Release build', kind: 'bash', state: 'run', timing: '' },
        { id: 'watch', name: 'Watch logs', kind: 'bash', state: 'done', timing: '' },
      ],
      subagentTasks: [],
      bashRunning: 1,
      subagentRunning: 0,
      todoDoneCount: 1,
      hasDockWork: true,
      todos: [{ title: 'Build', status: 'done' }, { title: 'Ship', status: 'pending' }],
    }));

    const gapBelowHeader = (name: 'bash' | 'todos', listSelector: string) => {
      const body = host.querySelector(`.panel-${name} .dock-work-body`)!;
      const list = host.querySelector(`.panel-${name} ${listSelector}`)!;
      return { headerGap: getComputedStyle(body).marginTop, rowGap: getComputedStyle(list).gap };
    };
    const bashGaps = gapBelowHeader('bash', '.tp-list');
    panel.value = 'todos';
    await settle();
    const todoGaps = gapBelowHeader('todos', '.todo-card');

    expect(bashGaps.headerGap).toBe('var(--space-3)');
    expect(bashGaps.headerGap).toBe(bashGaps.rowGap);
    expect(todoGaps).toEqual(bashGaps);
  } finally {
    style.remove();
  }
});
