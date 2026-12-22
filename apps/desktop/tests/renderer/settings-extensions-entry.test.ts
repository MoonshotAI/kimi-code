// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import { resetClientApi, resetKimiClientDeps } from '@moonshot-ai/app-client/client';
import { createFakeKimiWebApi } from '@moonshot-ai/app-client/testing';
import { rendererTrackEventSchema } from '../../src/shared/track-events';

const mocks = vi.hoisted(() => ({ track: vi.fn() }));

vi.mock('../../src/renderer/lib/track', () => ({ track: mocks.track }));
vi.mock('@moonshot-ai/app-markdown', () => ({
  Markdown: defineComponent({ render: () => h('div') }),
  HistoryImageCacheKey: Symbol('HistoryImageCache'),
  createHistoryImageCache: () => ({}),
}));

let app: App | null = null;
let stopClient: () => void = () => {};

afterEach(() => {
  stopClient();
  app?.unmount();
  app = null;
  document.body.innerHTML = '';
  mocks.track.mockReset();
  resetClientApi();
  resetKimiClientDeps();
});

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i++) await nextTick();
}

it('jumps to the main-window extensions page from the settings nav without selecting a tab', async () => {
  const { IconResolverKey } = await import('@moonshot-ai/app-ui');
  const { KimiI18nKey } = await import('@moonshot-ai/app-i18n');
  const { initClientApi, setKimiClientDeps, startKimiClient } = await import('@moonshot-ai/app-client/client');
  const { clientPinia } = await import('@moonshot-ai/app-client/stores');
  const { default: i18n } = await import('../../src/renderer/i18n');
  const { default: SettingsDialog } = await import('../../src/renderer/components/settings/SettingsDialog.vue');
  i18n.global.locale.value = 'zh';
  initClientApi(createFakeKimiWebApi());
  setKimiClientDeps({ t: (key: string) => key } as never);
  stopClient = startKimiClient();
  const openExtensions = vi.fn();
  const host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () =>
      h(SettingsDialog, {
        colorScheme: 'light',
        fontScale: 'medium',
        notify: false,
        notifySound: false,
        onFetchUsage: async () => ({ kind: 'error' }) as never,
        onOpenExtensions: openExtensions,
      }),
  });
  app.use(i18n);
  app.use(clientPinia);
  app.provide(KimiI18nKey, { t: (key: string) => key });
  app.provide(IconResolverKey, () => defineComponent({ render: () => h('svg') }));
  app.mount(host);
  await flush();

  const labels = [...document.querySelectorAll<HTMLElement>('.settings-tab-list .tab')]
    .map((item) => item.textContent?.trim());
  const worktreesIndex = labels.indexOf('工作树');
  expect(labels.slice(worktreesIndex, worktreesIndex + 3)).toEqual(['工作树', '扩展', '关于']);

  const entry = document.querySelector<HTMLElement>('[data-settings-link="extensions"]')!;
  const jumpButton = entry.querySelector<HTMLButtonElement>('button[aria-label="在主窗口打开扩展"]')!;
  const selectedTab = () => document.querySelector<HTMLElement>('.settings-tab-list [aria-selected="true"]')?.textContent?.trim();

  entry.click();
  await flush();
  expect(openExtensions).toHaveBeenCalledTimes(1);
  expect(selectedTab()).toBe('通用');

  jumpButton.click();
  await flush();
  expect(openExtensions).toHaveBeenCalledTimes(2);
  expect(selectedTab()).toBe('通用');

  expect(mocks.track).toHaveBeenCalledWith('extension_manage_viewed', { source: 'settings' });
  expect(
    rendererTrackEventSchema.safeParse({
      event: 'extension_manage_viewed',
      properties: { source: 'settings' },
    }).success,
  ).toBe(true);
});
