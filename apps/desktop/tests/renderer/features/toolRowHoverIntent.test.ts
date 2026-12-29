// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import ToolDisclosure from '../../../src/renderer/features/chat/tool-calls/ToolDisclosure.vue';
import { provideToolRowHoverIntentGroup } from '../../../src/renderer/features/chat/tool-calls/useToolRowHoverIntent';

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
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
  vi.useRealTimers();
});

function mountRows(): HTMLElement {
  app = createApp({
    setup() {
      provideToolRowHoverIntentGroup();
      return () =>
        h('div', [
          h(ToolDisclosure, { status: 'ok', expandable: true, open: false }, { default: () => 'first' }),
          h(ToolDisclosure, { status: 'ok', expandable: true, open: false }, { default: () => 'second' }),
        ]);
    },
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.mount(host);
  return host;
}

function pointerEnter(el: Element, pointerType = 'mouse'): void {
  const ev = new MouseEvent('pointerenter', { bubbles: false });
  Object.defineProperty(ev, 'pointerType', { value: pointerType });
  el.dispatchEvent(ev);
}

function pointerLeave(el: Element): void {
  const ev = new MouseEvent('pointerleave', { bubbles: false });
  Object.defineProperty(ev, 'pointerType', { value: 'mouse' });
  el.dispatchEvent(ev);
}

describe('tool row hover intent', () => {
  it('stacks the chevron inside the 20px leading slot and removes the trailing chevron', () => {
    const root = mountRows();
    const line = root.querySelector('.tool-line')!;
    expect(line.querySelectorAll('button.tl-car')).toHaveLength(1);
    expect(line.querySelector('.tl-slot button.tl-car')).not.toBeNull();
    expect(line.querySelector('.tl-lead .tl-car')).toBeNull();
  });

  it('activates hover intent after 300ms and releases on pointer leave', async () => {
    const root = mountRows();
    const head = root.querySelector('.tl-head')!;
    pointerEnter(head);
    await vi.advanceTimersByTimeAsync(200);
    expect(root.querySelector('.tool-line')!.hasAttribute('data-hover-intent')).toBe(false);
    await vi.advanceTimersByTimeAsync(110);
    expect(root.querySelector('.tool-line')!.hasAttribute('data-hover-intent')).toBe(true);

    pointerLeave(head);
    await nextTick();
    expect(root.querySelector('.tool-line')!.hasAttribute('data-hover-intent')).toBe(false);
  });

  it('skips the delay when moving to an adjacent row within the skip window and marks data-hover-skip', async () => {
    const root = mountRows();
    const heads = root.querySelectorAll('.tl-head');
    const firstLine = root.querySelectorAll('.tool-line')[0]!;
    const secondLine = root.querySelectorAll('.tool-line')[1]!;

    pointerEnter(heads[0]!);
    await vi.advanceTimersByTimeAsync(310);
    expect(firstLine.hasAttribute('data-hover-intent')).toBe(true);

    pointerEnter(heads[1]!);
    pointerLeave(heads[0]!);
    await nextTick();
    expect(secondLine.hasAttribute('data-hover-intent')).toBe(true);
    expect(secondLine.hasAttribute('data-hover-skip')).toBe(true);
  });

  it('cancels a pending intent when scrolling, pressing, or pressing a key', async () => {
    for (const eventName of ['scroll', 'pointerdown', 'keydown']) {
      const root = mountRows();
      const head = root.querySelector('.tl-head')!;
      pointerEnter(head);
      await vi.advanceTimersByTimeAsync(150);
      window.dispatchEvent(new Event(eventName));
      await vi.advanceTimersByTimeAsync(400);
      expect(root.querySelector('.tool-line')!.hasAttribute('data-hover-intent')).toBe(false);
      app!.unmount();
      app = null;
      host.replaceChildren();
    }
  });

  it('ignores touch pointers', async () => {
    const root = mountRows();
    pointerEnter(root.querySelector('.tl-head')!, 'touch');
    await vi.advanceTimersByTimeAsync(400);
    expect(root.querySelector('.tool-line')!.hasAttribute('data-hover-intent')).toBe(false);
  });
});
