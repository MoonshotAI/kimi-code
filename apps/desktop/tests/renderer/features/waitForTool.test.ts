// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import type { ToolCall } from '../../../src/renderer/core/client/types';
import WaitForTool from '../../../src/renderer/features/chat/tool-calls/WaitForTool.vue';

let app: App | null = null;
let host: HTMLDivElement;

function mountWaitFor(output: string[], locale: 'en' | 'zh' = 'zh'): void {
  const tool: ToolCall = {
    id: 'waitfor_1',
    name: 'WaitFor',
    arg: '{}',
    status: 'ok',
    output,
    defaultExpanded: true,
    startedAt: new Date().toISOString(),
  };
  app = createApp({ render: () => h(WaitForTool, { tool }) });
  app.use(createKimiI18n({ locale }));
  app.provide(IconResolverKey, (name) => ({ render: () => h('svg', { 'data-icon': name }) }));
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
});

describe('WaitForTool running tasks list', () => {
  it('renders still-running tasks as a semantic ul/li list with a separate overflow note', async () => {
    mountWaitFor([
      'wait_status: timed_out',
      'waited_ms: 60000',
      'timeout_ms: 60000',
      '',
      '[still_running]',
      'active_background_tasks: 5',
      'task_id: bg_101',
      'description: Build frontend bundle and verify type definitions across workspace packages',
      'status: running',
      '---',
      'task_id: bg_102',
      'description: Watch mode unit test runner',
      'status: running',
      '---',
      'task_id: bg_103',
      'description: Local API mock server',
      'status: running',
      '---',
      'task_id: bg_104',
      'description: TypeScript incremental typechecker',
      'status: running',
      '---',
      'task_id: bg_105',
      'description: CSS token rebuild watcher',
      'status: running',
    ]);
    await nextTick();

    const list = host.querySelector<HTMLUListElement>('dd.wf-list-cell > ul.wf-running-list');
    expect(list).not.toBeNull();
    const items = [...list!.querySelectorAll<HTMLLIElement>(':scope > li')];
    expect(items.map((el) => el.textContent?.trim())).toEqual([
      'Build frontend bundle and verify type definitions across workspace packages',
      'Watch mode unit test runner',
      'Local API mock server',
    ]);
    const more = host.querySelector<HTMLParagraphElement>('dd.wf-list-cell > p.wf-running-more');
    expect(more?.textContent?.trim()).toBe('还有 2 个');
    expect(list!.textContent).not.toContain('还有 2 个');
  });

  it('omits the overflow note when all running tasks are listed', async () => {
    mountWaitFor([
      'wait_status: timed_out',
      'waited_ms: 30000',
      'timeout_ms: 30000',
      '',
      '[still_running]',
      'active_background_tasks: 2',
      'task_id: bg_201',
      'description: Dev server',
      'status: running',
      '---',
      'task_id: bg_202',
      'description: Type checker',
      'status: running',
    ], 'en');
    await nextTick();

    const items = [...host.querySelectorAll('ul.wf-running-list > li')];
    expect(items.map((el) => el.textContent?.trim())).toEqual(['Dev server', 'Type checker']);
    expect(host.querySelector('.wf-running-more')).toBeNull();
  });
});
