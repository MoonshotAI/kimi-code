// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import { getIcon, type IconName } from '../../../src/renderer/ui/icons/icons';
import BottomSheet from '../../../src/renderer/features/dialogs/BottomSheet.vue';

let app: App | undefined;
let host: HTMLDivElement;
let originalVisualViewport: PropertyDescriptor | undefined;

function mountBottom(minHeight?: number): { open: { value: boolean } } {
  const open = ref(false);
  app = createApp({
    render: () =>
      h(
        BottomSheet,
        {
          modelValue: open.value,
          title: '测试抽屉',
          ...(minHeight !== undefined ? { minHeight } : {}),
          'onUpdate:modelValue': (v: boolean) => {
            open.value = v;
          },
        },
        { default: () => h('div', { style: 'height: 48px' }, '只有一行内容') },
      ),
  });
  app.use(createKimiI18n({ locale: 'zh' }));
  app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
  app.mount(host);
  return open;
}

function panel(): HTMLElement {
  return document.body.querySelector<HTMLElement>('.sheet-panel')!;
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  originalVisualViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport');
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host.remove();
  if (originalVisualViewport) {
    Object.defineProperty(window, 'visualViewport', originalVisualViewport);
  } else {
    delete (window as unknown as Record<string, unknown>).visualViewport;
  }
});

describe('BottomSheet minimum height', () => {
  it('defaults to a 260px minimum height while keeping the default max height', async () => {
    const open = mountBottom();
    open.value = true;
    await nextTick();
    await nextTick();

    expect(panel().style.minHeight).toBe('260px');
    expect(panel().style.maxHeight).toContain('0.86');
  });

  it('allows overriding the minimum height and turning it off with 0', async () => {
    const open = mountBottom(320);
    open.value = true;
    await nextTick();
    expect(panel().style.minHeight).toBe('320px');

    app?.unmount();
    app = undefined;
    host.remove();
    host = document.createElement('div');
    document.body.append(host);

    const openZero = mountBottom(0);
    openZero.value = true;
    await nextTick();
    await nextTick();
    expect(panel().style.minHeight).toBe('');
  });

  it('clamps the minimum height below the keyboard-reduced max height and restores it when closed', async () => {
    (window as unknown as { innerHeight: number }).innerHeight = 844;
    const vvTarget = new EventTarget() as EventTarget & { height: number; offsetTop: number };
    vvTarget.height = 844;
    vvTarget.offsetTop = 0;
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vvTarget });

    const open = mountBottom();
    open.value = true;
    await nextTick();
    await nextTick();
    expect(panel().style.minHeight).toBe('260px');

    vvTarget.height = 200;
    vvTarget.offsetTop = 100;
    vvTarget.dispatchEvent(new Event('resize'));
    await nextTick();

    expect(panel().style.maxHeight).toBe('200px');
    expect(panel().style.minHeight).toBe('200px');

    vvTarget.height = 844;
    vvTarget.offsetTop = 0;
    vvTarget.dispatchEvent(new Event('resize'));
    await nextTick();
    expect(panel().style.minHeight).toBe('260px');
  });
});
