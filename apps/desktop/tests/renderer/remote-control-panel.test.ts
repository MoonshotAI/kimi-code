// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, type App } from 'vue';
import { createI18n } from 'vue-i18n';
import zh from '../../../../packages/app-i18n/src/locales/zh/remoteControl';
import type { RemoteControlStatus } from '@moonshot-ai/app-core/api';
import { useRemoteControl, type RemoteControlApi } from '../../src/renderer/composables/useRemoteControl';
import RemoteControlPanel from '../../src/renderer/components/remote-control/RemoteControlPanel.vue';

let app: App | undefined;
let host: HTMLDivElement | undefined;

afterEach(() => {
  app?.unmount();
  app = undefined;
  host?.remove();
  host = undefined;
});

function status(enabled: boolean): RemoteControlStatus {
  return {
    enabled,
    state: enabled ? 'on' : 'off',
    url: enabled ? 'https://rc.example.test/devices/device-1/' : undefined,
    device_id: enabled ? 'device-1' : undefined,
  };
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((onResolve) => {
    resolve = onResolve;
  });
  return { promise, resolve };
}

async function mountPanel(api: RemoteControlApi): Promise<HTMLDivElement> {
  const controller = useRemoteControl(api);
  host = document.createElement('div');
  document.body.append(host);
  app = createApp(RemoteControlPanel, { controller, signedIn: true });
  app.use(createI18n({ legacy: false, locale: 'zh', messages: { zh: { remoteControl: zh, common: { cancel: '取消', confirm: '确认', loading: '加载中' } } } }));
  app.mount(host);
  await vi.waitFor(() => expect(host!.querySelectorAll('[role="switch"]').length).toBe(2));
  return host;
}

describe('RemoteControlPanel switches', () => {
  it('keeps a static state-style accessible name and shows progress copy while enabling', async () => {
    const pending = deferred<RemoteControlStatus>();
    const api: RemoteControlApi = {
      getRemoteControlStatus: vi.fn(async () => status(false)),
      setRemoteControlEnabled: vi.fn(() => pending.promise),
      listRemoteControlDevices: vi.fn(async () => ({ devices: [], max_devices: 3 })),
      renameRemoteControlDevice: vi.fn(async () => {}),
      deactivateRemoteControlDevice: vi.fn(async () => {}),
      deleteRemoteControlDevice: vi.fn(async () => {}),
    };
    const el = await mountPanel(api);
    const mainSwitch = el.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(mainSwitch.getAttribute('aria-label')).toBe('远程控制');

    mainSwitch.click();
    await vi.waitFor(() => expect(mainSwitch.disabled).toBe(true));
    expect(el.querySelector('.rcp-row__desc')?.textContent).toBe('正在开启…');

    pending.resolve(status(true));
    await vi.waitFor(() => expect(mainSwitch.disabled).toBe(false));
    expect(mainSwitch.getAttribute('aria-label')).toBe('远程控制');
    expect(el.querySelector('.rcp-row__desc')?.textContent).not.toBe('正在开启…');
  });

  it('shows progress copy on the restore row while saving', async () => {
    const pending = deferred<void>();
    (globalThis as { kimiDesktop?: unknown }).kimiDesktop = {
      getRemoteControlRestoreState: vi.fn(async () => ({ restoreEnabled: false, previousEnabled: false })),
      setRemoteControlRestoreState: vi.fn(() => pending.promise),
    };
    const api: RemoteControlApi = {
      getRemoteControlStatus: vi.fn(async () => status(true)),
      setRemoteControlEnabled: vi.fn(async (enabled: boolean) => status(enabled)),
      listRemoteControlDevices: vi.fn(async () => ({ devices: [], max_devices: 3 })),
      renameRemoteControlDevice: vi.fn(async () => {}),
      deactivateRemoteControlDevice: vi.fn(async () => {}),
      deleteRemoteControlDevice: vi.fn(async () => {}),
    };
    const el = await mountPanel(api);
    const restoreSwitch = el.querySelectorAll<HTMLButtonElement>('[role="switch"]')[1]!;
    await vi.waitFor(() => {
      expect(api.listRemoteControlDevices).toHaveBeenCalled();
      expect(restoreSwitch.disabled).toBe(false);
    });
    restoreSwitch.click();
    await vi.waitFor(() => expect(restoreSwitch.disabled).toBe(true));
    expect(el.querySelector('.rcp-restore .rcp-row__desc')?.textContent).toBe('正在保存…');
    pending.resolve();
    await vi.waitFor(() => expect(restoreSwitch.disabled).toBe(false));
    delete (globalThis as { kimiDesktop?: unknown }).kimiDesktop;
  });
});
