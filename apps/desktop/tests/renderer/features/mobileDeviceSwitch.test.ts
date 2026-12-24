// @vitest-environment jsdom
import { createApp, defineComponent, h, onMounted, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import type { RemoteControlStatus } from '../../../src/renderer/core/api';
import type { RcDevice } from '../../../src/renderer/core/lib';
import MobileDevicesView from '../../../src/renderer/components/mobile/MobileDevicesView.vue';
import MobileDeviceDetail from '../../../src/renderer/components/mobile/MobileDeviceDetail.vue';
import {
  useRemoteControl,
  type RemoteControlApi,
} from '../../../src/renderer/composables/useRemoteControl';

vi.mock('../../../src/renderer/features', () => ({
  BottomSheet: defineComponent({
    props: { modelValue: Boolean },
    setup(props, { slots }) {
      return () => (props.modelValue ? h('div', { class: 'test-sheet' }, slots.default?.()) : null);
    },
  }),
}));

const clipboard = vi.hoisted(() => ({ text: '' }));

vi.mock('../../../src/renderer/core/lib', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/renderer/core/lib')>()),
  copyTextToClipboard: async (text: string) => {
    clipboard.text = text;
    return true;
  },
}));

function device(id: string, alias: string, status: 'online' | 'offline'): RcDevice {
  return {
    device_id: id,
    alias,
    status,
    platform: status === 'online' ? 'linux' : 'win32',
    client_version: '2.11.0',
    local_base_url: 'http://127.0.0.1:58627',
    created_at: '2026-12-20T00:00:00Z',
    updated_at: '2026-12-23T00:00:00Z',
    last_remote_access_at: '2026-12-23T00:00:00Z',
  };
}

const REMOTE = device('dev-remote-linux-01', '远程 Linux 工作站', 'online');
const LOCAL = device('dev-local-win-02', '本机 Windows', 'offline');

function apiStub(
  initialStatus: RemoteControlStatus,
  devices: RcDevice[] = [REMOTE, LOCAL],
  region: 'mainland-cn' | 'global' = 'mainland-cn',
): RemoteControlApi {
  return {
    getRemoteControlStatus: vi.fn(async () => initialStatus),
    setRemoteControlEnabled: vi.fn(async () => initialStatus),
    listRemoteControlDevices: vi.fn(async () => ({ devices, max_devices: 5 })),
    renameRemoteControlDevice: vi.fn(async () => {}),
    deactivateRemoteControlDevice: vi.fn(async () => {}),
    deleteRemoteControlDevice: vi.fn(async () => {}),
    getOAuthRegion: vi.fn(async () => region),
  };
}

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }));
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  document.body.classList.remove('m-duo-wide', 'm-disable-zoom');
  window.history.replaceState(null, '', '/');
  window.sessionStorage.clear();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

function mountApp(renderBody: (controller: ReturnType<typeof useRemoteControl>) => ReturnType<typeof h>, api: RemoteControlApi): void {
  app = createApp({
    setup() {
      const controller = useRemoteControl(api);
      onMounted(() => {
        void controller.open();
      });
      return () => renderBody(controller);
    },
  });
  app.use(createKimiI18n({ locale: 'zh' }));
  app.provide(IconResolverKey, () => defineComponent({ setup: () => () => h('svg') }));
  app.mount(host);
}

describe('local mobile device page (non-RC)', () => {
  it('represents local direct connection in the current card even on a stale /devices/<id> URL', async () => {
    window.history.replaceState(null, '', '/devices/dev-remote-linux-01/?mTab=devices');
    mountApp(
      (controller) => h(MobileDevicesView, { controller }),
      apiStub({ enabled: false, state: 'off' }),
    );
    await vi.waitFor(() => expect(host.querySelectorAll('.mdv-row').length).toBe(2));

    const card = host.querySelector('.mdv-current')!;
    expect(card.querySelector('.mdv-cur-name')?.textContent).toBe('本机');
    expect(card.querySelector('.mdv-cur-sub')?.textContent).toContain('本地直连');
    expect(card.textContent).not.toContain('当前正在查看这台设备的会话');
    expect(host.querySelectorAll('.mdv-cur-tag')).toHaveLength(0);
    expect(card.textContent).not.toContain('查看二维码');
  });

  it('shows switch hint and keeps online remote selectable while local tunnel is off', async () => {
    window.history.replaceState(null, '', '/?mTab=devices');
    mountApp(
      (controller) => h(MobileDevicesView, { controller }),
      apiStub({ enabled: false, state: 'off' }),
    );
    await vi.waitFor(() => expect(host.querySelectorAll('.mdv-row').length).toBe(2));

    const buttons = Array.from(host.querySelectorAll<HTMLButtonElement>('.mdv-act-btn'));
    buttons.find((b) => b.textContent?.includes('切换设备'))!.click();
    await vi.waitFor(() => expect(document.body.querySelector('.test-sheet')).not.toBeNull());

    const sheet = document.body.querySelector('.test-sheet')!;
    expect(sheet.textContent).toContain('官方远程控制');
    const rows = Array.from(sheet.querySelectorAll<HTMLButtonElement>('.mdv-switch-row'));
    const remoteRow = rows.find((r) => r.textContent?.includes('远程 Linux 工作站'))!;
    expect(remoteRow.disabled).toBe(false);
  });
});

describe('RC mode device page with return_origin', () => {
  it('marks remote device as current on RC URL and offers return-to-local actions', async () => {
    window.history.replaceState(
      null,
      '',
      `/devices/${REMOTE.device_id}/?rc=1&mTab=devices&return_origin=${encodeURIComponent('http://127.0.0.1:58631')}`,
    );
    mountApp(
      (controller) => h(MobileDevicesView, { controller }),
      apiStub({ enabled: true, state: 'on', url: `https://code-rc.kimi.com/devices/${REMOTE.device_id}/?rc=1`, device_id: REMOTE.device_id, device_name: REMOTE.alias }, [REMOTE, { ...LOCAL, status: 'offline' }]),
    );
    await vi.waitFor(() => expect(host.querySelectorAll('.mdv-row').length).toBe(2));

    expect(host.querySelector('.mdv-cur-name')?.textContent).toBe(REMOTE.alias);
    expect(host.querySelector('.mdv-cur-sub')?.textContent).toContain('当前正在查看这台设备的会话');
    expect(host.querySelector('.mdv-current')?.textContent).toContain('返回本机');
    expect(host.querySelector('.mdv-current')?.textContent).toContain('127.0.0.1:58631');

    Array.from(host.querySelectorAll<HTMLButtonElement>('.mdv-act-btn'))
      .find((b) => b.textContent?.includes('切换设备'))!
      .click();
    await vi.waitFor(() => expect(document.body.querySelector('.test-sheet')).not.toBeNull());
    const returnRows = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('.test-sheet button'),
    ).filter((b) => b.textContent?.includes('返回本机'));
    expect(returnRows.length).toBeGreaterThan(0);
    expect(returnRows[0]!.disabled).toBe(false);
  });

  it('does not offer return-to-local for unsafe return_origin values', async () => {
    window.history.replaceState(
      null,
      '',
      `/devices/${REMOTE.device_id}/?rc=1&mTab=devices&return_origin=${encodeURIComponent('javascript:alert(1)')}`,
    );
    mountApp(
      (controller) => h(MobileDevicesView, { controller }),
      apiStub({ enabled: true, state: 'on', device_id: REMOTE.device_id }, [REMOTE]),
    );
    await vi.waitFor(() => expect(host.querySelectorAll('.mdv-row').length).toBe(1));
    expect(host.textContent).not.toContain('返回本机');
  });
});

describe('mobile device share link', () => {
  it('copies official RC device URL for remote device in local mode, never local origin or local tunnel URL', async () => {
    window.history.replaceState(null, '', '/?mTab=devices');
    mountApp(
      (controller) => h(MobileDeviceDetail, { controller, deviceId: REMOTE.device_id }),
      apiStub(
        { enabled: true, state: 'on', url: 'https://code-rc.kimi.com/devices/dev-local-win-02/?rc=1', device_id: 'dev-local-win-02', device_name: '本机 Windows' },
      ),
    );
    await vi.waitFor(() => expect(host.querySelector('.mdd-copy-btn')).not.toBeNull());

    host.querySelector<HTMLButtonElement>('.mdd-copy-btn')!.click();
    await vi.waitFor(() => expect(clipboard.text).toBe('https://code-rc.kimi.com/devices/dev-remote-linux-01/?rc=1'));
    expect(clipboard.text).not.toContain('127.0.0.1');
  });

  it('uses region-specific official relay domain for global accounts', async () => {
    window.history.replaceState(null, '', '/?mTab=devices');
    mountApp(
      (controller) => h(MobileDeviceDetail, { controller, deviceId: REMOTE.device_id }),
      apiStub({ enabled: false, state: 'off' }, [REMOTE, LOCAL], 'global'),
    );
    await vi.waitFor(() => expect(host.querySelector('.mdd-copy-btn')).not.toBeNull());

    host.querySelector<HTMLButtonElement>('.mdd-copy-btn')!.click();
    await vi.waitFor(() =>
      expect(clipboard.text).toBe('https://code-rc.kimi.ai/devices/dev-remote-linux-01/?rc=1'),
    );
  });
});
