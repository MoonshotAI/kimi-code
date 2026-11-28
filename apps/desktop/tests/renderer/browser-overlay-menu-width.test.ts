// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import BrowserOverlayMenu from '../../src/renderer/components/browser-overlay/BrowserOverlayMenu.vue';
import type { BrowserOverlayMenuConfig } from '../../src/shared/browser-overlay';

let app: App | undefined;
let host: HTMLDivElement | undefined;
let pushConfig: (config: BrowserOverlayMenuConfig) => void = () => {};

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
  Object.assign(window, {
    kimiBrowserOverlay: {
      ready: vi.fn(),
      rendered: vi.fn(),
      hidden: vi.fn(),
      activate: vi.fn(),
      submitForm: vi.fn(),
      dismiss: vi.fn(),
      onConfig: (cb: (config: BrowserOverlayMenuConfig) => void) => {
        pushConfig = cb;
        return () => {};
      },
      onShown: () => () => {},
      onHide: () => () => {},
    },
  });
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host?.remove();
  host = undefined;
  vi.unstubAllGlobals();
});

async function mountMenu(config: Partial<BrowserOverlayMenuConfig>): Promise<HTMLElement> {
  host = document.createElement('div');
  document.body.appendChild(host);
  app = createApp(BrowserOverlayMenu);
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, (name) => defineComponent({ setup: () => () => h('svg', { 'data-icon': name }) }));
  app.mount(host);
  pushConfig({
    kind: 'menu',
    requestId: 1,
    menuId: 'menu-1',
    anchor: { x: 0, y: 500, width: 100, height: 32 },
    placement: 'top-start',
    items: [],
    ...config,
  });
  await nextTick();
  await nextTick();
  return host.querySelector<HTMLElement>('.browser-overlay-menu')!;
}

describe('BrowserOverlayMenu description menu width cap', () => {
  it('caps content-sized description menus at 360px while keeping max-content shrink wrap', async () => {
    const menu = await mountMenu({
      autoWidth: true,
      width: 1096,
      minWidth: 220,
      items: [
        { kind: 'item', id: 'manual', label: 'Always Ask', description: 'Auto-read only; everything else needs your approval first', selected: true },
        { kind: 'item', id: 'auto', label: 'Never Ask', description: 'Everything runs and is decided automatically; only plans in Plan mode wait for your review', tone: 'danger' },
      ],
    });
    expect(menu.style.width).toBe('max-content');
    expect(menu.style.minWidth).toBe('220px');
    expect(menu.style.maxWidth).toBe('360px');
  });

  it('respects a narrower viewport width below 360px', async () => {
    const menu = await mountMenu({
      autoWidth: true,
      width: 300,
      minWidth: 220,
      items: [{ kind: 'item', id: 'manual', label: 'Always Ask', description: 'Description' }],
    });
    expect(menu.style.maxWidth).toBe('300px');
  });

  it('leaves plain content-sized menus and fixed-width description menus unchanged', async () => {
    const plain = await mountMenu({
      autoWidth: true,
      width: 676,
      minWidth: 220,
      items: [{ kind: 'item', id: 'reload', label: 'Reload' }],
    });
    expect(plain.style.maxWidth).toBe('676px');

    const fixed = await mountMenu({
      width: 340,
      items: [{ kind: 'item', id: 'download', label: 'File', description: 'Done' }],
    });
    expect(fixed.style.maxWidth).toBe('340px');
  });
});
