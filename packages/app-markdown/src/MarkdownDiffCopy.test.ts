// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import type * as MarkstreamVue from 'markstream-vue';
import Markdown from './Markdown.vue';

vi.mock('markstream-vue', async (importOriginal) => ({
  ...(await importOriginal<typeof MarkstreamVue>()),
  enableKatex: () => {},
  enableMermaid: () => {},
}));
vi.mock('./lib/markdownWorkers', () => ({ ensureMarkdownWorkers: () => {} }));

const DIFF = '```diff\n+added\n-removed\n```';

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => {} } });
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  Reflect.deleteProperty(navigator, 'clipboard');
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mountDiff(): HTMLButtonElement {
  app = createApp({ render: () => h(Markdown, { text: DIFF }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, (name: string) => ({ render: () => h('i', { 'data-icon': name }) }));
  app.mount(host);
  const button = host.querySelector<HTMLButtonElement>('.diff-copy');
  expect(button).not.toBeNull();
  return button!;
}

function copyIcon(): string | null {
  const icon = host.querySelector<HTMLElement>('.diff-copy [data-icon]');
  return icon?.dataset['icon'] ?? null;
}

describe('diff copy feedback', () => {
  it('keeps the feedback of the second copy when two copies land inside one window', async () => {
    vi.useFakeTimers();
    const button = mountDiff();
    await nextTick();
    expect(copyIcon()).toBe('copy');

    button.click();
    await vi.advanceTimersByTimeAsync(0);
    await nextTick();
    expect(copyIcon()).toBe('check');

    vi.advanceTimersByTime(600);
    button.click();
    await vi.advanceTimersByTimeAsync(0);
    await nextTick();
    expect(copyIcon()).toBe('check');

    // 1400 ms after the first copy: its timer must not clear the second copy's feedback.
    vi.advanceTimersByTime(800);
    await nextTick();
    expect(copyIcon()).toBe('check');

    // 1400 ms after the second copy: the feedback ends.
    vi.advanceTimersByTime(700);
    await nextTick();
    expect(copyIcon()).toBe('copy');
  });

  it('does not leave a pending feedback timer behind after unmount', async () => {
    vi.useFakeTimers();
    const button = mountDiff();
    await nextTick();
    button.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    app?.unmount();
    app = null;
    expect(vi.getTimerCount()).toBe(0);
  });
});
