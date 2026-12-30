// @vitest-environment jsdom
import { createApp, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useFollowScroll } from '../../../src/renderer/features/chat/useFollowScroll';

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
});

function defineBox(el: HTMLElement, clientHeight: number, scrollHeight: number, scrollTop: number): void {
  Object.defineProperty(el, 'clientHeight', { value: clientHeight, configurable: true });
  Object.defineProperty(el, 'scrollHeight', { value: scrollHeight, configurable: true });
  let top = scrollTop;
  Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => { top = v; } });
}

describe('useFollowScroll', () => {
  it('follows the end only while the reader stays at the end, unless forced', async () => {
    const target = ref<HTMLElement | null>(null);
    let api: ReturnType<typeof useFollowScroll> | undefined;
    const probe = document.createElement('div');
    defineBox(probe, 100, 400, 300);

    app = createApp({
      setup() {
        api = useFollowScroll(target);
        return () => null;
      },
    });
    app.mount(host);
    target.value = probe;
    await nextTick();
    probe.dispatchEvent(new Event('scroll'));

    Object.defineProperty(probe, 'scrollHeight', { value: 500, configurable: true });
    api!.followToEnd();
    expect(probe.scrollTop).toBe(500);

    probe.scrollTop = 40;
    probe.dispatchEvent(new Event('scroll'));
    api!.followToEnd();
    expect(probe.scrollTop).toBe(40);
    api!.followToEnd(true);
    expect(probe.scrollTop).toBe(500);
  });

  it('returns to the start and stops following', async () => {
    const target = ref<HTMLElement | null>(null);
    let api: ReturnType<typeof useFollowScroll> | undefined;
    const probe = document.createElement('div');
    defineBox(probe, 100, 400, 300);

    app = createApp({
      setup() {
        api = useFollowScroll(target);
        return () => null;
      },
    });
    app.mount(host);
    target.value = probe;
    await nextTick();

    api!.resetToStart();
    expect(probe.scrollTop).toBe(0);
    api!.followToEnd();
    expect(probe.scrollTop).toBe(0);
  });
});
