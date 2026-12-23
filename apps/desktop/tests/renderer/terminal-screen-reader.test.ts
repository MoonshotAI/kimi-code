// @vitest-environment jsdom
import type { ITerminalOptions } from '@xterm/xterm';
import { afterEach, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue';
import { initClientApi, resetClientApi, startKimiClient } from '../../src/renderer/client/client';
import { clientPinia } from '../../src/renderer/client/stores';
import { createFakeKimiWebApi } from '../../src/renderer/client/testing';
import { createKimiI18n, KimiI18nKey } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';
import SettingsDialog from '../../src/renderer/components/settings/SettingsDialog.vue';
import TerminalView from '../../src/renderer/components/terminal/TerminalView.vue';

const terminals = vi.hoisted(() => [] as ITerminalOptions[]);

vi.mock('../../src/renderer/markdown', () => ({
  Markdown: defineComponent({ render: () => h('div') }),
  HistoryImageCacheKey: Symbol('HistoryImageCache'),
  createHistoryImageCache: () => ({}),
}));
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    constructor(readonly options: ITerminalOptions) {
      terminals.push(options);
    }
    loadAddon(): void {}
    open(): void {}
    onData(): void {}
    onResize(): void {}
    onSelectionChange() { return { dispose() {} }; }
    attachCustomKeyEventHandler(): void {}
    dispose(): void {}
  },
}));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit(): void {} } }));
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class { dispose(): void {} } }));
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class { onContextLoss(): void {} } }));

let app: App | undefined;
let stopClient: (() => void) | undefined;

afterEach(() => {
  app?.unmount();
  stopClient?.();
  stopClient = undefined;
  resetClientApi();
  vi.unstubAllGlobals();
  terminals.length = 0;
  document.body.innerHTML = '';
  localStorage.clear();
});

it('applies the screen reader switch to the running terminal and newly opened terminals', async () => {
  vi.stubGlobal('ResizeObserver', class { observe(): void {} disconnect(): void {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('kimiDesktop', {
    onUpdateStatus: () => () => {},
    getUpdateStatus: async () => ({ state: 'idle' }),
  });
  initClientApi(createFakeKimiWebApi());
  stopClient = startKimiClient();
  const tab = ref('first');
  const i18n = createKimiI18n({ locale: 'en' });
  app = createApp({
    render: () => [
      h(TerminalView, { key: tab.value, tabId: tab.value, active: false }),
      h(SettingsDialog, {
        initialTab: 'advanced',
        colorScheme: 'light',
        fontScale: 'medium',
        notify: false,
        notifySound: false,
        onFetchUsage: async () => ({ kind: 'error' as const, message: 'unavailable' }),
      }),
    ],
  });
  app.use(i18n);
  app.use(clientPinia);
  app.provide(KimiI18nKey, { t: (key: string) => key });
  app.provide(IconResolverKey, () => defineComponent({ render: () => h('svg') }));
  app.mount(document.body.appendChild(document.createElement('div')));

  await vi.waitFor(() => expect(terminals).toHaveLength(1));
  const toggle = document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Terminal screen reader support"]')!;
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  expect(terminals[0]?.screenReaderMode).toBe(false);

  toggle.click();
  await nextTick();
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  expect(terminals[0]?.screenReaderMode).toBe(true);
  expect(localStorage.getItem('kimi-web.terminal-screen-reader')).toBe('1');

  tab.value = 'second';
  await vi.waitFor(() => expect(terminals).toHaveLength(2));
  expect(terminals[1]?.screenReaderMode).toBe(true);
  toggle.click();
  await nextTick();
  expect(terminals[1]?.screenReaderMode).toBe(false);
  expect(localStorage.getItem('kimi-web.terminal-screen-reader')).toBe('0');
});
