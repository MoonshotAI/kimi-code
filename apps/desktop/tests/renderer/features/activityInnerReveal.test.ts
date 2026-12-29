// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import { HistoryStateKey, PinScrollKey } from '../../../src/renderer/core/contracts';
import ActivityRun from '../../../src/renderer/features/chat/ActivityRun.vue';
import type { ActivityItem } from '../../../src/renderer/features/chatTurnRendering';
import { useActivityRunFolding } from '../../../src/renderer/client/composables/useActivityRunFolding';
import {
  animateInnerScroll,
  computeInnerRevealBottomGap,
  computeInnerRevealScrollTop,
  easeInOutStandard,
} from '../../../src/renderer/features/chat/activityInnerReveal';

vi.mock('../../../src/renderer/markdown', () => import('./helpers/plainMarkdown'));

function rectOf(top: number, height: number, left = 0, width = 800): DOMRect {
  return { top, bottom: top + height, left, right: left + width, width, height, x: left, y: top, toJSON: () => ({}) } as DOMRect;
}

describe('computeInnerRevealScrollTop', () => {
  it('keeps scroll position when the expanded row is already fully visible', () => {
    expect(computeInnerRevealScrollTop({
      headContentTop: 250,
      rowHeight: 100,
      viewHeight: 288,
      currentScrollTop: 200,
    })).toBe(200);
  });

  it('scrolls minimally to bring a bottom-edge expansion into view without pushing its head above the top gap', () => {
    const currentScrollTop = 200;
    const viewHeight = 288;
    const target = computeInnerRevealScrollTop({
      headContentTop: 420,
      rowHeight: 200,
      viewHeight,
      currentScrollTop,
    });
    expect(target).toBe(356);
    expect(420 - target).toBeGreaterThanOrEqual(12);
    expect(420 + 200 - (target + viewHeight)).toBeLessThanOrEqual(-24);
  });

  it('aligns the head near the top gap when the expanded panel is taller than the viewport', () => {
    expect(computeInnerRevealScrollTop({
      headContentTop: 420,
      rowHeight: 500,
      viewHeight: 288,
      currentScrollTop: 200,
    })).toBe(408);
  });

  it('uses group fade clearance when no bottom dock intrudes, and dock veil clearance when dock overlaps group bottom', () => {
    const noDockGap = computeInnerRevealBottomGap({ viewHeight: 533, groupFadeHeight: 24, dockVeilTopOffset: 700 });
    expect(533 - noDockGap).toBe(533 - 24 - 4);

    const dockGap = computeInnerRevealBottomGap({ viewHeight: 608, groupFadeHeight: 24, dockVeilTopOffset: 514 });
    expect(608 - dockGap).toBe(514 - 4);

    const partialDockGap = computeInnerRevealBottomGap({ viewHeight: 608, groupFadeHeight: 24, dockVeilTopOffset: 596 });
    expect(608 - partialDockGap).toBe(608 - 24 - 4);
  });

  it('clamps scroll target to non-negative and leaves scroll alone for zero-height viewport', () => {
    expect(computeInnerRevealScrollTop({
      headContentTop: 5,
      rowHeight: 600,
      viewHeight: 288,
      currentScrollTop: 0,
    })).toBe(0);
    expect(computeInnerRevealScrollTop({
      headContentTop: 400,
      rowHeight: 200,
      viewHeight: 0,
      currentScrollTop: 120,
    })).toBe(120);
  });
});

describe('easeInOutStandard', () => {
  it('hits endpoints and eases in and out monotonically', () => {
    expect(easeInOutStandard(0)).toBe(0);
    expect(easeInOutStandard(1)).toBe(1);
    expect(easeInOutStandard(-0.2)).toBe(0);
    expect(easeInOutStandard(1.2)).toBe(1);
    expect(easeInOutStandard(0.25)).toBeLessThan(0.25);
    expect(easeInOutStandard(0.75)).toBeGreaterThan(0.75);
    const samples = Array.from({ length: 21 }, (_, i) => easeInOutStandard(i / 20));
    for (let i = 1; i < samples.length; i++) {
      expect(samples[i]!).toBeGreaterThanOrEqual(samples[i - 1]!);
    }
  });
});

describe('animateInnerScroll', () => {
  it('jumps immediately under reduced motion and notifies once', () => {
    const el = document.createElement('div');
    el.scrollTop = 10;
    const onDone = vi.fn();
    const cancel = animateInnerScroll(el, 150, { reducedMotion: true, onDone });
    expect(el.scrollTop).toBe(150);
    expect(onDone).toHaveBeenCalledTimes(1);
    cancel();
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('animates smoothly to the exact target and settles after layout transitions', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      const el = document.createElement('div');
      el.scrollTop = 100;
      const onDone = vi.fn();
      animateInnerScroll(el, 300, {
        durationMs: 160,
        requestFrame: (cb) => setTimeout(cb, 16),
        cancelFrame: (id) => clearTimeout(id),
        onDone,
      });
      vi.advanceTimersByTime(80);
      expect(el.scrollTop).toBeGreaterThan(100);
      expect(el.scrollTop).toBeLessThan(300);
      vi.advanceTimersByTime(200);
      expect(el.scrollTop).toBe(300);
      expect(onDone).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops following immediately when the user wheels inside the container', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      const el = document.createElement('div');
      el.scrollTop = 0;
      const onDone = vi.fn();
      animateInnerScroll(el, 200, {
        durationMs: 160,
        requestFrame: (cb) => setTimeout(cb, 16),
        cancelFrame: (id) => clearTimeout(id),
        onDone,
      });
      vi.advanceTimersByTime(64);
      el.dispatchEvent(new Event('wheel'));
      const stoppedAt = el.scrollTop;
      expect(stoppedAt).toBeGreaterThan(0);
      expect(stoppedAt).toBeLessThan(200);
      el.scrollTop = 30;
      vi.advanceTimersByTime(300);
      expect(el.scrollTop).toBe(30);
      expect(onDone).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('ActivityRun inner scroll reveal on child expand', () => {
  let app: App | null = null;
  let host: HTMLDivElement;
  const naturalBodies = new Map<HTMLElement, number>();

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] });
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => setTimeout(cb, 16));
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    naturalBodies.clear();
    host = document.createElement('div');
    document.body.append(host);
  });

  afterEach(() => {
    useActivityRunFolding().setActivityRunFolding(true);
    app?.unmount();
    app = null;
    host.remove();
    vi.useRealTimers();
  });

  function buildToolItems(count: number): ActivityItem[] {
    return Array.from({ length: count }, (_, i) => ({
      kind: 'tool',
      sourceIndex: i,
      tool: {
        id: `tool-${i}`,
        name: 'Bash',
        arg: JSON.stringify({ command: `echo ${i}` }),
        status: 'ok',
        output: [`line-${i}`],
      } as never,
    }));
  }

  function simulateGroupGeometry(root: HTMLElement, viewHeight = 288): HTMLElement {
    const container = root.querySelector<HTMLElement>('.ar-body-inner')!;
    const containerTop = 100;

    const currentCapHeight = (): number => {
      const extra = parseFloat(container.style.getPropertyValue('--ar-extra') || '0') || 0;
      return viewHeight + extra;
    };
    Object.defineProperty(container, 'clientHeight', {
      get: () => Math.min(currentCapHeight(), container.scrollHeight || currentCapHeight()),
      configurable: true,
    });
    Object.defineProperty(container, 'offsetHeight', {
      get: () => Math.min(currentCapHeight(), container.scrollHeight || currentCapHeight()),
      configurable: true,
    });

    const rows = () => Array.from(container.querySelectorAll<HTMLElement>('.tool-line'));
    const closedStride = 32;

    const rowStartContentTop = (rowIndex: number): number => {
      let y = 6;
      const all = rows();
      for (let j = 0; j < rowIndex && j < all.length; j++) {
        const r = all[j]!;
        y += closedStride;
        if (r.classList.contains('open')) {
          y += naturalBodies.get(r) ?? 180;
        }
      }
      return y;
    };

    Object.defineProperty(container, 'scrollHeight', {
      get: () => {
        const all = rows();
        return rowStartContentTop(all.length);
      },
      configurable: true,
    });

    let top = 200;
    Object.defineProperty(container, 'scrollTop', {
      get: () => top,
      set: (v: number) => {
        const maxScroll = Math.max(0, (container.scrollHeight || 0) - container.clientHeight);
        top = Math.min(maxScroll, Math.max(0, v));
      },
      configurable: true,
    });

    container.getBoundingClientRect = () => rectOf(containerTop, container.clientHeight);

    const patchRects = (): void => {
      rows().forEach((r, index) => {
        const head = r.querySelector<HTMLElement>(':scope > .tl-head')!;
        const startContent = rowStartContentTop(index);
        Object.defineProperty(head, 'offsetHeight', { get: () => 24, configurable: true });
        head.getBoundingClientRect = () => rectOf(containerTop + (startContent - container.scrollTop), 24);
        const body = r.querySelector<HTMLElement>(':scope > .tl-body');
        if (body) {
          const inner = body.firstElementChild as HTMLElement;
          Object.defineProperty(inner, 'scrollHeight', { get: () => naturalBodies.get(r) ?? 180, configurable: true });
          body.getBoundingClientRect = () => {
            const openH = r.classList.contains('open') ? (naturalBodies.get(r) ?? 180) : 0;
            return rectOf(containerTop + (startContent + 24 - container.scrollTop), openH);
          };
        }
      });
    };

    const origScrollDesc = Object.getOwnPropertyDescriptor(container, 'scrollTop')!;
    const origStyleSetProperty = container.style.setProperty.bind(container.style);
    container.style.setProperty = (name: string, value: string, priority?: string): void => {
      origStyleSetProperty(name, value, priority);
      if (name === '--ar-extra') patchRects();
    };
    Object.defineProperty(container, 'scrollTop', {
      get: origScrollDesc.get,
      set: (v: number) => {
        (origScrollDesc.set as (value: number) => void).call(container, v);
        patchRects();
      },
      configurable: true,
    });

    patchRects();
    return container;
  }

  async function mountGroup(items: ActivityItem[], history = new Map<string, unknown>(), forceOpen = false, pinSpy = vi.fn()): Promise<HTMLElement> {
    app = createApp({ render: () => h(ActivityRun, { items, streaming: false, live: false, forceOpen }) });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.provide(HistoryStateKey, history);
    app.provide(PinScrollKey, pinSpy);
    app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
    app.mount(host);
    await nextTick();
    return host;
  }

  async function openGroupOuter(root: HTMLElement, pinSpy = vi.fn()): Promise<HTMLElement> {
    root.querySelector<HTMLElement>('.ar-head')!.click();
    await nextTick();
    vi.advanceTimersByTime(60);
    await nextTick();
    vi.advanceTimersByTime(60);
    await nextTick();
    const container = simulateGroupGeometry(root, 288);
    container.scrollTop = 200;
    pinSpy.mockClear();
    return container;
  }

  it('expands a bottom-edge tool into view inside the group, grows --ar-extra, and pins only the stable group head', async () => {
    const pinSpy = vi.fn();
    const root = await mountGroup(buildToolItems(20), new Map<string, unknown>(), false, pinSpy);
    const container = await openGroupOuter(root, pinSpy);
    const rows = Array.from(container.querySelectorAll<HTMLElement>('.tool-line'));
    const bottomVisibleRow = rows[14]!;
    naturalBodies.set(bottomVisibleRow, 180);

    expect(container.scrollTop).toBe(200);
    const head = bottomVisibleRow.querySelector<HTMLElement>(':scope > .tl-head')!;
    head.click();
    await nextTick();

    expect(bottomVisibleRow.classList.contains('open')).toBe(true);
    expect(container.style.getPropertyValue('--ar-extra')).toBe('186px');

    vi.advanceTimersByTime(320);
    await nextTick();

    const containerRect = container.getBoundingClientRect();
    const headRect = head.getBoundingClientRect();
    expect(headRect.top).toBeGreaterThanOrEqual(containerRect.top + 10);
    const expandedBottom = headRect.bottom + 180;
    expect(expandedBottom).toBeLessThanOrEqual(containerRect.bottom - 20);
    expect(container.scrollTop).toBeGreaterThanOrEqual(200);
    expect(pinSpy.mock.calls.length).toBeGreaterThan(0);
    expect(pinSpy.mock.calls.every(([el]) => el instanceof HTMLElement && el.classList.contains('ar-head'))).toBe(true);
  });

  it('does not scroll inner container when expanding an already visible row, still compensating --ar-extra', async () => {
    const pinSpy = vi.fn();
    const root = await mountGroup(buildToolItems(20), new Map<string, unknown>(), false, pinSpy);
    const container = await openGroupOuter(root, pinSpy);
    const rows = Array.from(container.querySelectorAll<HTMLElement>('.tool-line'));
    const visibleTopRow = rows[8]!;
    naturalBodies.set(visibleTopRow, 120);

    visibleTopRow.querySelector<HTMLElement>(':scope > .tl-head')!.click();
    await nextTick();
    vi.advanceTimersByTime(320);
    await nextTick();

    expect(container.scrollTop).toBe(200);
    expect(container.style.getPropertyValue('--ar-extra')).toBe('126px');
    expect(pinSpy.mock.calls.every(([el]) => el instanceof HTMLElement && el.classList.contains('ar-head'))).toBe(true);
  });

  it('aligns an oversized expanded panel head near the group top and caps per-item extra at 266px', async () => {
    const root = await mountGroup(buildToolItems(20));
    const container = await openGroupOuter(root);
    const rows = Array.from(container.querySelectorAll<HTMLElement>('.tool-line'));
    const targetRow = rows[14]!;
    naturalBodies.set(targetRow, 500);

    const head = targetRow.querySelector<HTMLElement>(':scope > .tl-head')!;
    head.click();
    await nextTick();
    vi.advanceTimersByTime(320);
    await nextTick();

    expect(container.style.getPropertyValue('--ar-extra')).toBe('266px');
    const headTopInView = head.getBoundingClientRect().top - container.getBoundingClientRect().top;
    expect(Math.abs(headTopInView - 12)).toBeLessThanOrEqual(1);
  });

  it('keeps inner scroll position on collapse and preserves outer pinScroll in flat mode', async () => {
    const pinSpy = vi.fn();
    const root = await mountGroup(buildToolItems(20), new Map<string, unknown>(), false, pinSpy);
    const container = await openGroupOuter(root, pinSpy);
    const targetRow = Array.from(container.querySelectorAll<HTMLElement>('.tool-line'))[14]!;
    naturalBodies.set(targetRow, 180);
    const head = targetRow.querySelector<HTMLElement>(':scope > .tl-head')!;

    head.click();
    await nextTick();
    vi.advanceTimersByTime(320);
    await nextTick();

    const settledScroll = container.scrollTop;
    pinSpy.mockClear();
    head.click();
    await nextTick();
    vi.advanceTimersByTime(320);
    expect(container.scrollTop).toBe(settledScroll);

    pinSpy.mockClear();
    useActivityRunFolding().setActivityRunFolding(false);
    await nextTick();
    const flatRow = container.querySelector<HTMLElement>('.tool-line .tl-head')!;
    flatRow.click();
    await nextTick();
    vi.advanceTimersByTime(20);
    await nextTick();
    expect(pinSpy).toHaveBeenCalledTimes(1);
    expect(container.classList.contains('is-capped')).toBe(false);
  });

  it('reveals a nested thinking row expanded from the bottom via inner group reveal without row-head pinScroll', async () => {
    const pinSpy = vi.fn();
    const items: ActivityItem[] = [
      ...buildToolItems(14),
      { kind: 'thinking', sourceIndex: 14, thinking: 'line\n'.repeat(30), startedAt: undefined, durationMs: 100 } as never,
      ...buildToolItems(6).map((item) => ({ ...item, sourceIndex: item.sourceIndex + 20 })),
    ];
    const root = await mountGroup(items, new Map<string, unknown>(), false, pinSpy);
    const container = await openGroupOuter(root, pinSpy);

    const think = container.querySelector<HTMLElement>('.think')!;
    const thinkInner = think.querySelector<HTMLElement>('.think-body-inner')!;
    Object.defineProperty(thinkInner, 'offsetHeight', { get: () => 140, configurable: true });
    Object.defineProperty(thinkInner, 'scrollHeight', { get: () => 140, configurable: true });

    const thinkBody = think.querySelector<HTMLElement>(':scope > .think-body')!;
    thinkBody.getBoundingClientRect = () => rectOf(thinkHead.getBoundingClientRect().bottom, think.classList.contains('open') ? 140 : 0);
    const thinkHead = think.querySelector<HTMLElement>(':scope > .think-head')!;
    Object.defineProperty(thinkHead, 'offsetHeight', { get: () => 24, configurable: true });
    const prevRowHead = think.previousElementSibling?.querySelector(':scope > .tl-head') ?? container.querySelectorAll('.tool-line .tl-head')[13]!;
    thinkHead.getBoundingClientRect = () => {
      const prevRect = (prevRowHead as HTMLElement).getBoundingClientRect();
      const bottomGap = think.previousElementSibling ? 4 : 0;
      return rectOf(prevRect.bottom + bottomGap, 24);
    };

    thinkHead.click();
    await nextTick();
    expect(think.classList.contains('open')).toBe(true);
    vi.advanceTimersByTime(320);
    await nextTick();

    expect(container.scrollTop).toBeGreaterThanOrEqual(200);
    expect(thinkHead.getBoundingClientRect().top).toBeGreaterThanOrEqual(container.getBoundingClientRect().top);
    expect(thinkHead.getBoundingClientRect().bottom + 140).toBeLessThanOrEqual(container.getBoundingClientRect().bottom - 10);
    expect(pinSpy.mock.calls.length).toBeGreaterThan(0);
    expect(pinSpy.mock.calls.every(([el]) => el instanceof HTMLElement && el.classList.contains('ar-head'))).toBe(true);
  });

  it('handles chevron button toggles (.tl-car) with inner reveal as well', async () => {
    const pinSpy = vi.fn();
    const root = await mountGroup(buildToolItems(20), new Map<string, unknown>(), false, pinSpy);
    const container = await openGroupOuter(root, pinSpy);
    const targetRow = Array.from(container.querySelectorAll<HTMLElement>('.tool-line'))[14]!;
    naturalBodies.set(targetRow, 180);
    const car = targetRow.querySelector<HTMLButtonElement>(':scope > .tl-head .tl-car')!;

    car.click();
    await nextTick();
    vi.advanceTimersByTime(320);
    await nextTick();

    expect(targetRow.classList.contains('open')).toBe(true);
    expect(container.scrollTop).toBeGreaterThanOrEqual(200);
    expect(pinSpy.mock.calls.length).toBeGreaterThan(0);
    expect(pinSpy.mock.calls.every(([el]) => el instanceof HTMLElement && el.classList.contains('ar-head'))).toBe(true);
  });
});
