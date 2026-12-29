// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import ThinkingBlock from '../../../src/renderer/features/chat/ThinkingBlock.vue';
import { useScrollFade } from '../../../src/renderer/features/chat/useScrollFade';

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  vi.useFakeTimers();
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

function flushRaf(): void {
  vi.advanceTimersByTime(20);
}

function defineBox(el: HTMLElement, clientHeight: number, scrollHeight: number, scrollTop: number): void {
  Object.defineProperty(el, 'clientHeight', { value: clientHeight, configurable: true });
  Object.defineProperty(el, 'scrollHeight', { value: scrollHeight, configurable: true });
  let top = scrollTop;
  Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => { top = v; } });
}

describe('useScrollFade', () => {
  it('reports scrollable and fades edges according to scroll position', async () => {
    const target = ref<HTMLElement | null>(null);
    const active = ref(true);
    let api: ReturnType<typeof useScrollFade> | undefined;

    const probe = document.createElement('div');
    defineBox(probe, 100, 300, 0);

    app = createApp({
      setup() {
        api = useScrollFade(target, active);
        return () => null;
      },
    });
    app.mount(host);
    target.value = probe;
    await nextTick();
    vi.advanceTimersByTime(20);
    await nextTick();
    expect(api!.scrollable.value).toBe(true);
    expect(api!.fade.value).toBe('bottom');

    defineBox(probe, 100, 300, 100);
    probe.dispatchEvent(new Event('scroll'));
    expect(api!.fade.value).toBe('both');

    defineBox(probe, 100, 300, 200);
    probe.dispatchEvent(new Event('scroll'));
    expect(api!.fade.value).toBe('top');

    defineBox(probe, 100, 100, 0);
    probe.dispatchEvent(new Event('scroll'));
    expect(api!.scrollable.value).toBe(false);
    expect(api!.fade.value).toBe('');
  });

  it('follows the end only when following or forced', async () => {
    const target = ref<HTMLElement | null>(null);
    const active = ref(true);
    let api: ReturnType<typeof useScrollFade> | undefined;
    const probe = document.createElement('div');
    defineBox(probe, 100, 400, 0);

    app = createApp({
      setup() {
        api = useScrollFade(target, active);
        return () => null;
      },
    });
    app.mount(host);
    defineBox(probe, 100, 400, 300);
    target.value = probe;
    await nextTick();
    vi.advanceTimersByTime(20);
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
});

describe('ThinkingBlock overflow keyboard access', () => {
  it('adds tabindex and region role only when content overflows', async () => {
    app = createApp({
      render: () => h(ThinkingBlock, { text: 'a\n'.repeat(50) }),
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);
    await nextTick();
    const inner = host.querySelector<HTMLElement>('.think-body-inner')!;
    defineBox(inner, 200, 600, 0);
    host.querySelector<HTMLButtonElement>('.think-head')!.click();
    await nextTick();
    expect(inner.classList.contains('can-scroll')).toBe(false);
    vi.advanceTimersByTime(200);
    await nextTick();
    flushRaf();
    expect(inner.classList.contains('can-scroll')).toBe(true);
    await nextTick();
    inner.dispatchEvent(new Event('scroll'));
    await nextTick();
    expect(inner.getAttribute('tabindex')).toBe('0');
    expect(inner.getAttribute('role')).toBe('region');
    expect(inner.getAttribute('data-fade')).toBe('bottom');
  });
});
