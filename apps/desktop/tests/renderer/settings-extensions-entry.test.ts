// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import {
  initClientApi,
  resetClientApi,
  resetKimiClientDeps,
  setKimiClientDeps,
  startKimiClient,
} from '../../src/renderer/client/client';
import { clientPinia } from '../../src/renderer/client/stores';
import { createFakeKimiWebApi } from '../../src/renderer/client/testing';
import { KimiI18nKey } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';
import SettingsDialog from '../../src/renderer/components/settings/SettingsDialog.vue';
import { i18n } from '../../src/renderer/locale';
import { rendererTrackEventSchema } from '../../src/shared/track-events';

const mocks = vi.hoisted(() => ({ track: vi.fn() }));

vi.mock('../../src/renderer/lib/track', () => ({ track: mocks.track }));
vi.mock('../../src/renderer/markdown', () => ({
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
  app.provide(IconResolverKey, (name: string) => defineComponent({ render: () => h('svg', { 'data-icon': name }) }));
  app.mount(host);
  await flush();

  const labels = [...document.querySelectorAll<HTMLElement>('.settings-tab-list .tab')]
    .map((item) => item.textContent?.trim());
  const worktreesIndex = labels.indexOf('工作树');
  expect(labels.slice(worktreesIndex, worktreesIndex + 3)).toEqual(['工作树', '扩展', '关于']);

  const entry = document.querySelector<HTMLElement>('[data-settings-link="extensions"]')!;
  const jumpButton = entry.querySelector<HTMLButtonElement>('button[aria-label="在主窗口打开扩展"]')!;
  expect(jumpButton.querySelector('svg')?.getAttribute('data-icon')).toBe('external-link-filled');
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

it('separates the three web nav groups without stray separators after hiding desktop-only tabs', async () => {
  i18n.global.locale.value = 'zh';
  initClientApi(createFakeKimiWebApi());
  setKimiClientDeps({ t: (key: string) => key } as never);
  stopClient = startKimiClient();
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
      }),
  });
  app.use(i18n);
  app.use(clientPinia);
  app.provide(KimiI18nKey, { t: (key: string) => key });
  app.provide(IconResolverKey, () => defineComponent({ render: () => h('svg') }));
  app.mount(host);
  await flush();

  const children = [...document.querySelectorAll<HTMLElement>('.settings-tab-list > *')];
  const runs: string[][] = [[]];
  for (const child of children) {
    if (child.getAttribute('role') === 'separator') runs.push([]);
    else runs[runs.length - 1]!.push(child.textContent?.trim() ?? '');
  }
  expect(runs).toEqual([
    ['通用', '账户', '智能体与会话', '模型供应商'],
    ['SSH', '工作树', '扩展'],
    ['关于', '实验室', '已归档的会话'],
  ]);
});
