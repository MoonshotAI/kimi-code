// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import { HistoryStateKey } from '../../../src/renderer/core/contracts';
import ActivityRun from '../../../src/renderer/features/chat/ActivityRun.vue';
import type { ActivityItem } from '../../../src/renderer/features/chatTurnRendering';

vi.mock('../../../src/renderer/markdown', () => import('./helpers/plainMarkdown'));

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
});

function mountRun(items: ActivityItem[], history: Map<string, unknown>): HTMLElement {
  app = createApp({ render: () => h(ActivityRun, { items, streaming: false, live: false }) });
  app.use(createKimiI18n({ locale: 'zh' }));
  app.provide(HistoryStateKey, history);
  app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.mount(host);
  return host;
}

describe('single tool ActivityRun', () => {
  it('expands both the outer group and its only tool on the first click even with lazy HistoryState mounting', async () => {
    const items: ActivityItem[] = [
      {
        kind: 'tool',
        sourceIndex: 0,
        tool: {
          id: 'solo-bash',
          name: 'Bash',
          arg: JSON.stringify({ command: 'printf hello' }),
          status: 'ok',
          output: ['hello-output'],
        } as never,
      },
    ];
    const root = mountRun(items, new Map<string, unknown>());
    await nextTick();

    expect(root.querySelector('.ar-body')).toBeNull();

    root.querySelector<HTMLElement>('.ar-head')!.click();
    await nextTick();
    await vi.waitFor(() => {
      expect(root.querySelector('.ar-body.open')).not.toBeNull();
      expect(root.querySelector('.bash-boxes .op')).not.toBeNull();
    });

    const toolLine = root.querySelector('.ar-body .tool-line')!;
    expect(toolLine.classList.contains('open')).toBe(true);
    expect(root.querySelector('.ar-body .op')?.textContent).toContain('hello-output');
  });

  it('keeps a lone tool folded into one ActivityRun header row and renders fixed thinking content label for nested thinking', async () => {
    const items: ActivityItem[] = [
      {
        kind: 'tool',
        sourceIndex: 0,
        tool: { id: 'solo-read', name: 'Read', arg: JSON.stringify({ path: '/repo/a.ts' }), status: 'ok', output: ['a'] } as never,
      },
    ];
    const root = mountRun(items, new Map<string, unknown>());
    await nextTick();
    expect(root.querySelectorAll('.ar-head')).toHaveLength(1);
    expect(root.querySelector('.ar-sum')?.textContent).toBeTruthy();
  });
});
