// @vitest-environment jsdom
import { createApp, h, nextTick, type App, type Component } from 'vue';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import { resetKimiClientDeps, setKimiClientDeps } from '@moonshot-ai/app-client/client';
import type { TodoView, ToolCall } from '@moonshot-ai/app-core/client/types';
import StatusGlyph, { type StatusGlyphStatus } from '../src/chat/StatusGlyph.vue';
import TodoCard from '../src/chat/dock/TodoCard.vue';
import TodoTool from '../src/chat/tool-calls/TodoTool.vue';

let app: App | null = null;
let host: HTMLDivElement;

function mount(component: Component, props: Record<string, unknown>): void {
  const i18n = createKimiI18n({ locale: 'en' });
  setKimiClientDeps({
    t: (key: string, params?: Record<string, unknown>) =>
      params === undefined ? i18n.global.t(key) : i18n.global.t(key, params),
  } as never);
  app = createApp({ setup: () => () => h(component, props) });
  app.use(i18n);
  app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.mount(host);
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  resetKimiClientDeps();
});

describe('todo in-progress static glyph', () => {
  it('renders inline TodoList in_progress as a static current dot without a spinner', async () => {
    const tool: ToolCall = {
      id: 'call_todo_1',
      name: 'TodoList',
      arg: JSON.stringify({
        todos: [
          { title: 'Locate files', status: 'done' },
          { title: 'Check protocol', status: 'in_progress' },
          { title: 'Summarize', status: 'pending' },
        ],
      }),
      status: 'ok',
      defaultExpanded: true,
    };
    mount(TodoTool, { tool });
    await nextTick();

    expect(host.querySelector('.todo-row.s-done [data-icon="circle-check-filled"]')).not.toBeNull();
    expect(host.querySelector('.todo-row.s-in_progress .status-glyph.s-current svg.sg-current')).not.toBeNull();
    expect(host.querySelector('.todo-row.s-pending [data-icon="circle-empty"]')).not.toBeNull();
    expect(host.querySelectorAll('.ui-spinner')).toHaveLength(0);
  });

  it('renders a completed inline TodoList with every item checked and no spinner', async () => {
    const tool: ToolCall = {
      id: 'call_todo_done',
      name: 'TodoList',
      arg: JSON.stringify({
        todos: [
          { title: 'Locate files', status: 'done' },
          { title: 'Check protocol', status: 'done' },
          { title: 'Summarize', status: 'done' },
        ],
      }),
      status: 'ok',
      defaultExpanded: true,
    };
    mount(TodoTool, { tool });
    await nextTick();

    expect(host.querySelectorAll('.todo-row.s-done [data-icon="circle-check-filled"]')).toHaveLength(3);
    expect(host.querySelectorAll('.ui-spinner')).toHaveLength(0);
  });

  it('uses the same static current dot in the dock todo panel', async () => {
    const todos: TodoView[] = [
      { title: 'Locate files', status: 'done' },
      { title: 'Check protocol', status: 'in_progress' },
      { title: 'Summarize', status: 'pending' },
    ];
    mount(TodoCard, { todos });
    await nextTick();

    expect(host.querySelector('.tc-row.s-done [data-icon="circle-check"]')).not.toBeNull();
    expect(host.querySelector('.tc-row.s-in_progress .status-glyph.s-current svg.sg-current')).not.toBeNull();
    expect(host.querySelectorAll('.ui-spinner')).toHaveLength(0);
  });

  it('keeps the animated spinner for explicit run glyphs', async () => {
    const status: StatusGlyphStatus = 'run';
    mount(StatusGlyph, { status });
    await nextTick();

    expect(host.querySelector('.status-glyph.s-run .ui-spinner')).not.toBeNull();
  });
});
