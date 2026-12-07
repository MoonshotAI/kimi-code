// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import { clientPinia } from '@moonshot-ai/app-client/stores';
import type { SystemPermissionsSnapshot } from '@moonshot-ai/app-client/composables';
import SystemPermissionsPage from '../src/settings/SystemPermissionsPage.vue';

let app: App | null = null;
let host: HTMLDivElement | null = null;

const SNAPSHOT: SystemPermissionsSnapshot = {
  supported: true,
  items: [
    { id: 'localNetwork', status: null, action: 'check' },
    { id: 'screenRecording', status: 'denied', action: 'open-settings', requiresRestart: true },
    { id: 'folderAccess', status: 'on-demand', action: 'open-settings' },
    { id: 'notifications', status: 'not-determined', action: 'request' },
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

async function mount(locale: 'en' | 'zh', bridge = bridgeMock()) {
  vi.stubGlobal('kimiDesktop', bridge);
  vi.stubGlobal('Notification', { permission: 'default', requestPermission: vi.fn(async () => 'granted') });
  host = document.createElement('div');
  document.body.append(host);
  const back = vi.fn();
  app = createApp(
    defineComponent({
      render: () => h(SystemPermissionsPage, { parentTitle: locale === 'zh' ? '通用' : 'General', onBack: back }),
    }),
  );
  app.use(clientPinia);
  app.provide(IconResolverKey, (name) => defineComponent({ render: () => h('svg', { 'data-icon': name }) }));
  app.use(createKimiI18n({ locale }));
  app.mount(host);
  await vi.waitFor(() => expect(host?.querySelectorAll('[data-permission-id]')).toHaveLength(4));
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
  it('renders the four permissions in Chinese with concise copy, no icons, no group header, and no refresh button', async () => {
    const { root } = await mount('zh');
    expect(root.querySelector('.settings-subpage-title')?.textContent).toBe('系统权限');
    expect(root.querySelector('.settings-subpage-back')?.textContent).toContain('通用');
    expect([...root.querySelectorAll('[data-permission-id]')].map((el) => el.getAttribute('data-permission-id'))).toEqual([
      'localNetwork',
      'screenRecording',
      'folderAccess',
      'notifications',
    ]);
    expect(root.querySelector('.sec-title')).toBeNull();
    expect(root.querySelectorAll('[data-permission-id] svg, [data-permission-id] .sp-icon')).toHaveLength(0);
    expect(root.textContent).not.toContain('刷新状态');
    expect(root.textContent).not.toContain('ssh');
    expect(root.textContent).not.toContain('NAS');
    for (const removed of ['麦克风', '摄像头', '位置', 'Computer Use', 'KimiCU', '完全磁盘访问']) {
      expect(root.textContent).not.toContain(removed);
    }

    const localNetwork = root.querySelector('[data-permission-id="localNetwork"]')!;
    expect(localNetwork.textContent).toContain('本地网络');
    expect(localNetwork.textContent).toContain('连接局域网内的设备或打开局域网网页时使用');
    expect(localNetwork.textContent).toContain('检查权限');
    expect(localNetwork.querySelector('.ui-badge')).toBeNull();

    const screen = root.querySelector('[data-permission-id="screenRecording"]')!;
    expect(screen.textContent).toContain('屏幕录制');
    expect(screen.textContent).toContain('截图提问时截取屏幕或窗口画面');
    expect(screen.textContent).toContain('已拒绝');
    expect(screen.textContent).toContain('开启后需重启应用生效');

    const folders = root.querySelector('[data-permission-id="folderAccess"]')!;
    expect(folders.textContent).toContain('文件夹访问');
    expect(folders.textContent).toContain('下载文件、导出日志，或读写桌面和文稿中的项目时使用');
    expect(folders.textContent).toContain('按需请求');
    expect(folders.textContent).toContain('首次访问后才会出现在系统设置列表中');

    const notifications = root.querySelector('[data-permission-id="notifications"]')!;
    expect(notifications.textContent).toContain('通知');
    expect(notifications.textContent).toContain('任务完成或需要你处理时发送提醒');
    expect(notifications.textContent).toContain('未请求');
    expect(notifications.textContent).toContain('请求权限');
  });

  it('checks local network, opens folder settings, and requests notifications in English', async () => {
    const { root, bridge, back } = await mount('en');
    expect(root.querySelector('.settings-subpage-title')?.textContent).toBe('System permissions');
    expect(root.textContent).not.toContain('Refresh status');
    expect(root.querySelector('[data-permission-id="localNetwork"]')!.textContent).toContain(
      'Used to connect to devices or open webpages on your local network',
    );
    expect(root.querySelector('[data-permission-id="folderAccess"]')!.textContent).toContain(
      'Used for downloads, exported logs, and files in Desktop or Documents',
    );
    expect(root.querySelector('[data-permission-id="notifications"]')!.textContent).toContain(
      'Used to notify you when a task finishes or needs your attention',
    );

    const localNetwork = root.querySelector('[data-permission-id="localNetwork"]')!;
    localNetwork.querySelector<HTMLButtonElement>('button')!.click();
    await vi.waitFor(() => expect(localNetwork.textContent).toContain('Allowed'));
    expect(bridge.requestSystemPermission).toHaveBeenCalledWith('localNetwork', { notificationPermission: 'default' });

    root.querySelector<HTMLButtonElement>('[data-permission-id="folderAccess"] button')!.click();
    await flush();
    expect(bridge.openSystemPermissionSettings).toHaveBeenCalledWith('folderAccess');

    const notificationsRow = root.querySelector('[data-permission-id="notifications"]')!;
    notificationsRow.querySelector<HTMLButtonElement>('button')!.click();
    await vi.waitFor(() => expect(Notification.requestPermission).toHaveBeenCalledOnce());

    root.querySelector<HTMLButtonElement>('.settings-subpage-back')!.click();
    expect(back).toHaveBeenCalledOnce();
  });
});
