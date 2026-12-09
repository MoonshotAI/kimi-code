// @vitest-environment jsdom
import { createApp, effectScope, h, type App, type EffectScope } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import type { RemoteControlStatus } from '@moonshot-ai/app-core/api';
import { configStore, devicesStore, setDevicesHooks } from '@moonshot-ai/app-client/stores';

import RemoteControlPanel from '../../src/renderer/components/remote-control/RemoteControlPanel.vue';
import { useRemoteControl, type RemoteControlApi } from '../../src/renderer/composables/useRemoteControl';

let app: App | undefined;
let scope: EffectScope | undefined;
let host: HTMLDivElement;

function status(enabled: boolean): RemoteControlStatus {
  return {
    enabled,
    state: enabled ? 'on' : 'off',
    url: enabled ? 'https://rc.example.test/devices/this-mac/' : undefined,
    device_id: enabled ? 'this-mac' : undefined,
  };
}

async function mount(enabled: boolean): Promise<void> {
  const api: RemoteControlApi = {
    getRemoteControlStatus: vi.fn(async () => status(enabled)),
    setRemoteControlEnabled: vi.fn(async (next: boolean) => status(next)),
    deactivateRemoteControlDevice: vi.fn(async () => {}),
  };
  scope = effectScope();
  const controller = scope.run(() => useRemoteControl({}, api))!;
  app = createApp({ render: () => h(RemoteControlPanel, { controller, signedIn: true }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.mount(host);
  await vi.waitFor(() => {
    expect(host.querySelector('.rcp-device__name')?.textContent).toBe('studio-mac');
    expect(controller.status.value?.enabled).toBe(enabled);
  });
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  (globalThis as { kimiDesktop?: unknown }).kimiDesktop = {
    getHostName: async () => 'studio-mac',
    getRemoteControlRestoreState: async () => ({ restoreEnabled: true, previousEnabled: false }),
    setRemoteControlRestoreState: async () => {},
    track: vi.fn(),
  };
  configStore().deviceId = 'this-mac';
  setDevicesHooks({ localDeviceId: () => configStore().deviceId });
  devicesStore().registrations = null;
});

afterEach(() => {
  app?.unmount();
  scope?.stop();
  app = undefined;
  scope = undefined;
  host.remove();
  delete (globalThis as { kimiDesktop?: unknown }).kimiDesktop;
  configStore().deviceId = '';
  setDevicesHooks(null);
});

describe('RemoteControlPanel', () => {
  it('heads the card with the name of this computer and explains what allowing control does', async () => {
    await mount(false);

    expect(host.querySelector('.rcp-device__hint')?.textContent).toBe('Shown on your other devices');
    expect(host.querySelector('.rcp-row__hint')?.textContent).toBe(
      'Computers and phones signed in to the same Kimi account can view and work with sessions on this computer',
    );
  });

  it('offers keeping it on after a restart only while control is allowed', async () => {
    await mount(false);
    expect(host.querySelector('.rcp-row--restore')).toBeNull();
    expect(host.querySelector('.rcp-share')).toBeNull();
  });

  it('lists keeping it on under the switch and puts the access link last', async () => {
    await mount(true);

    const restore = host.querySelector('.rcp-row--restore');
    const share = host.querySelector('.rcp-share');
    expect(restore?.textContent).toContain('Keep on after restart');
    expect(share).not.toBeNull();
    expect(restore!.compareDocumentPosition(share!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
