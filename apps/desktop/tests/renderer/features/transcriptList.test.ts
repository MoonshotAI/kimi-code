// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, defineComponent, h, inject, nextTick, onMounted, reactive, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { HistoryStateKey } from '../../../src/renderer/core/contracts';
import { useTranscriptScroll, type TranscriptScroll } from '../../../src/renderer/client/composables';
import TranscriptList from '../../../src/renderer/features/chat/TranscriptList.vue';

const VIEWPORT = 300;
const WIDTH = 600;

type Size = { block: number; inline: number };

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  readonly observed = new Map<Element, Size | null>();
  constructor(readonly callback: ResizeObserverCallback) {
    FakeResizeObserver.instances.push(this);
  }
  observe(el: Element): void { this.observed.set(el, null); }
  unobserve(el: Element): void { this.observed.delete(el); }
  disconnect(): void { this.observed.clear(); }
}

const rowHeights = new Map<string, number>();
let scroller: HTMLElement;
let rawTop = 0;
let app: App | null = null;
let scroll: TranscriptScroll;
const props = reactive<{ scope: string; items: string[]; renderAll: boolean }>({ scope: 's1', items: [], renderAll: false });
const stateMap = new Map<string, unknown>();
const injectedStates = new Map<string, Map<string, unknown>[]>();

function list(): HTMLElement | null {
  return scroller.querySelector<HTMLElement>('.transcript-list');
}

function heightOf(el: Element): number {
  const html = el as HTMLElement;
  if (html.classList.contains('transcript-measure')) return 0;
  if (html.classList.contains('transcript-space')) return parseFloat(html.style.height) || 0;
  const key = html.dataset?.rowKey;
  return key === undefined ? 0 : rowHeights.get(key) ?? 100;
}

function listHeight(): number {
  const root = list();
  if (!root) return 0;
  let total = 0;
  for (const child of root.children) total += heightOf(child);
  return total;
}

function offsetInList(el: Element): number {
  let top = 0;
  for (let node = el.previousElementSibling; node; node = node.previousElementSibling) top += heightOf(node);
  return top;
}

function rect(top: number, height: number): DOMRect {
  return { top, bottom: top + height, left: 0, right: WIDTH, width: WIDTH, height, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
}

function maxTop(): number {
  return Math.max(0, listHeight() - VIEWPORT);
}

function rectOf(el: Element): DOMRect {
  if (el === scroller) return rect(0, VIEWPORT);
  const root = list();
  if (!root || !root.contains(el)) return rect(0, 0);
  if (el === root) return rect(-rawTop, listHeight());
  const child = el.parentElement === root ? el : el.closest<HTMLElement>('[data-row-key]');
  if (!child) return rect(0, 0);
  return rect(-rawTop + offsetInList(child), heightOf(child));
}

function sizeOf(el: Element): Size {
  if (!el.isConnected) return { block: 0, inline: 0 };
  if (el === scroller) return { block: VIEWPORT, inline: WIDTH };
  return { block: heightOf(el), inline: WIDTH };
}

function flushResize(): number {
  let callbacks = 0;
  for (let pass = 0; pass < 6; pass++) {
    for (const observer of FakeResizeObserver.instances) {
      const entries: ResizeObserverEntry[] = [];
      for (const [target, last] of observer.observed) {
        const size = sizeOf(target);
        if (last && last.block === size.block && last.inline === size.inline) continue;
        observer.observed.set(target, size);
        entries.push({
          target,
          borderBoxSize: [{ blockSize: size.block, inlineSize: size.inline }],
          contentBoxSize: [{ blockSize: size.block, inlineSize: size.inline }],
          contentRect: { width: size.inline, height: size.block },
        } as unknown as ResizeObserverEntry);
      }
      if (entries.length) {
        callbacks++;
        observer.callback(entries, observer as unknown as ResizeObserver);
      }
    }
  }
  return callbacks;
}

let frames: FrameRequestCallback[] = [];

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await nextTick();
    flushResize();
    await nextTick();
    const pending = frames;
    frames = [];
    for (const callback of pending) callback(performance.now());
  }
}

function renderedKeys(): string[] {
  return [...scroller.querySelectorAll<HTMLElement>('[data-row-key]')].map(el => el.dataset.rowKey!);
}

function rowEl(key: string): HTMLElement | null {
  return scroller.querySelector<HTMLElement>(`[data-row-key="${key}"]`);
}

function keys(prefix: string, from: number, to: number): string[] {
  return Array.from({ length: to - from }, (_, i) => `${prefix}${from + i}`);
}

async function userScrollTo(top: number): Promise<void> {
  scroll.onInput(new WheelEvent('wheel', { deltaY: top < rawTop ? -100 : 100 }));
  rawTop = Math.max(0, Math.min(top, maxTop()));
  scroll.onScroll();
  await settle();
}

const RowState = defineComponent({
  props: { id: { type: String, required: true } },
  setup(componentProps) {
    const state = inject(HistoryStateKey)!;
    onMounted(() => {
      const seen = injectedStates.get(componentProps.id) ?? [];
      seen.push(state);
      injectedStates.set(componentProps.id, seen);
    });
    return () => h('div', { class: 'body' }, componentProps.id);
  },
});

let selectionListeners = 0;

beforeEach(async () => {
  FakeResizeObserver.instances = [];
  frames = [];
  rawTop = 0;
  rowHeights.clear();
  stateMap.clear();
  injectedStates.clear();
  props.scope = 's1';
  props.items = keys('a', 0, 50);
  props.renderAll = false;
  selectionListeners = 0;
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return rectOf(this);
  });
  const addListener = document.addEventListener.bind(document);
  vi.spyOn(document, 'addEventListener').mockImplementation((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
    if (type === 'selectionchange') selectionListeners++;
    addListener(type, listener, options);
  });
  scroller = document.createElement('div');
  Object.defineProperties(scroller, {
    clientHeight: { configurable: true, get: () => VIEWPORT },
    clientWidth: { configurable: true, get: () => WIDTH },
    offsetWidth: { configurable: true, get: () => WIDTH },
    scrollHeight: { configurable: true, get: () => Math.max(VIEWPORT, listHeight()) },
    scrollTop: { configurable: true, get: () => rawTop, set: (value: number) => { rawTop = Math.max(0, Math.min(value, maxTop())); } },
  });
  document.body.append(scroller);
  app = createApp(defineComponent({
    setup() {
      scroll = useTranscriptScroll({
        sessionId: () => props.scope,
        controller: { reducedMotion: () => true, supportsScrollEnd: false, fontScale: () => 'medium' },
      });
      onMounted(() => scroll.bindScroller(scroller));
      return () => h('div', { class: 'content-wrap' }, [
        h(TranscriptList<string>, {
          key: props.scope,
          scope: props.scope,
          state: stateMap,
          items: props.items,
          itemKey: (item: string) => item,
          estimate: () => 100,
          renderAll: props.renderAll,
        }, { default: ({ item }: { item: string }) => h(RowState, { id: item }) }),
      ]);
    },
  }));
  app.use(createKimiI18n({ locale: 'en' }));
  const mountPoint = document.createElement('div');
  scroller.append(mountPoint);
  app.mount(mountPoint);
  await settle();
});

afterEach(() => {
  app?.unmount();
  app = null;
  scroller.remove();
  vi.restoreAllMocks();
});

describe('TranscriptList', () => {
  it('renders only the rows around the viewport and sizes the placeholder from the model', async () => {
    expect(rawTop).toBe(50 * 100 - VIEWPORT);
    expect(renderedKeys()).toEqual(keys('a', 42, 50));
    const spacer = list()!.querySelector<HTMLElement>('.transcript-space')!;
    expect(spacer.style.height).toBe('4200px');
    expect(scroll.following.value).toBe(true);
  });

  it('keeps rendered rows and the reading position when older rows are prepended', async () => {
    await userScrollTo(4000);
    expect(scroll.following.value).toBe(false);
    const row = rowEl('a41')!;
    const before = row.getBoundingClientRect().top;
    props.items = [...keys('b', 0, 10), ...props.items];
    await settle();
    expect(rowEl('a41')).toBe(row);
    expect(row.getBoundingClientRect().top).toBe(before);
  });

  it('keeps the focused row mounted when it scrolls out of the window', async () => {
    const row = rowEl('a45')!;
    row.focus();
    row.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    await settle();
    await userScrollTo(0);
    expect(renderedKeys()).toContain('a0');
    expect(rowEl('a45')).toBe(row);
  });

  it('keeps the row that owns an open dialog mounted while the dialog has focus outside the row', async () => {
    const row = rowEl('a45')!;
    const button = document.createElement('button');
    const dialog = document.createElement('div');
    dialog.id = 'reply-dialog';
    dialog.setAttribute('role', 'dialog');
    dialog.tabIndex = -1;
    scroller.append(dialog);
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-controls', dialog.id);
    button.setAttribute('aria-expanded', 'true');
    row.append(button);
    dialog.focus();
    await settle();

    await userScrollTo(0);
    expect(rowEl('a45')).toBe(row);

    button.setAttribute('aria-expanded', 'false');
    rowEl('a0')!.focus();
    await settle();
    expect(rowEl('a45')).toBeNull();
  });

  it('renders every row while renderAll is on', async () => {
    props.renderAll = true;
    await settle();
    expect(renderedKeys()).toHaveLength(50);
    expect(list()!.querySelectorAll('.transcript-space')).toHaveLength(0);
    props.renderAll = false;
    await settle();
    expect(renderedKeys().length).toBeLessThan(50);
  });

  it('exposes list semantics and keyboard navigation between rows', async () => {
    const row = rowEl('a45')!;
    expect(list()!.getAttribute('role')).toBe('list');
    expect(row.getAttribute('role')).toBe('listitem');
    expect(row.getAttribute('aria-posinset')).toBe('46');
    expect(row.getAttribute('aria-setsize')).toBe('50');
    row.querySelector<HTMLElement>('.history-previous')!.click();
    await settle();
    expect(document.activeElement).toBe(rowEl('a44'));
    expect(rowEl('a49')!.querySelector('.history-next')).toBeNull();
  });

  it('keeps per-row state across unmount and remount', async () => {
    await userScrollTo(0);
    expect(rowEl('a45')).toBeNull();
    await userScrollTo(maxTop());
    const seen = injectedStates.get('a45')!;
    expect(seen.length).toBe(2);
    expect(seen[1]).toBe(seen[0]);
  });

  describe('while the reader pauses', () => {
    let idle: Map<number, () => void>;

    async function pause(): Promise<void> {
      vi.advanceTimersByTime(300);
      for (let i = 0; i < 60 && idle.size > 0; i++) {
        const pending = [...idle.values()];
        idle.clear();
        for (const callback of pending) callback();
        await settle();
      }
      expect(idle.size).toBe(0);
    }

    beforeEach(() => {
      let id = 0;
      idle = new Map();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      vi.stubGlobal('requestIdleCallback', (callback: () => void) => { idle.set(++id, callback); return id; });
      vi.stubGlobal('cancelIdleCallback', (handle: number) => idle.delete(handle));
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });

    it('mounts nearby rows without moving the reading position', async () => {
      await userScrollTo(4000);
      document.dispatchEvent(new WheelEvent('wheel'));
      const row = rowEl('a41')!;
      const before = row.getBoundingClientRect().top;
      expect(rowEl('a30')).toBeNull();

      await pause();

      expect(rowEl('a30')).not.toBeNull();
      expect(rowEl('a10')).toBeNull();
      expect(rowEl('a41')).toBe(row);
      expect(row.getBoundingClientRect().top).toBe(before);
    });

    it('waits until input stops', async () => {
      document.dispatchEvent(new WheelEvent('wheel'));
      vi.advanceTimersByTime(200);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
      vi.advanceTimersByTime(200);
      expect(idle.size).toBe(0);
      vi.advanceTimersByTime(100);
      expect(idle.size).toBe(1);
    });

    it('unmounts those rows after the reader scrolls far away', async () => {
      document.dispatchEvent(new WheelEvent('wheel'));
      await pause();
      expect(rowEl('a30')).not.toBeNull();

      await userScrollTo(0);

      expect(rowEl('a0')).not.toBeNull();
      expect(rowEl('a30')).toBeNull();
    });
  });

  it('uses one resize observer and one set of document listeners', () => {
    expect(FakeResizeObserver.instances).toHaveLength(1);
    expect(selectionListeners).toBe(1);
  });

  it('coalesces transcript sync requests from one item replacement', async () => {
    const controller = scroll.host.controller.value;
    if (!controller) throw new Error('missing scroll controller');
    const sync = vi.spyOn(controller, 'sync');
    props.items = keys('b', 0, 60);
    await settle();
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it('keeps the conversation height in layout while scrolling back replaces the placeholder', async () => {
    const root = list()!;
    const placeholder = root.querySelector<HTMLElement>('.transcript-space')!;
    const layouts: { floor: string; placeholderMounted: boolean }[] = [];
    Object.defineProperty(root, 'offsetHeight', {
      configurable: true,
      get: () => {
        layouts.push({ floor: root.style.minHeight, placeholderMounted: placeholder.isConnected });
        return listHeight();
      },
    });
    scroll.onInput(new WheelEvent('wheel', { deltaY: -100 }));
    rawTop = Math.max(0, rawTop - 1500);
    scroll.onScroll();
    await nextTick();
    expect(placeholder.isConnected).toBe(false);
    expect(layouts[0]).toEqual({ floor: '5000px', placeholderMounted: true });
  });

  it('measures newly mounted rows into the model before the resize observer reports them', async () => {
    for (const key of props.items) rowHeights.set(key, 400);
    await settle();
    const measured = new Set(renderedKeys());
    scroll.onInput(new WheelEvent('wheel', { deltaY: -100 }));
    rawTop = Math.max(0, rawTop - 3600);
    scroll.onScroll();
    await nextTick();
    await nextTick();
    const model = scroll.host.model;
    const fresh = renderedKeys().filter(key => !measured.has(key) && Number(key.slice(1)) < 42);
    expect(fresh.length).toBeGreaterThan(0);
    for (const key of fresh) expect(model.height(model.indexOf(key)!)).toBe(400);
  });

  it('skips zero-height rows when measuring newly mounted rows', async () => {
    const measured = new Set(renderedKeys());
    const model = scroll.host.model;
    const before = new Map(props.items.map(key => [key, model.height(model.indexOf(key)!)]));
    for (const key of props.items) rowHeights.set(key, 0);
    scroll.onInput(new WheelEvent('wheel', { deltaY: -100 }));
    rawTop = Math.max(0, rawTop - 1500);
    scroll.onScroll();
    await nextTick();
    await nextTick();
    const fresh = renderedKeys().filter(key => !measured.has(key));
    expect(fresh.length).toBeGreaterThan(0);
    for (const key of fresh) expect(model.height(model.indexOf(key)!)).toBe(before.get(key));
  });
});

describe('useTranscriptScroll', () => {
  it('shows the jump pill once the user scrolls far from the bottom', async () => {
    expect(scroll.showJump.value).toBe(false);
    await userScrollTo(1000);
    expect(scroll.following.value).toBe(false);
    expect(scroll.showJump.value).toBe(true);
    scroll.follow();
    await settle();
    expect(scroll.following.value).toBe(true);
    expect(rawTop).toBe(maxTop());
  });

  it('resumes following when the user scrolls down to within 80px of the bottom', async () => {
    await userScrollTo(1000);
    expect(scroll.following.value).toBe(false);
    await userScrollTo(maxTop() - 60);
    expect(scroll.following.value).toBe(true);
  });

  it('restores each session position on the first frame after switching back', async () => {
    await userScrollTo(2000);
    const anchor = renderedKeys().find(key => rowEl(key)!.getBoundingClientRect().bottom > 0)!;
    const before = rowEl(anchor)!.getBoundingClientRect().top;
    props.scope = 's2';
    props.items = keys('c', 0, 20);
    await settle();
    expect(scroll.following.value).toBe(true);
    expect(rawTop).toBe(maxTop());
    props.scope = 's1';
    props.items = keys('a', 0, 50);
    await nextTick();
    expect(rowEl(anchor)).not.toBeNull();
    expect(flushResize()).toBeGreaterThan(0);
    expect(rowEl(anchor)!.getBoundingClientRect().top).toBe(before);
    expect(scroll.following.value).toBe(false);
  });

  it('publishes state changed inside a resize callback on the next frame', async () => {
    await userScrollTo(2000);
    const top = renderedKeys().find(key => rowEl(key)!.getBoundingClientRect().bottom > 0)!;
    const before = scroll.activeRowKey.value;
    expect(before).not.toBe(top);
    rowHeights.set(top, 1000);
    flushResize();
    expect(scroll.activeRowKey.value).toBe(before);
    await settle();
    expect(scroll.activeRowKey.value).toBe(top);
  });
});

describe('focus ring suppression on non-interactive containers', () => {
  it('suppresses focus rings on programmatic transcript rows and scrollable font previews', () => {
    const row = rowEl('a45')!;
    expect(row.getAttribute('tabindex')).toBe('-1');
    const here = dirname(fileURLToPath(import.meta.url));
    const transcriptSfc = readFileSync(resolve(here, '../../../src/renderer/features/chat/TranscriptList.vue'), 'utf8');
    const transcriptCss = Array.from(transcriptSfc.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g), (match) => match[1]).join('\n');
    expect(transcriptCss).toMatch(/\.history-row:focus,\s*\.history-row:focus-visible\s*\{\s*outline:\s*none;\s*\}/);
    expect(transcriptCss).not.toMatch(/\.history-row:focus-visible\s*\{[^}]*box-shadow/);

    const previewSfc = readFileSync(resolve(here, '../../../src/renderer/features/settings/FontSettingsPreview.vue'), 'utf8');
    const previewCss = Array.from(previewSfc.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g), (match) => match[1]).join('\n');
    expect(previewCss).toMatch(/\.font-preview:focus,\s*\.font-preview:focus-visible\s*\{\s*outline:\s*none;\s*\}/);
    expect(previewCss).not.toMatch(/\.font-preview:focus-visible\s*\{[^}]*box-shadow/);
  });
});
