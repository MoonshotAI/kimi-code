// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import { setKimiClientDeps } from '@moonshot-ai/app-client/client';
import type { SystemPermissionsSnapshot } from '@moonshot-ai/app-client/composables';
import SystemPermissionsPage from '../src/settings/SystemPermissionsPage.vue';

let app: App | null = null;
let host: HTMLDivElement | null = null;

const SNAPSHOT: SystemPermissionsSnapshot = {
  supported: true,
  computerUseInstalled: true,
  items: [
    { id: 'localNetwork', group: 'app', status: 'not-determined', action: 'request' },
    { id: 'screenRecording', group: 'app', status: 'denied', action: 'open-settings', requiresRestart: true },
    { id: 'microphone', group: 'app', status: 'granted', action: 'none' },
    { id: 'camera', group: 'app', status: 'restricted', action: 'none' },
    { id: 'notifications', group: 'app', status: 'denied', action: 'open-settings' },
    { id: 'folders', group: 'app', status: 'on-demand', action: 'open-settings' },
    { id: 'cuAccessibility', group: 'computerUse', status: 'granted', action: 'none' },
    { id: 'cuScreenRecording', group: 'computerUse', status: 'denied', action: 'request' },
  ],
};

function bridgeMock(initial: SystemPermissionsSnapshot = SNAPSHOT) {
  return {
    getSystemPermissions: vi.fn(async () => initial),
    requestSystemPermission: vi.fn(async () => ({
      ...initial,
      items: initial.items.map((item) =>
        item.id === 'localNetwork' ? { ...item, status: 'granted' as const, action: 'none' as const } : item,
      ),
    })),
    openSystemPermissionSettings: vi.fn(async () => undefined),
  };
}

async function flush(): Promise<void> {
  for (let index = 0; index < 5; index++) await nextTick();
}

async function mount(locale: 'en' | 'zh', bridge = bridgeMock(), cuPluginInstalled = true) {
  vi.stubGlobal('kimiDesktop', bridge);
  vi.stubGlobal('Notification', { permission: 'denied', requestPermission: vi.fn(async () => 'denied') });
  setKimiClientDeps({
    api: () => ({
      listPlugins: async () => (cuPluginInstalled ? [{ id: 'kimi-cu', enabled: true, origin: 'marketplace' }] : []),
    }) as never,
    t: (key: string) => key,
  });
  host = document.createElement('div');
  document.body.append(host);
  const back = vi.fn();
  app = createApp(
    defineComponent({
      render: () => h(SystemPermissionsPage, { parentTitle: locale === 'zh' ? '通用' : 'General', onBack: back }),
    }),
  );
  app.provide(IconResolverKey, (name) => defineComponent({ render: () => h('svg', { 'data-icon': name }) }));
  app.use(createKimiI18n({ locale }));
  app.mount(host);
  await vi.waitFor(() => expect(host?.querySelector('[data-permission-id="folders"]')).not.toBeNull());
  await flush();
  return { root: host, bridge, back };
}

afterEach(() => {
  app?.unmount();
  app = null;
  host?.remove();
  host = null;
  vi.unstubAllGlobals();
});

describe('SystemPermissionsPage', () => {
  it('renders Chinese copy, status badges, hints, and independent KimiCU group', async () => {
    const { root } = await mount('zh');
    await vi.waitFor(() => expect(root.querySelector('[data-permission-id="cuScreenRecording"]')).not.toBeNull());
    expect(root.querySelector('.settings-subpage-title')?.textContent).toBe('系统权限');
    expect(root.querySelector('.settings-subpage-back')?.textContent).toContain('通用');
    expect(root.textContent).toContain('Kimi Code 应用权限');
    expect(root.textContent).toContain('Computer Use 插件权限');
    expect(root.textContent).toContain('由独立的 KimiCU 管理，与上方 Kimi Code 自身权限互不影响');

    const localNetwork = root.querySelector('[data-permission-id="localNetwork"]')!;
    expect(localNetwork.textContent).toContain('本地网络');
    expect(localNetwork.textContent).toContain('NAS、服务器、开发板');
    expect(localNetwork.textContent).toContain('未请求');
    expect(localNetwork.textContent).toContain('请求权限');

    const screen = root.querySelector('[data-permission-id="screenRecording"]')!;
    expect(screen.textContent).toContain('已拒绝');
    expect(screen.textContent).toContain('需重启 Kimi Code 才能生效');
    expect(screen.textContent).toContain('打开系统设置');

    expect(root.querySelector('[data-permission-id="microphone"]')!.textContent).toContain('已授权');
    expect(root.querySelector('[data-permission-id="camera"]')!.textContent).toContain('受限制');
    expect(root.querySelector('[data-permission-id="notifications"]')!.textContent).toContain(
      '在系统通知设置的列表中找到 Kimi Code 并开启通知',
    );
    expect(root.querySelector('[data-permission-id="folders"]')!.textContent).toContain('按需请求');
    expect(root.textContent).not.toContain('完全磁盘访问');
  });

  it('renders English copy and dispatches request and open-settings actions', async () => {
    const { root, bridge, back } = await mount('en');
    await vi.waitFor(() => expect(root.querySelector('[data-permission-id="cuScreenRecording"]')).not.toBeNull());
    expect(root.querySelector('.settings-subpage-title')?.textContent).toBe('System permissions');
    expect(root.querySelector('[data-permission-id="microphone"]')!.textContent).toContain('Allowed');
    expect(root.querySelector('[data-permission-id="folders"]')!.textContent).toContain('On demand');

    const requestButton = root.querySelector<HTMLButtonElement>('[data-permission-id="localNetwork"] button')!;
    requestButton.click();
    await vi.waitFor(() =>
      expect(root.querySelector('[data-permission-id="localNetwork"]')!.textContent).toContain('Allowed'),
    );
    expect(bridge.requestSystemPermission).toHaveBeenCalledWith('localNetwork', {
      notificationPermission: 'denied',
      computerUseInstalled: true,
    });

    const openButton = root.querySelector<HTMLButtonElement>('[data-permission-id="screenRecording"] button')!;
    openButton.click();
    await flush();
    expect(bridge.openSystemPermissionSettings).toHaveBeenCalledWith('screenRecording');

    root.querySelector<HTMLButtonElement>('.settings-subpage-back')!.click();
    expect(back).toHaveBeenCalledOnce();
  });

  it('hides the Computer Use group when KimiCU is not installed', async () => {
    const { root } = await mount(
      'en',
      bridgeMock({ ...SNAPSHOT, computerUseInstalled: false, items: SNAPSHOT.items.slice(0, 6) }),
      false,
    );
    expect(root.textContent).not.toContain('Computer Use plugin permissions');
    expect(root.querySelector('[data-permission-id="cuAccessibility"]')).toBeNull();
  });
});
