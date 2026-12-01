// @vitest-environment jsdom
import { createApp, h, nextTick, reactive, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OverflowTooltip from '../src/components/ui/OverflowTooltip.vue';

const LONG_PROVIDER = 'openai-compatible-extra-long-provider-name-chat-completions';

let app: App | undefined;
let host: HTMLDivElement;
let props: { text: string };
let observerCallbacks: Array<() => void>;
let disconnects: number;

function mountTooltip(text = LONG_PROVIDER): void {
  props = reactive({ text });
  app = createApp({
    render: () => h(OverflowTooltip, { text: props.text, class: 'mqm-solo-name', 'data-provider': props.text }, () => props.text),
  });
  app.mount(host);
}

function textEl(): HTMLElement {
  return host.querySelector<HTMLElement>('[data-provider]')!;
}

function setWidths(el: HTMLElement, scrollWidth: number, clientWidth: number): void {
  Object.defineProperties(el, {
    scrollWidth: { configurable: true, value: scrollWidth },
    clientWidth: { configurable: true, value: clientWidth },
  });
}

function hover(el: HTMLElement, x: number): void {
  document.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: x - 10, clientY: 10 }));
  el.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: x, clientY: 18 }));
}

function leave(el: HTMLElement): void {
  el.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: null }));
}

async function settle(ms = 200): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await nextTick();
  await nextTick();
}

beforeEach(() => {
  vi.useFakeTimers();
  observerCallbacks = [];
  disconnects = 0;
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: () => void) { observerCallbacks.push(cb); }
    observe(): void {}
    disconnect(): void { disconnects += 1; }
  });
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('OverflowTooltip', () => {
  it('shows the full text in a tooltip on hover only when the content overflows', async () => {
    mountTooltip();
    await nextTick();
    const el = textEl();
    expect(el.classList.contains('mqm-solo-name')).toBe(true);
    expect(el.getAttribute('title')).toBeNull();
    setWidths(el, 120, 120);
    for (const cb of observerCallbacks) cb();
    await nextTick();

    hover(el, 20);
    await settle();
    expect(document.querySelector('.ui-tip__bubble')).toBeNull();
    leave(el);

    setWidths(el, 320, 120);
    for (const cb of observerCallbacks) cb();
    await nextTick();
    hover(el, 40);
    await settle();
    expect(document.querySelector('.ui-tip__bubble')?.textContent).toBe(LONG_PROVIDER);
  });

  it('re-evaluates overflow when the text changes and stops overflowing', async () => {
    mountTooltip();
    await nextTick();
    const el = textEl();
    setWidths(el, 320, 120);
    for (const cb of observerCallbacks) cb();
    await nextTick();

    hover(el, 20);
    await settle();
    expect(document.querySelector('.ui-tip__bubble')?.textContent).toBe(LONG_PROVIDER);
    leave(el);
    await settle(0);

    setWidths(el, 60, 120);
    props.text = 'moonshot';
    await nextTick();
    await nextTick();
    for (const cb of observerCallbacks) cb();
    await nextTick();

    hover(el, 40);
    await settle();
    expect(document.querySelector('.ui-tip__bubble')).toBeNull();
  });

  it('disconnects its resize observer on unmount and ignores late font readiness', async () => {
    let resolveFonts: (() => void) | undefined;
    const fontsReady = new Promise<void>((resolve) => { resolveFonts = resolve; });
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { ready: fontsReady, addEventListener: vi.fn(), removeEventListener: vi.fn() },
    });
    mountTooltip();
    await nextTick();
    expect(disconnects).toBe(0);
    app?.unmount();
    app = undefined;
    expect(disconnects).toBeGreaterThan(0);
    resolveFonts?.();
    await expect(fontsReady).resolves.toBeUndefined();
  });
});
