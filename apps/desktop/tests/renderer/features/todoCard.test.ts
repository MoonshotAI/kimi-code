// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, expect, it } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import type { TodoView } from '../../../src/renderer/core/client/types';
import TodoCard from '../../../src/renderer/features/chat/dock/TodoCard.vue';

let app: App | undefined;
let host: HTMLDivElement;

afterEach(() => {
  app?.unmount();
  host.remove();
});

it('shows each todo in order with its own pending, in-progress or done state', async () => {
  const todos = ref<TodoView[]>([
    { title: 'Build', status: 'done' },
    { title: 'Test', status: 'in_progress' },
    { title: 'Ship', status: 'pending' },
  ]);
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(TodoCard, { todos: todos.value }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, name => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.mount(host);
  await nextTick();

  const rows = [...host.querySelectorAll('.tc-row')];
  expect(rows.map(row => row.textContent)).toEqual(['Build', 'Test', 'Ship']);
  expect(rows[0]!.querySelector('.g-done [data-icon="circle-check"]')).not.toBeNull();
  expect(rows[0]!.querySelector('.ui-spinner')).toBeNull();
  expect(rows[1]!.querySelector('.g-in_progress .ui-spinner')).not.toBeNull();
  expect(rows[1]!.querySelector('[data-icon="circle-check"]')).toBeNull();
  expect(rows[2]!.querySelector('.g-pending')).not.toBeNull();
  expect(rows[2]!.querySelector('.ui-spinner, [data-icon]')).toBeNull();

  todos.value = todos.value.map(todo => ({ ...todo, status: 'done' }));
  await nextTick();
  const completed = [...host.querySelectorAll('.tc-row')];
  expect(completed.map(row => row.textContent)).toEqual(['Build', 'Test', 'Ship']);
  for (const row of completed) {
    expect(row.querySelector('.g-done [data-icon="circle-check"]')).not.toBeNull();
    expect(row.querySelector('.ui-spinner, .g-pending')).toBeNull();
  }
});

