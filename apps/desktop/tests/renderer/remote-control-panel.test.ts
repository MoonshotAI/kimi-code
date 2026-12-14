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

describe('RemoteControlPanel switches', () => {
  it('keeps a static accessible name and toggles once when clicking the row title', async () => {
    const api: RemoteControlApi = {
      getRemoteControlStatus: vi.fn(async () => status(false)),
      setRemoteControlEnabled: vi.fn(async (enabled: boolean) => status(enabled)),
      listRemoteControlDevices: vi.fn(async () => ({ devices: [], max_devices: 3 })),
      renameRemoteControlDevice: vi.fn(async () => {}),
      deactivateRemoteControlDevice: vi.fn(async () => {}),
      deleteRemoteControlDevice: vi.fn(async () => {}),
    };
    const controller = useRemoteControl(api);
    host = document.createElement('div');
    document.body.append(host);
    app = createApp(RemoteControlPanel, { controller, signedIn: true });
    app.use(createI18n({ legacy: false, locale: 'zh', messages: { zh: { remoteControl: zh, common: { cancel: '取消', confirm: '确认', loading: '加载中' } } } }));
    app.mount(host);
    await vi.waitFor(() => expect(host!.querySelectorAll('[role="switch"]').length).toBe(2));

    const mainSwitch = host.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(mainSwitch.getAttribute('aria-label')).toBe('远程控制');
    expect(mainSwitch.getAttribute('aria-checked')).toBe('false');

    host.querySelector<HTMLElement>('.rcp-row__title')!.click();
    await vi.waitFor(() => expect(mainSwitch.getAttribute('aria-checked')).toBe('true'));

    expect(api.setRemoteControlEnabled).toHaveBeenCalledTimes(1);
    expect(api.setRemoteControlEnabled).toHaveBeenCalledWith(true);
    expect(mainSwitch.getAttribute('aria-label')).toBe('远程控制');
  });
});
