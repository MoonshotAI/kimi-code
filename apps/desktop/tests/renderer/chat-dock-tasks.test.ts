// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { computed, createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';

const cancelTask = vi.fn();

vi.mock('@moonshot-ai/app-client/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-client/client')>();
  return {
    ...actual,
    useKimiWebClient: () => ({
      goal: ref(null),
      activeSessionId: ref(undefined),
      activeSessionWorktree: ref(undefined),
      planMode: ref(false),
      planArmed: ref(false),
      status: ref({ cwd: '/workspace' }),
      controlGoal: vi.fn(),
      togglePlanMode: vi.fn(),
    }),
  };
});

vi.mock('@moonshot-ai/app-client/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-client/composables')>();
  return {
    ...actual,
    useConfirmDialog: () => ({ confirm: vi.fn(), isConfirmOpen: ref(false) }),
    useAppDialogs: () => ({ anyOverlayOpen: ref(false) }),
    useTaskActions: () => ({ ...actual.useTaskActions(), cancelTask }),
  };
});

vi.mock('@moonshot-ai/app-core/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-core/composables')>();
  return { ...actual, useAppearance: () => ({ fontScale: ref('medium') }) };
});

vi.mock('@moonshot-ai/app-components', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-components')>();
  return { ...actual, Composer: { render: () => null } };
});

vi.mock('@moonshot-ai/app-markdown', () => ({ Markdown: { render: () => null } }));

import { panelApiKey } from '@moonshot-ai/app-client/panel';
import type { TaskItem } from '@moonshot-ai/app-core/client/types';
import ChatDock from '../../src/renderer/components/chat/ChatDock.vue';

let app: App | undefined;
let host: HTMLDivElement;

beforeEach(() => {
  cancelTask.mockClear();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host.remove();
});

it('keeps the stopped task in the list while the other task and running count stay current, and drops the count once every task ended', async () => {
  const tasks = ref<TaskItem[]>([
    { id: 'build', name: 'Release build', kind: 'bash', state: 'run', timing: '', meta: 'build command' },
    { id: 'watch', name: 'Watch logs', kind: 'bash', state: 'run', timing: '', meta: 'watch command' },
  ]);
  const running = computed(() => tasks.value.filter(task => task.state === 'run').length);
  const panel = ref<'bash' | null>(null);
  app = createApp({
    render: () => h(ChatDock, {
      dockPanel: panel.value,
      bashTasks: tasks.value,
      subagentTasks: [],
      bashRunning: running.value,
      subagentRunning: 0,
      todoDoneCount: 0,
      hasDockWork: true,
      todos: [],
      'onToggle-dock-panel': () => { panel.value = panel.value === null ? 'bash' : null; },
    }),
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, name => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.provide(panelApiKey, undefined);
  app.mount(host);
  await nextTick();

  const pill = host.querySelector<HTMLButtonElement>('button[aria-label="Bash 2 running"]')!;
  expect(pill).not.toBeNull();
  expect(pill.textContent).toMatch(/Bash\s*2/);
  pill.click();
  await nextTick();
  const row = (name: string) => {
    const open = host.querySelector(`button[aria-label="${name}"]`);
    expect(open, `task ${name} stays in the list`).not.toBeNull();
    return open!.parentElement!;
  };
  expect(row('Release build').querySelector('[role="img"][aria-label="running"]')).not.toBeNull();
  expect(row('Watch logs').querySelector('[role="img"][aria-label="running"]')).not.toBeNull();
  row('Watch logs').querySelector<HTMLButtonElement>('button[aria-label="stop"]')!.click();
  expect(cancelTask).toHaveBeenCalledExactlyOnceWith('watch');

  tasks.value = tasks.value.map(task => task.id === 'watch' ? { ...task, state: 'cancelled' } : task);
  await nextTick();
  expect(row('Watch logs').querySelector('[role="img"][aria-label="Stopped"]')).not.toBeNull();
  expect(row('Watch logs').querySelector('button[aria-label="stop"]')).toBeNull();
  expect(row('Release build').querySelector('[role="img"][aria-label="running"]')).not.toBeNull();
  expect(row('Release build').querySelector('button[aria-label="stop"]')).not.toBeNull();
  const updatedPill = host.querySelector('button[aria-label="Bash 1 running"]');
  expect(updatedPill).not.toBeNull();
  expect(updatedPill!.textContent).toMatch(/Bash\s*1/);
  expect(host.querySelector('button[aria-label="Bash 2 running"]')).toBeNull();

  tasks.value = tasks.value.map(task => task.id === 'build' ? { ...task, state: 'done' } : task);
  await nextTick();
  expect(row('Release build').querySelector('[role="img"][aria-label="Done"]')).not.toBeNull();
  expect(row('Release build').querySelector('button[aria-label="stop"]')).toBeNull();
  const idlePill = host.querySelector('button[aria-label="Bash"]');
  expect(idlePill).not.toBeNull();
  expect(idlePill!.textContent?.trim()).toBe('Bash');
  expect(host.querySelector('button[aria-label^="Bash "]')).toBeNull();
});

it('gives the Bash and todo panels the same gap below the header as between list rows', async () => {
  const readCss = (file: string) => readFileSync(resolve(__dirname, file), 'utf8').match(/<style[^>]*>([\s\S]*?)<\/style>/)?.[1] ?? '';
  const style = document.createElement('style');
  style.textContent = [
    readCss('../../src/renderer/components/chat/ChatDock.vue'),
    readCss('../../../../packages/app-components/src/chat/dock/TasksPane.vue'),
    readCss('../../../../packages/app-components/src/chat/dock/TodoCard.vue'),
  ].join('\n');
  document.head.append(style);
  try {
    const panel = ref<'bash' | 'todos'>('bash');
    app = createApp({
      render: () => h(ChatDock, {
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
      }),
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(IconResolverKey, name => ({ render: () => h('svg', { 'data-icon': name }) }));
    app.provide(panelApiKey, undefined);
    app.mount(host);
    await nextTick();

    const gapBelowHeader = (name: 'bash' | 'todos', listSelector: string) => {
      const body = host.querySelector(`.panel-${name} .dock-work-body`)!;
      const list = host.querySelector(`.panel-${name} ${listSelector}`)!;
      return { headerGap: getComputedStyle(body).marginTop, rowGap: getComputedStyle(list).gap };
    };
    const bashGaps = gapBelowHeader('bash', '.tp-list');
    panel.value = 'todos';
    await nextTick();
    const todoGaps = gapBelowHeader('todos', '.todo-card');

    expect(bashGaps.headerGap).toBe('var(--space-3)');
    expect(bashGaps.headerGap).toBe(bashGaps.rowGap);
    expect(todoGaps).toEqual(bashGaps);
  } finally {
    style.remove();
  }
});
