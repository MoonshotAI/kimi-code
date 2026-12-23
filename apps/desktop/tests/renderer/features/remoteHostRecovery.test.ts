// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';
import type { AppHost, AppHostDefinition, KimiWebApi } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client';
import { useConfirmDialog } from '../../../src/renderer/client/composables';
import { clientPinia, hostsStore } from '../../../src/renderer/client/stores';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing';
import ConfirmDialogHost from '../../../src/renderer/features/dialogs/ConfirmDialogHost.vue';
import HostsPanel from '../../../src/renderer/features/settings/HostsPanel.vue';
import { cleanup, getByRole, msg, press, queryByRole, render, screen, settle, textOf } from './helpers/dom';

let saved: AppHost[];
const api = {
  listHosts: vi.fn<KimiWebApi['listHosts']>(),
  listHostSshConfig: vi.fn<KimiWebApi['listHostSshConfig']>(),
  putHost: vi.fn<KimiWebApi['putHost']>(),
  deleteHost: vi.fn<KimiWebApi['deleteHost']>(),
  connectHost: vi.fn<KimiWebApi['connectHost']>(),
  testHost: vi.fn<KimiWebApi['testHost']>(),
};

const Page = defineComponent({ setup: () => () => [h(HostsPanel), h(ConfirmDialogHost)] });

async function open(): Promise<void> {
  initClientApi(createFakeKimiWebApi(api));
  render(Page, {}, { plugins: [clientPinia] });
  await settle(8);
}

const row = (id: string) => document.querySelector<HTMLElement>(`[data-host-id="${id}"]`)!;
const switchOf = (name: string) =>
  screen.getByRole('switch', { name: msg('settings.hosts.enabledLabel', { name }) });
const click = async (scope: ParentNode, name: string): Promise<void> => {
  getByRole(scope, 'button', { name }).click();
  await settle(8);
};
const lastDialog = () => screen.getAllByRole('dialog').at(-1)!;

beforeEach(() => {
  vi.resetAllMocks();
  saved = [
    { id: 'build', host: 'dev@build.example.com', name: 'build', status: 'disconnected' },
    { id: 'gpu', host: 'dev@gpu.example.com', name: 'gpu', status: 'disconnected' },
  ];
  api.listHosts.mockImplementation(async () => saved);
  api.listHostSshConfig.mockResolvedValue({ configPath: '', exists: false, hosts: [] });
  api.putHost.mockImplementation(async (id: string, definition: AppHostDefinition) => {
    saved = saved.map((host) => (host.id === id ? { ...host, ...definition } : host));
  });
  api.deleteHost.mockImplementation(async (id: string) => {
    saved = saved.filter((host) => host.id !== id);
  });
  api.connectHost.mockImplementation(async (id: string) => saved.find((host) => host.id === id)!);
});

afterEach(() => {
  useConfirmDialog().settle(false);
  cleanup();
  hostsStore().applySnapshot([]);
  hostsStore().loaded = false;
  resetClientApi();
});

it('adds a computer from the SSH config and offers only those not added yet', async () => {
  api.listHostSshConfig.mockResolvedValue({ configPath: '/home/dev/.ssh/config', exists: true, hosts: [{ alias: 'dev@gpu.example.com' }, { alias: 'lab' }] });
  let write = (): void => {};
  const written = new Promise<void>((resolve) => { write = resolve; });
  api.putHost.mockImplementation(async (id: string, definition: AppHostDefinition) => {
    await written;
    saved = [...saved, { id, status: 'disconnected', ...definition } as AppHost];
  });
  await open();
  await click(document, msg('settings.hosts.add'));
  expect(screen.getAllByRole('listitem').map((item) => textOf(item))).toEqual([`lab ${msg('settings.hosts.addHost')}`]);
  const offered = screen.getByRole('listitem');
  await click(document, msg('settings.hosts.addHost'));
  press(offered, 'Escape');
  await settle();
  expect(offered.isConnected).toBe(true);
  write();
  await settle(8);
  expect(offered.isConnected).toBe(false);
  expect(api.putHost).toHaveBeenCalledExactlyOnceWith(expect.any(String), { name: 'lab', host: 'lab' });
  expect(switchOf('lab').getAttribute('aria-checked')).toBe('true');
  expect(api.connectHost.mock.calls).toEqual([[saved.at(-1)!.id]]);
});

it('keeps a host on and says so when turning it off could not be saved', async () => {
  await open();
  expect(screen.queryByText(msg('settings.hosts.statusFailed'))).toBeNull();
  api.putHost.mockRejectedValueOnce(new Error('write failed'));
  switchOf('gpu').click();
  await settle(8);
  expect(textOf(screen.getByRole('alert'))).toBe(msg('settings.hosts.saveFailed'));
  expect(switchOf('gpu').getAttribute('aria-checked')).toBe('true');

  switchOf('gpu').click();
  await settle(8);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(switchOf('gpu').getAttribute('aria-checked')).toBe('false');
  expect(switchOf('build').getAttribute('aria-checked')).toBe('true');
  expect(api.putHost).toHaveBeenLastCalledWith('gpu', expect.objectContaining({ host: 'dev@gpu.example.com', enabled: false }));
  expect(api.connectHost).not.toHaveBeenCalled();
});

it('does not connect to a host when turning it on could not be saved', async () => {
  saved = saved.map((host) => (host.id === 'gpu' ? { ...host, enabled: false } : host));
  await open();
  api.putHost.mockRejectedValueOnce(new Error('write failed'));
  switchOf('gpu').click();
  await settle(8);
  expect(textOf(screen.getByRole('alert'))).toBe(msg('settings.hosts.saveFailed'));
  expect(switchOf('gpu').getAttribute('aria-checked')).toBe('false');
  expect(api.connectHost).not.toHaveBeenCalled();

  switchOf('gpu').click();
  await settle(8);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(switchOf('gpu').getAttribute('aria-checked')).toBe('true');
  expect(api.connectHost.mock.calls).toEqual([['gpu']]);
});

it('keeps a host that could not be deleted and removes only that one on the next try', async () => {
  await open();
  const removeGpu = async () => {
    await click(row('gpu'), msg('settings.hosts.options'));
    screen.getByRole('menuitem', { name: msg('settings.hosts.delete') }).click();
    await settle(8);
    expect(textOf(lastDialog())).toContain(msg('settings.hosts.deleteMessage', { name: 'gpu' }));
    await click(lastDialog(), msg('settings.hosts.delete'));
  };
  api.deleteHost.mockRejectedValueOnce(new Error('busy'));
  await removeGpu();
  expect(textOf(screen.getByRole('alert'))).toBe(msg('settings.hosts.deleteFailed'));
  expect(row('gpu')).not.toBeNull();

  await removeGpu();
  expect(api.deleteHost.mock.calls).toEqual([['gpu'], ['gpu']]);
  expect(row('gpu')).toBeNull();
  expect(row('build')).not.toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('leaves the form with Escape without saving, and first stops a running test', async () => {
  await open();
  await click(document, msg('settings.hosts.add'));
  const fields = () => [...document.querySelectorAll<HTMLInputElement>('.re-page input')];
  const fill = async () => {
    for (const [index, value] of ['devbox', 'dev@box.example.com'].entries()) {
      fields()[index]!.value = value;
      fields()[index]!.dispatchEvent(new Event('input', { bubbles: true }));
    }
    await settle();
  };
  await fill();
  let signal: AbortSignal | undefined;
  api.testHost.mockImplementationOnce((_definition, options) => {
    signal = options?.signal;
    return new Promise(() => {});
  });
  await click(document, msg('settings.hosts.save'));
  screen.getByText(msg('settings.hosts.testing'));
  expect(api.testHost.mock.calls[0]![0]).toEqual(expect.objectContaining({ name: 'devbox', host: 'dev@box.example.com' }));

  press(fields()[0]!, 'x');
  await settle();
  expect(signal?.aborted).toBe(false);
  expect(press(fields()[0]!, 'Escape').defaultPrevented).toBe(true);
  await settle();
  expect(signal?.aborted).toBe(true);
  expect(screen.queryByText(msg('settings.hosts.testing'))).toBeNull();
  expect(fields()[1]!.value).toBe('dev@box.example.com');

  press(fields()[0]!, 'x');
  fields()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true }));
  await settle();
  expect(fields()[1]!.value).toBe('dev@box.example.com');
  expect(press(fields()[0]!, 'Escape').defaultPrevented).toBe(true);
  await settle();
  expect(fields()).toEqual([]);
  expect(row('build')).not.toBeNull();
  expect(api.putHost).not.toHaveBeenCalled();
  expect(press(row('build'), 'Escape').defaultPrevented).toBe(false);
  await settle();
  expect(row('gpu')).not.toBeNull();
});

it('closes only the question when Escape answers it on the edit page', async () => {
  await open();
  await click(row('gpu'), msg('settings.hosts.options'));
  screen.getByRole('menuitem', { name: msg('settings.hosts.edit') }).click();
  await settle(8);
  await click(document, msg('settings.hosts.delete'));
  expect(textOf(lastDialog())).toContain(msg('settings.hosts.deleteMessage', { name: 'gpu' }));
  press(document.activeElement ?? document.body, 'Escape');
  await settle(8);
  expect(screen.queryAllByRole('dialog')).toEqual([]);
  expect(document.querySelector<HTMLInputElement>('.re-page input')!.value).toBe('gpu');
  expect(api.deleteHost).not.toHaveBeenCalled();
});

it('warns that the connection status could not be read', async () => {
  api.listHosts.mockRejectedValue(new Error('offline'));
  await open();
  screen.getByText(msg('settings.hosts.statusFailed'));
  expect(queryByRole(document, 'switch')).toBeNull();
});
