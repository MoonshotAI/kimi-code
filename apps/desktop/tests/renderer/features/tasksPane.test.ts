// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, expect, it } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import { panelApiKey } from '../../../src/renderer/client/panel';
import type { TaskItem } from '../../../src/renderer/core/client/types';
import TasksPane from '../../../src/renderer/features/chat/dock/TasksPane.vue';
import TodoCard from '../../../src/renderer/features/chat/dock/TodoCard.vue';

const cssOf = (file: string) =>
  readFileSync(resolve(__dirname, '../../../src/renderer/features/chat/dock', file), 'utf8').match(/<style[^>]*>([\s\S]*?)<\/style>/)?.[1] ?? '';

let app: App | undefined;
let host: HTMLDivElement | undefined;
let style: HTMLStyleElement | undefined;

afterEach(() => {
  app?.unmount();
  app = undefined;
  host?.remove();
  host = undefined;
  style?.remove();
  style = undefined;
});

it('matches the todo list row gap, line height and status icon size without running rows growing taller', async () => {
  style = document.createElement('style');
  style.textContent = `${cssOf('TasksPane.vue')}\n${cssOf('TodoCard.vue')}`;
  document.head.append(style);

  const tasks: TaskItem[] = [
    { id: 'run', kind: 'bash', state: 'run', name: 'Build renderer', timing: '', durationMs: 2000 },
    { id: 'done', kind: 'bash', state: 'done', name: 'Run unit tests', timing: '', durationMs: 800 },
  ];
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () => h('div', [
      h(TasksPane, { tasks }),
      h(TodoCard, { todos: [{ title: 'Ship release', status: 'done' }] }),
    ]),
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.provide(panelApiKey, undefined);
  app.mount(host);
  await nextTick();

  const query = <T extends Element>(selector: string): T => {
    const el = host!.querySelector<T>(selector);
    expect(el, selector).not.toBeNull();
    return el!;
  };

  expect(getComputedStyle(query('.tp-list')).gap).toBe(getComputedStyle(query('.todo-card')).gap);
  expect(getComputedStyle(query('.tp-main')).lineHeight).toBe(getComputedStyle(query('.tc-name')).lineHeight);
  expect(getComputedStyle(query('.tp-row')).paddingTop).not.toBe('4px');
  expect(query('.tp-done').getAttribute('width')).toBe(query('.tc-glyph [data-icon="circle-check"]').getAttribute('width'));
  expect(query('.tp-stop').classList.contains('ui-icon-button--xs')).toBe(true);
});
