// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';

vi.mock('../../src/renderer/lib/remoteControlQr', () => ({ createRemoteControlQrDataUrl: async () => 'data:image/png;base64,' }));

import type { RemoteControlStatus } from '../../src/renderer/core/api';
import type { RcDevice } from '../../src/renderer/core/lib';
import { useConfirmDialog } from '../../src/renderer/client/composables';
import { ConfirmDialogHost } from '../../src/renderer/features';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';
import RemoteControlPanel from '../../src/renderer/components/remote-control/RemoteControlPanel.vue';
import { useRemoteControl, type RemoteControlApi } from '../../src/renderer/composables/useRemoteControl';

const device = (id: string, alias: string, online: boolean): RcDevice => ({
  device_id: id,
  alias,
  status: online ? 'online' : 'offline',
  platform: 'darwin',
  client_version: 'Kimi Code/1.0.0',
  local_base_url: 'http://127.0.0.1:58627',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  last_remote_access_at: '2026-01-01T00:00:00.000Z',
});

const status = (enabled: boolean): RemoteControlStatus => ({
  enabled,
  state: enabled ? 'on' : 'off',
  url: enabled ? 'https://rc.example.test/devices/laptop/' : undefined,
  device_id: enabled ? 'laptop' : undefined,
});

const makeApi = (enabled: boolean) => ({
  getRemoteControlStatus: vi.fn(async () => status(enabled)),
  setRemoteControlEnabled: vi.fn(async (next: boolean) => status(next)),
  listRemoteControlDevices: vi.fn(async () => ({
    devices: [device('laptop', 'Laptop', true), device('office', 'Office Mac', true), device('old', 'Old PC', false)],
    max_devices: 3,
  })),
  renameRemoteControlDevice: vi.fn(async () => {}),
  deactivateRemoteControlDevice: vi.fn(async (_id: string) => {}),
  deleteRemoteControlDevice: vi.fn(async (_id: string) => {}),
}) satisfies RemoteControlApi;

const { t } = createKimiI18n({ locale: 'en' }).global;
const onLogin = vi.fn<() => void>();
let app: App | undefined;
let activeController: ReturnType<typeof useRemoteControl> | undefined;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) await nextTick();
};
const button = (name: string, root: ParentNode = document): HTMLButtonElement => {
  const found = [...root.querySelectorAll<HTMLButtonElement>('button')].filter(
    (el) => (el.getAttribute('aria-label') ?? el.textContent?.trim()) === name,
  );
  if (found.length !== 1) throw new Error(`Found ${found.length} buttons named ${name}`);
  return found[0]!;
};
const remoteSwitch = (): HTMLButtonElement => {
  const found = document.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${t('remoteControl.title')}"]`);
  if (found === null) throw new Error('The remote control switch is missing');
  return found;
};
const restoreSwitch = (): HTMLButtonElement => {
  const found = document.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${t('remoteControl.restoreState')}"]`);
  if (found === null) throw new Error('The restore switch is missing');
  return found;
};

async function mount(
  options: { enabled: boolean; signedIn: boolean },
  configure?: (api: ReturnType<typeof makeApi>) => void,
): Promise<ReturnType<typeof makeApi>> {
  onLogin.mockReset();
  const api = makeApi(options.enabled);
  configure?.(api);
  const host = document.createElement('div');
  document.body.append(host);
  app = createApp(
    defineComponent(() => {
      const controller = useRemoteControl(api);
      activeController = controller;
      return () => [h(RemoteControlPanel, { controller, signedIn: options.signedIn, onLogin }), h(ConfirmDialogHost)];
    }),
  );
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, () => ({ render: () => h('svg') }));
  app.mount(host);
  await flush();
  return api;
}

const deviceRow = (alias: string): HTMLElement => {
  const row = [...document.querySelectorAll<HTMLElement>('.rc-device')].find((el) =>
    el.textContent?.includes(alias),
  );
  if (row === undefined) throw new Error(`No device ${alias}`);
  return row;
};

async function openDeviceMenu(alias: string, action: 'rename' | 'deactivate' | 'delete'): Promise<void> {
  button(t('remoteControl.deviceMenu'), deviceRow(alias)).click();
  await flush();
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (el) => el.textContent?.trim() === t(`remoteControl.${action}`),
  );
  if (item === undefined) throw new Error(`No ${action} for ${alias}`);
  item.click();
  await flush();
}

const askToRemove = (alias: string, action: 'deactivate' | 'delete'): Promise<void> =>
  openDeviceMenu(alias, action);

afterEach(() => {
  useConfirmDialog().settle(false);
  app?.unmount();
  app = undefined;
  activeController = undefined;
  document.body.innerHTML = '';
});

describe('the remote control switch', () => {
  it('turns remote control on and off again', async () => {
    const api = await mount({ enabled: false, signedIn: true });

    remoteSwitch().click();
    await vi.waitFor(() => expect(remoteSwitch().getAttribute('aria-checked')).toBe('true'));
    expect(api.setRemoteControlEnabled).toHaveBeenLastCalledWith(true);

    remoteSwitch().click();
    await vi.waitFor(() => expect(remoteSwitch().getAttribute('aria-checked')).toBe('false'));
    expect(api.setRemoteControlEnabled).toHaveBeenLastCalledWith(false);
    expect(onLogin).not.toHaveBeenCalled();
  });

  it('ignores clicks on the row text and toggles only from the switch itself', async () => {
    const api = await mount({ enabled: false, signedIn: true });
    const row = remoteSwitch().closest('.settings-row');
    if (row === null) throw new Error('The remote control switch row is missing');
    const title = [...row.querySelectorAll<HTMLElement>('div')].find(
      (el) => el.textContent?.trim() === t('remoteControl.title'),
    );
    if (title === undefined) throw new Error('The remote control row title is missing');

    title.click();
    await Promise.resolve();
    expect(api.setRemoteControlEnabled).not.toHaveBeenCalled();

    remoteSwitch().click();
    await vi.waitFor(() => expect(api.setRemoteControlEnabled).toHaveBeenLastCalledWith(true));
  });

  it('disables the switch when the first status load fails and re-enables it after a retry', async () => {
    const api = await mount({ enabled: false, signedIn: true }, (stub) => {
      stub.getRemoteControlStatus
        .mockRejectedValueOnce(new Error('daemon unreachable'))
        .mockResolvedValue(status(false));
    });

    expect(document.querySelector('.rcp')?.textContent).toContain(t('remoteControl.statusLoadFailed'));
    expect(remoteSwitch().disabled).toBe(true);
    expect(restoreSwitch().disabled).toBe(false);

    button(t('remoteControl.retry')).click();
    await vi.waitFor(() => expect(remoteSwitch().disabled).toBe(false));
    expect(api.getRemoteControlStatus).toHaveBeenCalledTimes(2);

    remoteSwitch().click();
    await vi.waitFor(() => expect(api.setRemoteControlEnabled).toHaveBeenLastCalledWith(true));
  });

  it('keeps the switch usable when a later status refresh fails', async () => {
    const api = await mount({ enabled: true, signedIn: true });
    api.getRemoteControlStatus.mockRejectedValueOnce(new Error('relay unreachable'));

    await activeController!.loadStatus();
    await flush();

    expect(document.querySelector('.rcp')?.textContent).toContain(t('remoteControl.statusLoadFailed'));
    expect(remoteSwitch().getAttribute('aria-checked')).toBe('true');
    expect(remoteSwitch().disabled).toBe(false);

    remoteSwitch().click();
    await vi.waitFor(() => expect(api.setRemoteControlEnabled).toHaveBeenLastCalledWith(false));
  });

  it('asks a signed-out user to sign in instead of turning it on', async () => {
    const api = await mount({ enabled: false, signedIn: false });

    remoteSwitch().click();
    await flush();
    expect(onLogin).toHaveBeenCalledTimes(1);
    expect(api.setRemoteControlEnabled).not.toHaveBeenCalled();
  });
});

describe('removing a remote control device', () => {
  const dialog = (): HTMLElement => {
    const found = [...document.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"]')];
    if (found.length !== 1) throw new Error(`Found ${found.length} dialogs`);
    return found[0]!;
  };

  it('stops an online device after the user confirms, leaving the others alone', async () => {
    const api = await mount({ enabled: true, signedIn: true });
    await askToRemove('Office Mac', 'deactivate');
    expect(dialog().textContent).toContain(t('remoteControl.deactivateTitle', { name: 'Office Mac' }));
    expect(api.deactivateRemoteControlDevice).not.toHaveBeenCalled();

    button(t('remoteControl.deactivate'), dialog()).click();
    await vi.waitFor(() => expect(api.deactivateRemoteControlDevice).toHaveBeenCalledExactlyOnceWith('office'));
    expect(api.deleteRemoteControlDevice).not.toHaveBeenCalled();
  });

  it('deletes an offline device after the user confirms', async () => {
    const api = await mount({ enabled: true, signedIn: true });
    await askToRemove('Old PC', 'delete');
    expect(dialog().textContent).toContain(t('remoteControl.deleteTitle', { name: 'Old PC' }));

    button(t('remoteControl.delete'), dialog()).click();
    await vi.waitFor(() => expect(api.deleteRemoteControlDevice).toHaveBeenCalledExactlyOnceWith('old'));
    expect(api.deactivateRemoteControlDevice).not.toHaveBeenCalled();
  });

  it('keeps the device when the user cancels', async () => {
    const api = await mount({ enabled: true, signedIn: true });
    await askToRemove('Office Mac', 'deactivate');
    button(t('remoteControl.cancel'), dialog()).click();
    await flush();

    expect(useConfirmDialog().current.value).toBeNull();
    expect(api.deactivateRemoteControlDevice).not.toHaveBeenCalled();
    expect(api.deleteRemoteControlDevice).not.toHaveBeenCalled();
  });

  it('says why when the device could not be stopped', async () => {
    const api = await mount({ enabled: true, signedIn: true });
    api.deactivateRemoteControlDevice.mockRejectedValue(new Error('The cloud is unavailable'));
    await askToRemove('Office Mac', 'deactivate');
    button(t('remoteControl.deactivate'), dialog()).click();
    await vi.waitFor(() => expect(document.querySelector('.rcp')?.textContent).toContain('The cloud is unavailable'));
  });
});

describe('renaming a remote control device', () => {
  it('tells the user when renaming fails and keeps the editor open', async () => {
    const api = await mount({ enabled: true, signedIn: true });
    api.renameRemoteControlDevice.mockRejectedValueOnce(new Error('cloud unavailable'));

    const row = deviceRow('Office Mac');
    await openDeviceMenu('Office Mac', 'rename');
    const input = row.querySelector<HTMLInputElement>('input');
    if (input === null) throw new Error('The rename input is missing');
    input.value = 'Studio Mac';
    input.dispatchEvent(new Event('input'));
    await flush();
    row.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));

    await vi.waitFor(() =>
      expect(document.querySelector('.rcp')?.textContent).toContain(t('remoteControl.renameFailed')),
    );
    expect(api.renameRemoteControlDevice).toHaveBeenCalledExactlyOnceWith('office', 'Studio Mac');
    expect(row.querySelector<HTMLInputElement>('input')?.value).toBe('Studio Mac');
  });
});

describe('remote control already running in another process', () => {
  const openConflict = async (): Promise<ReturnType<typeof makeApi>> => {
    const api = await mount({ enabled: false, signedIn: true });
    api.setRemoteControlEnabled.mockRejectedValueOnce({
      name: 'DaemonApiError',
      code: 40928,
      message: 'Remote Control is already running',
      details: {
        pid: 65733,
        local_origin: 'http://127.0.0.1:58627',
        device_id: 'laptop',
        url: 'https://rc.example.test/devices/laptop/',
        started_at: 1_700_000_000_000,
      },
    });
    remoteSwitch().click();
    await vi.waitFor(() => button(t('remoteControl.takeover')));
    return api;
  };

  it('takes over: stops the other process and turns remote control on here', async () => {
    const api = await openConflict();
    button(t('remoteControl.takeover')).click();

    await vi.waitFor(() => expect(remoteSwitch().getAttribute('aria-checked')).toBe('true'));
    expect(api.deactivateRemoteControlDevice).toHaveBeenCalledExactlyOnceWith('laptop');
    expect(document.querySelector('.rcp-conflict')).toBeNull();
  });

  it('leaves the other process running when the user keeps it', async () => {
    const api = await openConflict();
    button(t('remoteControl.continueUsing')).click();
    await flush();

    expect(api.deactivateRemoteControlDevice).not.toHaveBeenCalled();
    expect(remoteSwitch().getAttribute('aria-checked')).toBe('false');
    expect(document.querySelector('.rcp-conflict')).toBeNull();
  });
});
