// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import { HistoryStateKey } from '@moonshot-ai/app-core/contracts';
import type { ActivityItem } from '../src/chatTurnRendering';
import ActivityRun from '../src/chat/ActivityRun.vue';

vi.mock('@moonshot-ai/app-markdown', async () => {
  const vue = await import('vue');
  return { Markdown: vue.defineComponent({ name: 'Markdown', props: { text: String }, setup: (props) => () => vue.h('div', { class: 'md-stub' }, props.text) }) };
});

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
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

function readItems(count: number): ActivityItem[] {
  return Array.from({ length: count }, (_, i) => ({
    kind: 'tool',
    sourceIndex: i,
    tool: {
      id: `r-${i}`,
      name: 'Read',
      arg: JSON.stringify({ path: `/repo/src/file-${i}.ts` }),
      status: 'ok',
      output: ['1\texport {};'],
    },
  })) as ActivityItem[];
}

describe('ActivityRun scroll fade', () => {
  it('caps long expanded groups with fade edges and no floating buttons', async () => {
    const history = new Map<string, unknown>([['activity:r-0', true]]);
    app = createApp({ render: () => h(ActivityRun, { items: readItems(18) }) });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.provide(HistoryStateKey, history);
    app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
    app.mount(host);
    await nextTick();

    const inner = host.querySelector<HTMLElement>('.ar-body-inner')!;
    Object.defineProperty(inner, 'scrollHeight', { value: 620, configurable: true });
    Object.defineProperty(inner, 'clientHeight', { value: 288, configurable: true });
    await vi.waitFor(() => {
      expect(inner.classList.contains('scroll-fade-region')).toBe(true);
      expect(inner.dataset.fade).toBe('bottom');
      expect(inner.getAttribute('tabindex')).toBe('0');
    });
    inner.scrollTop = 160;
    inner.dispatchEvent(new Event('scroll'));
    await vi.waitFor(() => expect(inner.dataset.fade).toBe('both'));
    inner.scrollTop = 332;
    inner.dispatchEvent(new Event('scroll'));
    await vi.waitFor(() => expect(inner.dataset.fade).toBe('top'));
    expect(host.querySelector('.t3-jump-latest, .jump-latest')).toBeNull();
  });

  it('overrides the collapsed overflow hidden in the open scoped selector', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const sfc = readFileSync(resolve(here, '../src/chat/ActivityRun.vue'), 'utf8');
    const openBlock = /\.ar-body\.open > \.ar-body-inner \{([^}]*)\}/.exec(sfc)?.[1] ?? '';
    expect(openBlock).toContain('overflow-y: auto;');
  });
});
