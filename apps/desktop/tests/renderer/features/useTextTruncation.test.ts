// @vitest-environment jsdom
import { createApp, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTextTruncation } from '../../../src/renderer/features/chat/useTextTruncation';

let app: App | null = null;

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});

afterEach(() => {
  app?.unmount();
  app = null;
});

describe('useTextTruncation', () => {
  it('flags text only when scrollWidth exceeds clientWidth plus 1', async () => {
    const elRef = ref<HTMLElement | null>(null);
    let state: ReturnType<typeof useTextTruncation> | undefined;
    app = createApp({
      setup() {
        state = useTextTruncation(elRef);
        return () => null;
      },
    });
    app.mount(document.createElement('div'));

    const el = document.createElement('span');
    Object.defineProperty(el, 'clientWidth', { value: 100, configurable: true });
    Object.defineProperty(el, 'scrollWidth', { value: 100, configurable: true });
    elRef.value = el;
    await nextTick();
    state!.refreshTruncation();
    expect(state!.isTruncated.value).toBe(false);

    Object.defineProperty(el, 'scrollWidth', { value: 101, configurable: true });
    state!.refreshTruncation();
    expect(state!.isTruncated.value).toBe(false);

    Object.defineProperty(el, 'scrollWidth', { value: 140, configurable: true });
    state!.refreshTruncation();
    expect(state!.isTruncated.value).toBe(true);
  });
});
