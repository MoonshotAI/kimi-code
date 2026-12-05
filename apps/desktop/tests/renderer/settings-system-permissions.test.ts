// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';

vi.mock('@moonshot-ai/app-markdown', () => ({
  Markdown: defineComponent({ render: () => h('div') }),
  HistoryImageCacheKey: Symbol('HistoryImageCache'),
  createHistoryImageCache: () => ({}),
}));

let app: App | null = null;

async function flush(): Promise<void> {
  for (let index = 0; index < 6; index++) await nextTick();
}

async function mountDialog(platform: 'darwin' | 'linux') {
  vi.resetModules();
  sessionStorage.clear();
  sessionStorage.setItem('kimi-desktop', '1');
  sessionStorage.setItem('kimi-desktop-platform', platform);
  vi.stubGlobal('kimiDesktop', {
    getUpdateStatus: vi.fn(async () => ({ state: 'idle' })),
    onUpdateStatus: vi.fn(() => () => {}),
    getUpdateAutoDownload: vi.fn(async () => true),
    getVibrancy: vi.fn(async () => true),
    getPreventSleepState: vi.fn(async () => ({ system: 'allow-sleep', lid: false, lidSupported: false })),
    getCanaryInfo: vi.fn(async () => ({ enabled: false, isCanaryBuild: false, isRealCanaryBuild: false })),
    getSystemPermissions: vi.fn(async () => ({
      supported: platform === 'darwin',
      items:
        platform === 'darwin'
          ? [
              { id: 'localNetwork', status: null, action: 'check' },
              { id: 'screenRecording', status: 'granted', action: 'none' },
              { id: 'folderAccess', status: 'on-demand', action: 'open-settings' },
              { id: 'notifications', status: 'granted', action: 'none' },
            ]
          : [],
    })),
    requestSystemPermission: vi.fn(),
    openSystemPermissionSettings: vi.fn(),
  });
  vi.stubGlobal('Notification', { permission: 'granted', requestPermission: vi.fn(async () => 'granted') });

  const { IconResolverKey } = await import('@moonshot-ai/app-ui');
  const { KimiI18nKey } = await import('@moonshot-ai/app-i18n');
  const { initClientApi, setKimiClientDeps } = await import('@moonshot-ai/app-client/client');
  const { clientPinia } = await import('@moonshot-ai/app-client/stores');
  const { usePlugins } = await import('@moonshot-ai/app-client/composables');
  const { default: i18n } = await import('../../src/renderer/i18n');
  const { default: SettingsDialog } = await import('../../src/renderer/components/settings/SettingsDialog.vue');

  usePlugins().state.installed = [];
  setKimiClientDeps({ api: () => ({ listPlugins: async () => [] }), t: (key: string) => key } as never);
  initClientApi({ listPlugins: async () => [] } as never);
  const host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () =>
      h(SettingsDialog, {
        colorScheme: 'light',
        fontScale: 'medium',
        notify: true,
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
  return host;
}

afterEach(async () => {
  app?.unmount();
  app = null;
  document.body.innerHTML = '';
  sessionStorage.clear();
  vi.unstubAllGlobals();
  const { resetClientApi } = await import('@moonshot-ai/app-client/client');
  resetClientApi();
});

describe('SettingsDialog system permissions subpage', () => {
  it('shows the macOS entry under Data & privacy, opens the subpage, and returns on Escape', async () => {
    await mountDialog('darwin');
    const entry = document.querySelector<HTMLButtonElement>('[data-settings-subpage-origin="systemPermissions"]')!;
    expect(entry).not.toBeNull();
    expect(entry.textContent).toContain('System permissions');

    entry.click();
    await vi.waitFor(() => expect(document.querySelector('.settings-subpage-title')?.textContent).toBe('System permissions'));
    const back = document.querySelector<HTMLButtonElement>('.settings-subpage-back')!;
    expect(back.closest('.settings-region-header')).not.toBeNull();
    expect(back.textContent).toContain('General');
    expect(document.querySelectorAll('[data-permission-id]')).toHaveLength(4);
    const localNetwork = document.querySelector('[data-permission-id="localNetwork"]')!;
    expect(localNetwork.textContent).toContain('Check permission');
    expect(localNetwork.textContent).not.toContain('Not requested');
    expect(localNetwork.querySelector('.ui-badge')).toBeNull();
    expect(document.querySelector('[data-permission-id="screenRecording"]')?.textContent).toContain('Allowed');
    expect(document.querySelector('[data-permission-id="folderAccess"]')?.textContent).toContain('On demand');
    expect(document.querySelector('[data-permission-id="notifications"]')?.textContent).toContain('Allowed');

    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    back.dispatchEvent(event);
    await flush();
    expect(event.defaultPrevented).toBe(true);
    expect(document.querySelector('.settings-subpage')).toBeNull();
  }, 60_000);

  it('hides the system permissions entry outside macOS', async () => {
    await mountDialog('linux');
    expect(document.querySelector('[data-settings-subpage-origin="systemPermissions"]')).toBeNull();
  }, 60_000);
});
