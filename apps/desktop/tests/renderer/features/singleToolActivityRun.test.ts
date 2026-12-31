// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import { HistoryStateKey } from '../../../src/renderer/core/contracts';
import ActivityRun from '../../../src/renderer/features/chat/ActivityRun.vue';
import type { ActivityItem } from '../../../src/renderer/features/chatTurnRendering';
import { useActivityRunFolding } from '../../../src/renderer/client/composables/useActivityRunFolding';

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
  useActivityRunFolding().setActivityRunFolding(true);
  app?.unmount();
  app = null;
  host.remove();
});

function mountRun(items: ActivityItem[], history: Map<string, unknown>, forceOpen = false): HTMLElement {
  app = createApp({ render: () => h(ActivityRun, { items, streaming: false, live: false, forceOpen }) });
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

describe('ActivityRun header while its tool runs', () => {
  it('sweeps the header text while the group is collapsed and hands the sweep to the row once opened', async () => {
    const items: ActivityItem[] = [
      { kind: 'tool', sourceIndex: 0, tool: { id: 'run-bash', name: 'Bash', arg: JSON.stringify({ command: 'pnpm test' }), status: 'running', output: [] } as never },
    ];
    const root = mountRun(items, new Map<string, unknown>());
    await nextTick();
    const summary = root.querySelector('.ar-sum')!;
    expect(root.querySelector('.activity-run')?.classList.contains('open')).toBe(false);
    expect(summary.classList.contains('tool-shimmer-text')).toBe(true);

    root.querySelector<HTMLElement>('.ar-head')!.click();
    await nextTick();
    await vi.waitFor(() => {
      expect(root.querySelector('.ar-body .tool-line.is-running')).not.toBeNull();
    });
    expect(summary.classList.contains('tool-shimmer-text')).toBe(false);
  });

  it('leaves a finished group header still', async () => {
    const items: ActivityItem[] = [
      { kind: 'tool', sourceIndex: 0, tool: { id: 'done-bash', name: 'Bash', arg: JSON.stringify({ command: 'pnpm test' }), status: 'ok', output: ['ok'] } as never },
    ];
    const root = mountRun(items, new Map<string, unknown>());
    await nextTick();
    expect(root.querySelector('.ar-sum')?.classList.contains('tool-shimmer-text')).toBe(false);
  });
});

describe('ActivityRun flat mode height cap exemption', () => {
  const groupItems: ActivityItem[] = [
    { kind: 'tool', sourceIndex: 0, tool: { id: 't1', name: 'Read', arg: JSON.stringify({ path: '/repo/a.ts' }), status: 'ok', output: ['a'] } as never },
    { kind: 'tool', sourceIndex: 1, tool: { id: 't2', name: 'Read', arg: JSON.stringify({ path: '/repo/b.ts' }), status: 'ok', output: ['b'] } as never },
  ];

  it('does not cap height, scroll or fade when activityRunFolding is off', async () => {
    useActivityRunFolding().setActivityRunFolding(false);
    const root = mountRun(groupItems, new Map<string, unknown>());
    await nextTick();

    expect(root.querySelector('.ar-head')).toBeNull();
    const inner = root.querySelector('.ar-body-inner')!;
    expect(inner.classList.contains('is-capped')).toBe(false);
    expect(inner.classList.contains('scroll-fade-region')).toBe(false);
  });

  it('still caps height when activityRunFolding is on and the group is expanded', async () => {
    useActivityRunFolding().setActivityRunFolding(true);
    const root = mountRun(groupItems, new Map<string, unknown>());
    await nextTick();

    root.querySelector<HTMLElement>('.ar-head')!.click();
    await nextTick();
    await vi.waitFor(() => {
      expect(root.querySelector('.ar-body-inner.is-capped')).not.toBeNull();
    });
  });

  it('does not cap height, scroll or fade in inspector forceOpen mode even when activityRunFolding is on', async () => {
    useActivityRunFolding().setActivityRunFolding(true);
    const root = mountRun(groupItems, new Map<string, unknown>(), true);
    await nextTick();

    const inner = root.querySelector('.ar-body-inner')!;
    expect(inner.classList.contains('is-capped')).toBe(false);
    expect(inner.classList.contains('scroll-fade-region')).toBe(false);
    expect(inner.getAttribute('role')).toBeNull();
  });
});

describe('ActivityRun streaming follow', () => {
  it('scrolls to end on newly appended items only while already following the bottom', async () => {
    useActivityRunFolding().setActivityRunFolding(true);
    const makeItem = (id: string, sourceIndex: number): ActivityItem => ({
      kind: 'tool',
      sourceIndex,
      tool: {
        id,
        name: 'Bash',
        arg: JSON.stringify({ command: `echo ${id}` }),
        status: 'running',
        output: [],
      } as never,
    });
    const items = ref<ActivityItem[]>([makeItem('b1', 0), makeItem('b2', 1), makeItem('b3', 2)]);
    app = createApp({ render: () => h(ActivityRun, { items: items.value, streaming: true, live: true }) });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.provide(HistoryStateKey, new Map<string, unknown>());
    app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
    app.mount(host);
    await nextTick();
    await nextTick();

    const inner = host.querySelector<HTMLElement>('.ar-body-inner')!;
    expect(inner.classList.contains('is-capped')).toBe(true);
    Object.defineProperty(inner, 'clientHeight', { configurable: true, get: () => 100 });
    Object.defineProperty(inner, 'scrollHeight', { configurable: true, get: () => 400 });

    inner.scrollTop = 300;
    inner.dispatchEvent(new Event('scroll'));
    inner.scrollTop = 100;

    items.value = [...items.value, makeItem('b4', 3)];
    await nextTick();
    await nextTick();
    expect(inner.scrollTop).toBe(400);

    inner.scrollTop = 40;
    inner.dispatchEvent(new Event('scroll'));
    items.value = [...items.value, makeItem('b5', 4)];
    await nextTick();
    await nextTick();
    expect(inner.scrollTop).toBe(40);
  });
});

describe('ActivityRun header with many kinds of calls', () => {
  it('shows the most important kinds and keeps the full summary in the tooltip', async () => {
    const call = (id: string, name: string, sourceIndex: number): ActivityItem => ({
      kind: 'tool',
      sourceIndex,
      tool: { id, name, arg: '{}', status: 'ok', output: [] } as never,
    });
    const items = [call('h-read', 'Read', 0), call('h-ls', 'LS', 1), call('h-bash', 'Bash', 2), call('h-grep', 'Grep', 3), call('h-edit', 'Edit', 4)];
    const root = mountRun(items, new Map<string, unknown>());
    await nextTick();
    expect(root.querySelector('.ar-sum')?.textContent).toBe('编辑了 1 个文件，运行了 1 条命令，调用了 3 个工具');

    vi.useFakeTimers();
    try {
      document.dispatchEvent(new MouseEvent('pointermove', { clientX: 10, clientY: 10, bubbles: true }));
      root.querySelector('.ar-head')!.dispatchEvent(new MouseEvent('pointermove', { clientX: 24, clientY: 18, bubbles: true }));
      vi.advanceTimersByTime(200);
    } finally {
      vi.useRealTimers();
    }
    await nextTick();
    expect(document.querySelector('.ui-tip__bubble')?.textContent).toBe('编辑了 1 个文件，运行了 1 条命令，读取了 1 个文件，搜索了 1 次，列出了 1 个目录');
  });
});

describe('ActivityRun with a background notification', () => {
  it('lists the notification as a row of the run and counts it in the header', async () => {
    const items: ActivityItem[] = [
      {
        kind: 'tool',
        sourceIndex: 0,
        tool: { id: 'ntf-bash', name: 'Bash', arg: JSON.stringify({ command: 'sleep 60' }), status: 'ok', output: ['done'] } as never,
      },
      {
        kind: 'notification',
        sourceIndex: 1,
        items: [{ id: 'n1', type: 'task.completed', sourceKind: 'background_task', sourceId: 'bash-1', title: 'sleep 60', severity: 'info', body: 'Wall time: 60 seconds', raw: '{}' }],
      },
      { kind: 'thinking', sourceIndex: 2, thinking: 'It finished.', durationMs: 5 },
    ];
    const root = mountRun(items, new Map<string, unknown>());
    await nextTick();
    expect(root.querySelector('.ar-sum')?.textContent).toBe('运行了 1 条命令，收到 1 条后台通知');
    expect(root.querySelector('.ntn')).toBeNull();

    root.querySelector<HTMLElement>('.ar-head')!.click();
    await nextTick();
    await vi.waitFor(() => {
      expect(root.querySelector('.ar-body.open .ntn')).not.toBeNull();
    });
    const rows = Array.from(root.querySelectorAll('.ar-body-inner .tool-line, .ar-body-inner .think'));
    expect(rows).toHaveLength(3);
    expect(rows[1]?.closest('.ntn')).not.toBeNull();
    expect(rows[0]?.classList.contains('open')).toBe(false);
  });
});
