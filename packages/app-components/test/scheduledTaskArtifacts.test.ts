// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OpenScheduledTaskKey } from '@moonshot-ai/app-client/contracts';
import type { ChatTurn, ToolCall } from '@moonshot-ai/app-core/client/types';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import ScheduledTaskArtifacts from '../src/chat/ScheduledTaskArtifacts.vue';
import { iconStub } from './helpers/dom';

function tool(overrides: Partial<ToolCall> = {}): ToolCall {
  return {
    id: 'create', name: 'CronCreate', arg: JSON.stringify({ prompt: 'Check the weather.\nSummarize tomorrow’s forecast.' }),
    output: ['id: abcd1234\ncron: 0 9 * * *\nhumanSchedule: Every day at 09:00\nrecurring: true\nnextFireAt: 2026-12-11T09:00:00+08:00'],
    status: 'ok', ...overrides,
  };
}

function turn(overrides: Partial<ChatTurn> = {}): ChatTurn {
  return { id: 'turn', sessionId: 'session-a', role: 'assistant', no: 1, text: '', ...overrides };
}

let app: App | undefined;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host.remove();
});

function mount(turns: ChatTurn[], open?: (sessionId: string, taskId: string) => void, sessionId?: string | null): void {
  app = createApp({ render: () => h(ScheduledTaskArtifacts, { turns, sessionId }) });
  app.use(createKimiI18n({ locale: 'zh' }));
  app.provide(IconResolverKey, iconStub);
  if (open) app.provide(OpenScheduledTaskKey, open);
  app.mount(host);
}

it('opens saved tasks from restored tools and blocks using their source session', async () => {
  const open = vi.fn();
  mount([
    turn({ tools: [tool()] }),
    turn({ id: 'other', sessionId: 'session-b', blocks: [{ kind: 'tool', tool: tool({ arg: JSON.stringify({ prompt: 'Write a daily article.' }) }) }] }),
    turn({ id: 'latest', tools: [tool({ arg: JSON.stringify({ prompt: 'Check the latest weather.\nInclude tomorrow.' }) })] }),
  ], open, 'fallback-session');
  await nextTick();

  const cards = [...host.querySelectorAll('article')];
  expect(cards.map(card => card.getAttribute('aria-label'))).toEqual(['Write a daily article.', 'Check the latest weather.']);
  expect(cards.every(card => card.textContent?.includes('定时任务'))).toBe(true);
  expect(cards.every(card => card.querySelector('button button, [role="button"] button') === null)).toBe(true);
  cards[0]!.querySelector<HTMLElement>('.ui-card')!.click();
  const button = cards[1]!.querySelector('button')!;
  expect(button.textContent?.trim()).toBe('打开');
  expect(button.type).toBe('button');
  expect(button.tabIndex).toBe(0);
  button.focus();
  expect(document.activeElement).toBe(button);
  button.click();
  expect(open.mock.calls).toEqual([['session-b', 'abcd1234'], ['session-a', 'abcd1234']]);
});

it('shows only the new plan when a run deletes and recreates a schedule', async () => {
  const open = vi.fn();
  mount([
    turn({ id: 'original', tools: [tool({ output: ['id: old-task\ncron: 0 8 * * *'] })] }),
    turn({ id: 'deleted', tools: [tool({ name: 'CronDelete', output: ['Deleted cron job old-task.'] })] }),
    turn({ id: 'replacement', tools: [tool()] }),
  ], open);
  await nextTick();
  expect(host.querySelectorAll('article')).toHaveLength(1);
  host.querySelector('button')!.click();
  expect(open).toHaveBeenCalledExactlyOnceWith('session-a', 'abcd1234');
});

it('does not turn prose, nonassistant turns, failed tools, lists or malformed output into task cards', async () => {
  mount([
    turn({ id: 'text', text: tool().output!.join('\n') }),
    turn({ id: 'user', role: 'user', tools: [tool()] }),
    turn({ id: 'invalid', tools: [
      ...(['running', 'error', 'cancelled'] as const).map(status => tool({ id: status, status })),
      ...['CronList', 'CronDelete', 'croncreate', 'mcp__CronCreate'].map(name => tool({ id: name, name })),
      tool({ id: 'malformed', output: ['rejected'] }),
      tool({ id: 'missing-cron', output: ['id: abcd1234'] }),
      tool({ id: 'blank-id', output: ['id:   \ncron: 0 9 * * *'] }),
    ] }),
  ], vi.fn());
  await nextTick();
  expect(host.querySelector('article')).toBeNull();
});

it('keeps a saved task when a deletion belongs to another session or did not succeed', async () => {
  const open = vi.fn();
  mount([
    turn({ tools: [tool()] }),
    turn({ id: 'other-session', sessionId: 'session-b', tools: [tool({ name: 'CronDelete', output: ['Deleted cron job abcd1234.'] })] }),
    turn({ id: 'failed-delete', tools: [tool({ name: 'CronDelete', status: 'error', output: ['Deleted cron job abcd1234.'] })] }),
    turn({ id: 'spoofed-delete', tools: [tool({ name: 'mcp__CronDelete', output: ['Deleted cron job abcd1234.'] })] }),
  ], open);
  await nextTick();
  expect(host.querySelectorAll('article')).toHaveLength(1);
  host.querySelector('button')!.click();
  expect(open).toHaveBeenCalledExactlyOnceWith('session-a', 'abcd1234');
});

it('uses the displayed session for older turns without a source session', async () => {
  const open = vi.fn();
  mount([turn({ sessionId: undefined, tools: [tool()] })], open, 'displayed-session');
  await nextTick();
  host.querySelector('button')!.click();
  expect(open).toHaveBeenCalledExactlyOnceWith('displayed-session', 'abcd1234');
});

it.each(['source', 'opener'] as const)('keeps a task card disabled when its %s is unavailable', async (missing) => {
  const open = vi.fn();
  mount([turn({ sessionId: missing === 'source' ? undefined : 'session-a', tools: [tool()] })], missing === 'opener' ? undefined : open);
  await nextTick();
  expect(host.querySelector('article')?.textContent).toContain('Check the weather.');
  const button = host.querySelector('button')!;
  expect(button.disabled).toBe(true);
  host.querySelector<HTMLElement>('.ui-card')!.click();
  button.click();
  expect(open).not.toHaveBeenCalled();
});
