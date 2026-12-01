// @vitest-environment jsdom
import { createApp, nextTick, type App } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EMPTY_BROWSER_STATE, type BrowserState } from '../../src/shared/browser';

const native = vi.hoisted(() => ({ bridge: null as unknown }));
const menu = vi.hoisted(() => ({
  registrations: [] as Array<{ id: string; onSelect?: (itemId: string) => void }>,
}));

vi.mock('vue-i18n', async () => {
  const { ref } = await import('vue');
  return { useI18n: () => ({ t: (key: string) => key, locale: ref('en') }) };
});
vi.mock('@moonshot-ai/app-components', () => ({ useComposerBrowserReferenceHost: () => ({ isPicking: () => false, beginPick: async () => {}, cancelPick: () => {} }) }));
vi.mock('@moonshot-ai/app-client/composables', () => ({ useConfirmDialog: () => ({ confirm: async () => {} }) }));
vi.mock('../../src/renderer/lib/browserPermissions', () => ({ useBrowserPermissionDialog: () => () => {} }));
vi.mock('../../src/renderer/lib/browserPageDialogs', () => ({ useBrowserPageDialog: () => () => {} }));
vi.mock('../../src/renderer/lib/browserOverlayMenu', async () => {
  const { ref } = await import('vue');
  return {
    registerBrowserOverlayMenu: (options: { id: string; onSelect?: (itemId: string) => void }) => {
      menu.registrations.push(options);
      return { open: ref(false), closing: ref(false), toggle: () => {}, show: () => {}, request: () => {}, close: () => {}, refresh: () => {}, dispose: () => {} };
    },
  };
});
vi.mock('../../src/renderer/lib/nativeBrowser', () => ({ getNativeBrowserBridge: () => native.bridge }));

import PanelBrowserTab from '../../src/renderer/components/browser/PanelBrowserTab.vue';

let app: App | null = null;
let host: HTMLDivElement;
let pushState: (state: BrowserState) => void;
let methods: Record<string, ReturnType<typeof vi.fn>>;

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  host = document.createElement('div');
  document.body.append(host);
  menu.registrations.length = 0;
  methods = {
    getBrowserState: vi.fn(async () => ({ ...EMPTY_BROWSER_STATE })),
    onBrowserState: vi.fn((cb: (browserId: string, state: BrowserState) => void) => {
      pushState = (state) => cb('browser-1', state);
      return () => {};
    }),
    browserSetOccluded: vi.fn(async () => {}),
    browserSetVisible: vi.fn(async () => {}),
    browserSetBounds: vi.fn(async () => {}),
    browserFocusChrome: vi.fn(async () => {}),
    browserFind: vi.fn(async () => {}),
    browserStopFind: vi.fn(async () => {}),
    browserGetDownloads: vi.fn(async () => []),
    onBrowserDownloads: vi.fn(() => () => {}),
  };
  native.bridge = new Proxy(methods, {
    get: (target, key) => (key in target ? target[key as string] : vi.fn(async () => ({}))),
  });
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  vi.unstubAllGlobals();
});

function mount(): void {
  app = createApp(PanelBrowserTab, { browserId: 'browser-1', active: true, occluded: false });
  app.mount(host);
}

function openFindBar(): void {
  const registration = menu.registrations.find((entry) => entry.id === 'browser.toolbar.browser-1');
  if (registration?.onSelect === undefined) throw new Error('missing toolbar menu registration');
  registration.onSelect('find');
}

it('surfaces a rejected initial state read instead of an unhandled rejection', async () => {
  methods.getBrowserState!.mockRejectedValueOnce(new Error('browser state unavailable'));
  mount();
  await vi.waitFor(() =>
    expect(host.querySelector('.pb-operation-error')?.textContent).toContain('browser state unavailable'),
  );
});

it('surfaces a rejected find from the query watcher instead of an unhandled rejection', async () => {
  mount();
  await nextTick();
  methods.browserFind!.mockRejectedValueOnce(new Error('find failed'));
  openFindBar();
  await nextTick();
  await nextTick();

  const input = host.querySelector<HTMLInputElement>('.pb-find input');
  if (input === null) throw new Error('missing find input');
  input.value = 'needle';
  input.dispatchEvent(new Event('input'));

  await vi.waitFor(() =>
    expect(host.querySelector('.pb-operation-error')?.textContent).toContain('find failed'),
  );
  expect(methods.browserFind).toHaveBeenCalledWith('browser-1', 'needle', { forward: true, findNext: false });
});

it('surfaces a rejected stop-find when the find bar is cleared', async () => {
  mount();
  await nextTick();
  openFindBar();
  await nextTick();
  await nextTick();

  const input = host.querySelector<HTMLInputElement>('.pb-find input');
  if (input === null) throw new Error('missing find input');
  input.value = 'needle';
  input.dispatchEvent(new Event('input'));
  await nextTick();

  methods.browserStopFind!.mockRejectedValueOnce(new Error('stop find failed'));
  input.value = '';
  input.dispatchEvent(new Event('input'));

  await vi.waitFor(() =>
    expect(host.querySelector('.pb-operation-error')?.textContent).toContain('stop find failed'),
  );
});

it('still adopts a state pushed by main while the initial read is pending', async () => {
  methods.getBrowserState!.mockImplementationOnce(() => new Promise<BrowserState>(() => {}));
  mount();
  await nextTick();
  pushState({ ...EMPTY_BROWSER_STATE, url: 'https://example.com/' });
  await nextTick();
  expect(host.querySelector('.pb-operation-error')).toBeNull();
});
