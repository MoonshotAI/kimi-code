// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { HistoryStateKey, PinScrollKey } from '@moonshot-ai/app-core/contracts';
import Markdown from './Markdown.vue';

vi.mock('markstream-vue', async (importOriginal) => ({
  ...(await importOriginal<typeof import('markstream-vue')>()),
  enableKatex: () => {},
  enableMermaid: () => {},
}));
vi.mock('./lib/markdownWorkers', () => ({ ensureMarkdownWorkers: () => {} }));

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  vi.useRealTimers();
});

function mount(render: () => ReturnType<typeof h>, state?: Map<string, unknown>, pin?: (el: HTMLElement, ms?: number) => void): void {
  app?.unmount();
  app = createApp({ render });
  app.use(createKimiI18n({ locale: 'en' }));
  if (state) app.provide(HistoryStateKey, state);
  if (pin) app.provide(PinScrollKey, pin);
  app.mount(host);
}

function codeBlockForms(): string[] {
  return [...host.querySelectorAll('.code-block-container')].map(container =>
    [...(container.querySelector('.code-block-shell-content')?.children ?? [])].map(child => child.className.split(' ').find(name => !name.startsWith('language-')) ?? '').join(','),
  );
}

it('keeps the code block structure when a large answer finishes streaming', async () => {
  vi.useFakeTimers();
  const text = Array.from({ length: 34 }, (_, k) => `Block ${k}\n\n\`\`\`ts\nconst value_${k} = ${k};\n\`\`\``).join('\n\n');
  const streaming = ref(true);
  mount(() => h(Markdown, { text, streaming: streaming.value }));
  await vi.runAllTimersAsync();
  expect(host.querySelectorAll('.code-block-container')).toHaveLength(34);
  const streamed = codeBlockForms();
  streaming.value = false;
  await nextTick();
  await nextTick();
  expect(codeBlockForms()).toEqual(streamed);
  await vi.runAllTimersAsync();
  expect(codeBlockForms()).toEqual(streamed);
});

function deferredResolver() {
  const pending: ((url: string) => void)[] = [];
  return { resolve: () => new Promise<string>(done => pending.push(done)), settle: (url: string) => pending.splice(0).forEach(done => done(url)) };
}

function imageContainer(): HTMLElement {
  return host.querySelector<HTMLElement>('.image-node-container')!;
}

it('reserves a placeholder for unresolved images and reuses the loaded size after remounting', async () => {
  const state = new Map<string, unknown>();
  const text = 'Before\n\n![chart](assets/chart.png)\n\nAfter';
  const first = deferredResolver();
  mount(() => h(Markdown, { text, stateKey: 'body', resolveImage: first.resolve }), state);
  await vi.waitFor(async () => {
    await nextTick();
    expect(imageContainer()?.classList.contains('md-image-pending')).toBe(true);
  });

  const url = 'data:image/png;base64,AAAA';
  first.settle(url);
  await vi.waitFor(async () => {
    await nextTick();
    expect(imageContainer().querySelector('img')?.getAttribute('src')).toBe(url);
  });
  const img = imageContainer().querySelector('img')!;
  Object.defineProperties(img, { complete: { value: true }, naturalWidth: { value: 640 }, naturalHeight: { value: 320 } });
  img.dispatchEvent(new Event('load'));
  await nextTick();
  expect(imageContainer().classList.contains('md-image-sized')).toBe(true);

  const second = deferredResolver();
  mount(() => h(Markdown, { text, stateKey: 'body', resolveImage: second.resolve }), state);
  await vi.waitFor(async () => {
    await nextTick();
    expect(imageContainer()).not.toBeNull();
  });
  expect(imageContainer().querySelector('img')?.getAttribute('src')).not.toBe(url);
  expect(imageContainer().classList.contains('md-image-sized')).toBe(true);
  expect(imageContainer().classList.contains('md-image-pending')).toBe(false);
  expect(imageContainer().style.getPropertyValue('--md-image-ratio')).toBe('640 / 320');
});

it('holds a table in place when the user toggles its width', async () => {
  const pin = vi.fn();
  mount(() => h('div', { class: 'a-msg' }, [h('div', { class: 'msg' }, [h(Markdown, { text: '| A | B |\n| --- | --- |\n| 1 | 2 |' })])]), undefined, pin);
  let toggle: HTMLButtonElement | null = null;
  await vi.waitFor(async () => {
    await nextTick();
    toggle = host.querySelector<HTMLButtonElement>('.md-table-toggle');
    expect(toggle).not.toBeNull();
  });
  toggle!.click();
  expect(pin).toHaveBeenCalledTimes(1);
  expect(pin.mock.calls[0]![0]).toBe(host.querySelector('.table-node-wrapper'));
});

it('keeps manually resized table dimensions after remounting from history state', async () => {
  const state = new Map<string, unknown>();
  const text = '| A | B |\n| --- | --- |\n| 1 | 2 |';
  const renderTable = () => h('div', { class: 'a-msg' }, [h('div', { class: 'msg' }, [h(Markdown, { text, stateKey: 'body' })])]);
  mount(renderTable, state);
  let wrapper: HTMLElement | null = null;
  await vi.waitFor(async () => {
    await nextTick();
    wrapper = host.querySelector<HTMLElement>('.table-node-wrapper');
    expect(host.querySelector<HTMLButtonElement>('.md-table-toggle')).not.toBeNull();
    expect(wrapper).not.toBeNull();
  });

  const setBox = (el: HTMLElement, left: number, width: number) => {
    Object.defineProperty(el, 'clientWidth', { value: width, configurable: true });
    el.getBoundingClientRect = () => ({ x: left, y: 100, left, top: 100, right: left + width, bottom: 460, width, height: 360, toJSON: () => ({}) }) as DOMRect;
  };
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 2000 });
  host.querySelector<HTMLButtonElement>('.md-table-toggle')!.click();
  const first = wrapper!;
  const firstHost = first.parentElement!;
  setBox(firstHost, 200, 1200);
  setBox(first, 300, 847);
  const rightHandle = firstHost.querySelector<HTMLElement>('.md-table-edge-right')!;
  expect(rightHandle).not.toBeNull();
  rightHandle.dispatchEvent(Object.assign(new Event('pointerdown'), { button: 0, clientX: 1147, pointerId: 1 }));
  rightHandle.dispatchEvent(Object.assign(new Event('pointermove'), { clientX: 1070, pointerId: 1 }));
  rightHandle.dispatchEvent(Object.assign(new Event('pointerup'), { clientX: 1070, pointerId: 1 }));
  expect(first.style.width).toBe('770px');
  const firstLeft = first.style.left;

  mount(renderTable, state);
  let restored: HTMLElement | null = null;
  await vi.waitFor(async () => {
    await nextTick();
    restored = host.querySelector<HTMLElement>('.table-node-wrapper');
    expect(restored?.classList.contains('md-table-wide')).toBe(true);
    expect(restored?.classList.contains('is-user-resized')).toBe(true);
  });
  expect(restored!.style.width).toBe('770px');
  expect(restored!.style.left).toBe(firstLeft);
});
