// @vitest-environment jsdom
import { createApp, h, nextTick, shallowRef, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import { HistoryStateKey } from '@moonshot-ai/app-core/contracts';
import type { ActivityItem } from '../src/chatTurnRendering';
import ActivityRun from '../src/chat/ActivityRun.vue';

vi.mock('@moonshot-ai/app-markdown', async () => {
  const vue = await import('vue');
  return {
    Markdown: vue.defineComponent({
      name: 'Markdown',
      props: { text: String },
      setup: (props) => () => vue.h('div', { class: 'md-stub' }, props.text),
    }),
  };
});

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  vi.unstubAllGlobals();
});

function mountRun(props: () => Record<string, unknown>, withHistory = false): void {
  app = createApp({ render: () => h(ActivityRun, props()) });
  app.use(createKimiI18n({ locale: 'zh' }));
  app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
  if (withHistory) app.provide(HistoryStateKey, new Map<string, unknown>());
  app.mount(host);
}

describe('ActivityRun single-item groups', () => {
  it('collapses a settled lone thinking block to 思考过程 and opens both layers on one click', async () => {
    const items: ActivityItem[] = [
      {
        kind: 'thinking',
        thinking: '**Checking fork icons**\nLet me search the codebase first.',
        sourceIndex: 0,
      },
    ];
    mountRun(() => ({ items }), true);

    const head = host.querySelector<HTMLButtonElement>('.ar-head')!;
    expect(host.querySelector('.ar-sum')?.textContent?.trim()).toBe('思考过程');
    expect(host.querySelector('.activity-run')?.classList.contains('open')).toBe(false);
    expect(host.querySelector('.think')).toBeNull();

    head.click();
    await nextTick();
    await nextTick();
    expect(host.querySelector('.activity-run')?.classList.contains('open')).toBe(true);
    expect(host.querySelector('.think')?.classList.contains('open')).toBe(true);
    expect(host.querySelector('.think-ic')).not.toBeNull();
    expect(host.querySelector('.think-title')?.textContent).toBe('Checking fork icons');

    host.querySelector<HTMLButtonElement>('.think-head')!.click();
    await nextTick();
    expect(host.querySelector('.activity-run')?.classList.contains('open')).toBe(true);
    expect(host.querySelector('.think')?.classList.contains('open')).toBe(false);

    head.click();
    await nextTick();
    head.click();
    await nextTick();
    expect(host.querySelector('.think')?.classList.contains('open')).toBe(true);
  });

  it('keeps a streaming lone thinking run collapsed and settles it to 思考过程', async () => {
    const live = shallowRef(true);
    const items: ActivityItem[] = [
      { kind: 'thinking', thinking: 'Checking fork icons', sourceIndex: 0, streaming: true },
    ];
    mountRun(() => ({ items, live: live.value, streaming: live.value }));

    expect(host.querySelector('.ar-sum')?.textContent?.trim()).toBe('思考中…');
    expect(host.querySelector('.activity-run')?.classList.contains('open')).toBe(false);

    live.value = false;
    await nextTick();
    expect(host.querySelector('.ar-sum')?.textContent?.trim()).toBe('思考过程');
    expect(host.querySelector('.activity-run')?.classList.contains('open')).toBe(false);
  });

  it('collapses a settled lone tool to its summary and expands the tool body on one click', async () => {
    const items: ActivityItem[] = [
      {
        kind: 'tool',
        sourceIndex: 0,
        tool: {
          id: 'r-0',
          name: 'Read',
          arg: JSON.stringify({ path: '/repo/MEMORY.md' }),
          status: 'ok',
          output: ['1\t# Memory Index'],
        },
      },
    ] as ActivityItem[];
    mountRun(() => ({ items }), true);

    const head = host.querySelector<HTMLButtonElement>('.ar-head')!;
    expect(host.querySelector('.ar-sum')?.textContent?.trim()).toBe('读取了 1 个文件');
    expect(host.querySelector('.activity-run')?.classList.contains('open')).toBe(false);

    head.click();
    await nextTick();
    expect(host.querySelector('.activity-run')?.classList.contains('open')).toBe(true);
    expect(host.querySelector('.tool-line')?.classList.contains('open')).toBe(true);
    expect(host.textContent).toContain('# Memory Index');
  });
});
