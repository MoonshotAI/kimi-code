// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import type { SystemPermissionsSnapshot } from '@moonshot-ai/app-client/composables';
import SystemPermissionsPage from '../src/settings/SystemPermissionsPage.vue';

let app: App | null = null;
let host: HTMLDivElement | null = null;

const SNAPSHOT: SystemPermissionsSnapshot = {
  supported: true,
  items: [
    { id: 'localNetwork', status: null, action: 'check' },
    { id: 'screenRecording', status: 'denied', action: 'open-settings', requiresRestart: true },
  ],
};

function bridgeMock(initial: SystemPermissionsSnapshot = SNAPSHOT) {
  return {
    getSystemPermissions: vi.fn(async () => initial),
    requestSystemPermission: vi.fn(async () => ({
      supported: true,
      items: [
        { id: 'localNetwork', status: 'granted', action: 'none' },
        initial.items[1]!,
      ],
    })),
    openSystemPermissionSettings: vi.fn(async () => undefined),
  };
}

async function flush(): Promise<void> {
  for (let index = 0; index < 5; index++) await nextTick();
}

async function mount(locale: 'en' | 'zh', bridge = bridgeMock()) {
  vi.stubGlobal('kimiDesktop', bridge);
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
  await vi.waitFor(() => expect(host?.querySelectorAll('[data-permission-id]')).toHaveLength(2));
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
  it('renders only local network and screen recording in Chinese without group header, refresh button, or fake badge', async () => {
    const { root } = await mount('zh');
    expect(root.querySelector('.settings-subpage-title')?.textContent).toBe('系统权限');
    expect(root.querySelector('.settings-subpage-back')?.textContent).toContain('通用');
    expect([...root.querySelectorAll('[data-permission-id]')].map((el) => el.getAttribute('data-permission-id'))).toEqual([
      'localNetwork',
      'screenRecording',
    ]);
    expect(root.querySelector('.sec-title')).toBeNull();
    expect(root.querySelectorAll('[data-permission-id] svg, [data-permission-id] .sp-icon')).toHaveLength(0);
    expect(root.textContent).not.toContain('刷新状态');
    for (const removed of ['麦克风', '摄像头', '文件夹访问', 'Computer Use', 'KimiCU', '完全磁盘访问']) {
      expect(root.textContent).not.toContain(removed);
    }

    const localNetwork = root.querySelector('[data-permission-id="localNetwork"]')!;
    expect(localNetwork.textContent).toContain('本地网络');
    expect(localNetwork.textContent).toContain('NAS、服务器、开发板');
    expect(localNetwork.textContent).toContain('检查权限');
    expect(localNetwork.textContent).not.toContain('未请求');
    expect(localNetwork.querySelector('.ui-badge')).toBeNull();

    const screen = root.querySelector('[data-permission-id="screenRecording"]')!;
    expect(screen.textContent).toContain('屏幕录制');
    expect(screen.textContent).toContain('已拒绝');
    expect(screen.textContent).toContain('需重启 Kimi Code 才能生效');
    expect(screen.textContent).toContain('打开系统设置');
  });

  it('checks local network to reveal its real status and opens screen recording settings in English', async () => {
    const { root, bridge, back } = await mount('en');
    expect(root.querySelector('.settings-subpage-title')?.textContent).toBe('System permissions');
    expect(root.textContent).not.toContain('Refresh status');
    expect(root.querySelector('.sec-title')).toBeNull();

    const localNetwork = root.querySelector('[data-permission-id="localNetwork"]')!;
    expect(localNetwork.textContent).toContain('Check permission');
    expect(localNetwork.querySelector('.ui-badge')).toBeNull();

    localNetwork.querySelector<HTMLButtonElement>('button')!.click();
    await vi.waitFor(() =>
      expect(root.querySelector('[data-permission-id="localNetwork"]')!.textContent).toContain('Allowed'),
    );
    expect(bridge.requestSystemPermission).toHaveBeenCalledWith('localNetwork');
    expect(root.querySelector('[data-permission-id="localNetwork"] button')).toBeNull();

    const openButton = root.querySelector<HTMLButtonElement>('[data-permission-id="screenRecording"] button')!;
    openButton.click();
    await flush();
    expect(bridge.openSystemPermissionSettings).toHaveBeenCalledWith('screenRecording');

    root.querySelector<HTMLButtonElement>('.settings-subpage-back')!.click();
    expect(back).toHaveBeenCalledOnce();
  });

  it('shows a Not requested badge only after a probe actually reports undetermined', async () => {
    const { root } = await mount(
      'en',
      bridgeMock({
        supported: true,
        items: [
          { id: 'localNetwork', status: 'not-determined', action: 'request' },
          { id: 'screenRecording', status: 'granted', action: 'none' },
        ],
      }),
    );
    const localNetwork = root.querySelector('[data-permission-id="localNetwork"]')!;
    expect(localNetwork.textContent).toContain('Not requested');
    expect(localNetwork.textContent).toContain('Request permission');
    expect(root.querySelector('[data-permission-id="screenRecording"]')!.textContent).not.toContain('Restart');
  });
});
