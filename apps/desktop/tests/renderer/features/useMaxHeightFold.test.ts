// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useMaxHeightFold } from '../../../src/renderer/features/chat/useMaxHeightFold';

let app: App | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  app?.unmount();
  app = null;
  host?.remove();
  host = null;
  vi.restoreAllMocks();
});

describe('useMaxHeightFold', () => {
  it('uses 0px when closed and the inner element measured height when open', async () => {
    const open = ref(false);
    const inner = ref<HTMLElement | null>(null);
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      setup() {
        const style = useMaxHeightFold(open, inner);
        return () =>
          h('div', { ref: 'outer', style: style.value }, [
            h('div', { ref: (el) => { inner.value = el as HTMLElement | null; } }, 'content'),
          ]);
      },
    });
    app.mount(host);
    await nextTick();
    const innerEl = host.firstElementChild!.firstElementChild as HTMLElement;
    Object.defineProperty(innerEl, 'offsetHeight', { value: 288, configurable: true });
    inner.value = innerEl;
    await nextTick();

    const outer = host.firstElementChild as HTMLElement;
    expect(outer.style.maxHeight).toBe('0px');

    open.value = true;
    await nextTick();
    expect(outer.style.maxHeight).toBe('288px');

    open.value = false;
    await nextTick();
    expect(outer.style.maxHeight).toBe('0px');
  });
});
