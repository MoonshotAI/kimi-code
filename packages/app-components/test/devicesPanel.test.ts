// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import type { AppDevice, AppDeviceDefinition, AppDeviceTestResult, AppSshConfigHosts } from '@moonshot-ai/app-core/api';
import type { RcDevice } from '@moonshot-ai/app-core/lib';
import { useConfirmDialog } from '@moonshot-ai/app-client/composables';
import { authStore, configStore, devicesStore, setDevicesHooks, warningsStore, type DeviceAccount } from '@moonshot-ai/app-client/stores';
import DevicesPanel from '../src/settings/DevicesPanel.vue';
import DeviceTestResult from '../src/settings/DeviceTestResult.vue';

let app: App | undefined;
let host: HTMLDivElement;

const NEW_ID = 'device-a1b2c3d4';

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  vi.spyOn(crypto, 'randomUUID').mockReturnValue('a1b2c3d4-0000-4000-8000-000000000000');
  setDevicesHooks({
    signedIn: () => authStore().signedIn,
    localDeviceId: () => configStore().deviceId,
    pushWarning: (warning) => warningsStore().pushWarning(warning),
    pushOperationFailure: warningsStore().pushOperationFailure,
  });
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  useConfirmDialog().settle(false);
  setDevicesHooks(null);
  authStore().managedProviderStatus = null;
  configStore().deviceId = '';
  const store = devicesStore();
  store.byId = {};
  store.loaded = false;
  store.connecting = {};
  store.providerCopies = {};
  store.accounts = {};
  store.loginDeviceId = null;
  store.settledFailures = {};
  store.registrations = null;
  store.maxDevices = undefined;
  store.registrationsError = null;
  store.registrationsLoading = false;
  store.upgradeRequests = {};
  store.focusDeviceId = null;
  store.addIfEmpty = false;
  host.remove();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

function sshDevice(id: string, extra: Partial<AppDevice> = {}): AppDevice {
  return { id, connection: 'ssh', host: id, status: 'pending', ...extra };
}

function registration(id: string, extra: Partial<RcDevice> = {}): RcDevice {
  return {
    device_id: id,
    alias: id,
    status: 'online',
    platform: 'darwin',
    client_version: 'kimi-code-desktop/1.3.7',
    local_base_url: '',
    created_at: '2026-11-01T00:00:00.000Z',
    updated_at: new Date().toISOString(),
    last_remote_access_at: '',
    ...extra,
  };
}

function failedTest(connectError: string, connectFailure?: AppDeviceTestResult['connectFailure']): AppDeviceTestResult {
  return { connected: false, connectError, connectFailure };
}

function mountPanel(options: {
  devices?: AppDevice[];
  test?: ReturnType<typeof vi.fn>;
  save?: ReturnType<typeof vi.fn>;
  loadSshHosts?: () => Promise<AppSshConfigHosts>;
  openSshConfig?: (path: string) => void;
  connect?: (deviceId: string) => Promise<unknown>;
  connecting?: Record<string, boolean>;
  pickIdentityFile?: (defaultPath?: string) => Promise<string | undefined>;
  createProject?: (deviceId: string) => void;
  copyProviders?: (deviceId: string) => Promise<void>;
  accounts?: Record<string, DeviceAccount>;
  loadAccount?: (deviceId: string) => Promise<void>;
  signIn?: (deviceId: string) => void;
  signOut?: (deviceId: string) => Promise<void>;
  signedIn?: boolean;
  registrations?: RcDevice[] | null;
  maxDevices?: number;
  thisDevice?: boolean;
  onLogin?: () => void;
} = {}) {
  const store = devicesStore();
  if (options.signedIn === true) authStore().managedProviderStatus = 'authenticated';
  configStore().deviceId = 'this-mac';
  store.byId = Object.fromEntries((options.devices ?? []).map((row) => [row.id, row]));
  store.loaded = true;
  store.connecting = options.connecting ?? {};
  store.providerCopies = {};
  store.accounts = options.accounts ?? {};
  store.registrations = options.registrations ?? null;
  store.maxDevices = options.maxDevices;

  const test = options.test ?? vi.fn(async (): Promise<AppDeviceTestResult> => ({ connected: true }));
  const save = options.save ?? vi.fn(async (deviceId: string, definition: AppDeviceDefinition) => {
    const existing = store.byId[deviceId];
    store.byId = {
      ...store.byId,
      [deviceId]: existing === undefined ? { id: deviceId, status: 'pending', ...definition } : { ...existing, ...definition },
    };
  });
  const remove = vi.fn(async (deviceId: string) => {
    const next = { ...store.byId };
    delete next[deviceId];
    store.byId = next;
  });
  const connect = vi.fn(options.connect ?? (async () => undefined));
  const copyProviders = vi.fn(options.copyProviders ?? (async () => undefined));
  const loadAccount = vi.fn(options.loadAccount ?? (async () => undefined));
  const signIn = vi.fn(options.signIn ?? (() => undefined));
  const signOut = vi.fn(options.signOut ?? (async () => undefined));

  vi.spyOn(store, 'load').mockImplementation(async () => store.devices);
  vi.spyOn(store, 'loadSshConfig').mockImplementation(
    options.loadSshHosts ?? (async () => ({ configPath: '', exists: false, hosts: [] })),
  );
  vi.spyOn(store, 'test').mockImplementation((definition, signal) => test(definition, signal));
  vi.spyOn(store, 'save').mockImplementation(save);
  vi.spyOn(store, 'remove').mockImplementation(remove);
  vi.spyOn(store, 'connect').mockImplementation(connect as never);
  vi.spyOn(store, 'copyProviders').mockImplementation(copyProviders);
  vi.spyOn(store, 'loadAccount').mockImplementation(loadAccount);
  vi.spyOn(store, 'openLogin').mockImplementation(signIn);
  vi.spyOn(store, 'signOut').mockImplementation(signOut);
  const loadRegistrations = vi.spyOn(store, 'loadRegistrations').mockResolvedValue();
  const addAccountDevice = vi.spyOn(store, 'addAccountDevice').mockImplementation(async (deviceId) => {
    store.byId = { ...store.byId, [deviceId]: { id: deviceId, connection: 'account', status: 'connecting' } };
  });
  const renameRegistration = vi.spyOn(store, 'renameRegistration').mockResolvedValue();
  const deactivateRegistration = vi.spyOn(store, 'deactivateRegistration').mockResolvedValue();
  const deleteRegistration = vi.spyOn(store, 'deleteRegistration').mockResolvedValue();

  app = createApp({
    render: () => h(DevicesPanel, {
      openSshConfig: options.openSshConfig,
      pickIdentityFile: options.pickIdentityFile,
      createProject: options.createProject,
      onLogin: options.onLogin,
    }, options.thisDevice === true ? { 'this-device': () => h('div', { class: 'this-device-probe' }, 'Remote Control') } : undefined),
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.mount(host);
  return { store, test, save, remove, connect, copyProviders, loadAccount, signIn, signOut, loadRegistrations, addAccountDevice, renameRegistration, deactivateRegistration, deleteRegistration };
}

async function flush(): Promise<void> {
  for (let index = 0; index < 8; index++) await nextTick();
}

async function fillForm(id: string, target: string, identityFile?: string): Promise<void> {
  const inputs = host.querySelectorAll<HTMLInputElement>('.re-page .ui-input');
  const values = identityFile === undefined ? [id, target] : [id, target, identityFile];
  for (const [index, value] of values.entries()) {
    inputs[index]!.value = value;
    inputs[index]!.dispatchEvent(new Event('input'));
  }
  await nextTick();
}

function saveButton(): HTMLButtonElement {
  return host.querySelector<HTMLButtonElement>('.re-foot .re-save')!;
}

async function openSshAdd(): Promise<void> {
  host.querySelector<HTMLButtonElement>('.dp-add')!.click();
  await flush();
}

async function openDraft(name = 'devbox', target = 'dev@example.test'): Promise<void> {
  await flush();
  await openSshAdd();
  await fillForm(name, target);
}

function rowById(id: string): HTMLElement {
  return [...host.querySelectorAll<HTMLElement>('.dr')].find((row) => row.dataset.deviceId === id)!;
}

function rowByName(name: string): HTMLElement {
  return [...host.querySelectorAll<HTMLElement>('.dr')].find((row) => row.querySelector('.dr-name')?.textContent === name)!;
}

function rowNames(): string[] {
  return [...host.querySelectorAll('.dr-name')].map((node) => node.textContent ?? '');
}

function statusParts(row: HTMLElement): string[] {
  return [...row.querySelectorAll('.dr-state, .dr-detail')].map((node) => node.textContent?.trim() ?? '');
}

function groups(): { label: string; names: string[] }[] {
  return [...host.querySelectorAll<HTMLElement>('.dp-group')].map((group) => ({
    label: group.querySelector('.dp-group-label')?.textContent?.trim() ?? '',
    names: [...group.querySelectorAll('.dr-name')].map((node) => node.textContent ?? ''),
  }));
}

async function closeMenus(): Promise<void> {
  if (host.querySelector('.dr-menu') === null) return;
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  await vi.waitFor(() => expect(host.querySelector('.dr-menu')).toBeNull());
}

async function openRowMenu(row: HTMLElement): Promise<HTMLButtonElement[]> {
  await closeMenus();
  row.querySelector<HTMLButtonElement>('.dr-more')!.click();
  await vi.waitFor(() => expect(host.querySelector('.dr-menu')).not.toBeNull());
  await flush();
  return [...host.querySelectorAll<HTMLButtonElement>('.dr-menu .ui-menu-item')];
}

function menuItem(selector: string): HTMLButtonElement | null {
  return host.querySelector<HTMLButtonElement>(`.dr-menu ${selector}`);
}

function menuTexts(items: HTMLButtonElement[]): (string | undefined)[] {
  return items.map((item) => item.textContent?.trim());
}

async function openRowEditor(id: string): Promise<void> {
  await flush();
  await openRowMenu(rowById(id));
  menuItem('.dr-menu-edit')!.click();
  await flush();
}

async function expandFailure(id: string): Promise<void> {
  rowById(id).querySelector<HTMLButtonElement>('.ssh-toggle')!.click();
  await nextTick();
}

describe('DeviceTestResult', () => {
  it.each([
    ['executor_not_found', '.etr-install-command', 'curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash'],
    ['outdated', '.etr-update-command', 'kimi upgrade'],
  ] as const)('copies the recovery command for %s', async (failure, selector, command) => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    app = createApp({ render: () => h(DeviceTestResult, { state: 'failed', endpoint: 'devbox', failure, reason: 'Failed', detail: 'raw' }) });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);

    const button = host.querySelector<HTMLButtonElement>(selector)!;
    button.click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith(command));
    await vi.waitFor(() => expect(button.textContent).toContain('Copied'));
  });
});

describe('DevicesPanel', () => {
  it('tests a new device before saving it and connects right after without copying providers', async () => {
    const { test, save, connect, copyProviders } = mountPanel();
    await flush();
    expect(host.querySelector('.dr')).toBeNull();
    expect(host.querySelector('.re-hosts')).toBeNull();
    await openSshAdd();
    expect(host.querySelectorAll('.re-page .ui-input')).toHaveLength(3);
    await fillForm('devbox', 'dev@example.test', '~/.ssh/devbox_ed25519');
    saveButton().click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    await flush();

    expect(test).toHaveBeenCalledOnce();
    expect(test.mock.invocationCallOrder[0]).toBeLessThan(save.mock.invocationCallOrder[0]!);
    expect(save).toHaveBeenCalledWith(NEW_ID, { connection: 'ssh', name: 'devbox', host: 'dev@example.test', identityFile: '~/.ssh/devbox_ed25519' });
    expect(copyProviders).not.toHaveBeenCalled();
    expect(host.querySelector('.re-page')).toBeNull();
    expect(rowNames()).toEqual(['devbox']);
    expect(rowById(NEW_ID).querySelector('.dr-via')?.textContent).toBe('SSH · dev@example.test');
    await vi.waitFor(() => expect(connect).toHaveBeenCalledExactlyOnceWith(NEW_ID));
  });

  it('saves a host:port target as an ssh:// address', async () => {
    const { test, save } = mountPanel();
    await openDraft('devbox', 'dev@127.0.0.1:2222');
    saveButton().click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());

    expect(test).toHaveBeenCalledWith(expect.objectContaining({ host: 'ssh://dev@127.0.0.1:2222' }), expect.any(AbortSignal));
    expect(save).toHaveBeenCalledWith(NEW_ID, expect.objectContaining({ host: 'ssh://dev@127.0.0.1:2222' }));
  });

  it('keeps the draft and does not save when the test throws', async () => {
    const test = vi.fn(async () => { throw new Error('SSH handshake failed'); });
    const { save } = mountPanel({ test });
    await openDraft('devbox', 'bad.example.test');
    saveButton().click();
    await vi.waitFor(() => expect(test).toHaveBeenCalledOnce());
    await flush();

    expect(save).not.toHaveBeenCalled();
    expect(host.querySelector<HTMLInputElement>('.re-page .ui-input')?.value).toBe('devbox');
    expect(host.querySelector('.re-page [role="alert"]')?.textContent).toContain('SSH handshake failed');
  });

  it('names the outdated remote version and shows the raw error with the hint', async () => {
    const test = vi.fn(async (): Promise<AppDeviceTestResult> => ({
      connected: false,
      remoteVersion: '0.40.0',
      connectError: "error: unknown option '--probe'",
      connectFailure: 'outdated',
    }));
    mountPanel({ test });
    await openDraft();
    saveButton().click();
    await vi.waitFor(() => expect(host.querySelector('.etr-reason')).not.toBeNull());

    expect(host.querySelector('.etr-reason')?.textContent).toContain('0.40.0');
    expect(host.querySelector('.etr-hint')).not.toBeNull();
    expect(host.querySelector('.etr-detail')?.textContent).toContain("unknown option '--probe'");
    expect(host.querySelector('.etr-step')).toBeNull();
  });

  it('offers failure guidance, reconnect, and edit in the expanded row', async () => {
    const { connect } = mountPanel({
      devices: [sshDevice('devbox', { status: 'disconnected', connectError: 'raw', connectFailure: 'authentication_failed' })],
    });
    await flush();

    expect(host.querySelector('.ssh-toggle-text')).not.toBeNull();
    rowById('devbox').querySelector<HTMLButtonElement>('.dr-reconnect')!.click();
    await vi.waitFor(() => expect(connect).toHaveBeenCalledExactlyOnceWith('devbox'));
    await expandFailure('devbox');
    expect(host.querySelector('.ssh-failure .etr-hint')).not.toBeNull();
    expect(host.querySelector('.ssh-failure .dr-reconnect')).toBeNull();
    host.querySelector<HTMLButtonElement>('.ssh-failure .ssh-edit')!.click();
    await flush();
    expect(host.querySelector('.re-page-title')?.textContent).toContain('devbox');
  });

  it('renames a device without testing it, and omits the name when an unnamed device is unchanged', async () => {
    const { save, test } = mountPanel({
      devices: [sshDevice('devbox', { host: 'old.example.test', remoteBin: '/opt/kimi' }), sshDevice('other')],
    });
    await openRowEditor('devbox');
    saveButton().click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]![1].name).toBeUndefined();

    await openRowEditor('devbox');
    expect(host.querySelector('.re-page-title')?.textContent).toContain('devbox');
    const name = host.querySelector<HTMLInputElement>('.re-page .ui-input')!;
    name.value = 'Build box';
    name.dispatchEvent(new Event('input'));
    await nextTick();
    saveButton().click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));

    expect(test).not.toHaveBeenCalled();
    expect(save).toHaveBeenLastCalledWith('devbox', { connection: 'ssh', name: 'Build box', host: 'old.example.test', remoteBin: '/opt/kimi' });
    await flush();
    expect(rowById('devbox').querySelector('.dr-name')?.textContent).toBe('Build box');
  });

  it('checks a new name against the names of other devices, not their ids', async () => {
    mountPanel({
      devices: [
        sshDevice('device-11111111', { name: 'Build box', host: 'a.example.test' }),
        sshDevice('plain', { host: 'b.example.test' }),
      ],
    });
    await openDraft('Build box', 'c.example.test');

    expect(saveButton().disabled).toBe(true);
    await fillForm('plain', 'c.example.test');
    expect(saveButton().disabled).toBe(true);
    await fillForm('device-11111111', 'c.example.test');
    expect(saveButton().disabled).toBe(false);
    await fillForm('local', 'c.example.test');
    expect(saveButton().disabled).toBe(false);
  });

  it('generates another id when the first one is taken', async () => {
    vi.spyOn(crypto, 'randomUUID')
      .mockReturnValueOnce('11111111-0000-4000-8000-000000000000')
      .mockReturnValueOnce('22222222-0000-4000-8000-000000000000');
    const { save } = mountPanel({ devices: [sshDevice('device-11111111', { host: 'a.example.test' })] });
    await openDraft('second', 'b.example.test');
    saveButton().click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledWith('device-22222222', expect.objectContaining({ name: 'second' })));
  });

  it('deletes a device after confirmation', async () => {
    const { remove } = mountPanel({
      devices: [sshDevice('devbox', { name: 'Build box', host: 'dev@example.test' }), sshDevice('other')],
    });
    await flush();
    await openRowMenu(rowById('devbox'));
    menuItem('.dr-menu-delete')!.click();
    await vi.waitFor(() => expect(useConfirmDialog().current.value?.message).toContain('Build box'));
    useConfirmDialog().settle(true);
    await vi.waitFor(() => expect(remove).toHaveBeenCalledExactlyOnceWith('devbox'));
    await flush();
    expect(rowNames()).toEqual(['other']);
  });
});

describe('DevicesPanel status', () => {
  it('stops using devices without dropping their settings or reconnecting failed ones', async () => {
    const { save, connect } = mountPanel({
      devices: [
        sshDevice('devbox', { host: 'dev@example.test', identityFile: '~/.ssh/id', status: 'ready' }),
        sshDevice('flaky', { host: 'flaky@example.test', status: 'disconnected', connectError: 'connect timed out', connectFailure: 'connect_timeout' }),
      ],
    });
    await flush();
    expect(groups()).toEqual([{ label: 'In use', names: ['devbox', 'flaky'] }]);

    await openRowMenu(rowById('devbox'));
    menuItem('.dr-menu-stop')!.click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save).toHaveBeenCalledWith('devbox', { connection: 'ssh', host: 'dev@example.test', identityFile: '~/.ssh/id', enabled: false });

    await flush();
    await openRowMenu(rowById('flaky'));
    menuItem('.dr-menu-stop')!.click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save).toHaveBeenLastCalledWith('flaky', { connection: 'ssh', host: 'flaky@example.test', enabled: false });
    expect(connect).not.toHaveBeenCalled();

    await flush();
    expect(groups()).toEqual([{ label: 'Not in use', names: ['devbox', 'flaky'] }]);
    expect(host.querySelectorAll('.dr--dimmed')).toHaveLength(2);
    expect(host.querySelectorAll('.dr-use')).toHaveLength(2);
    expect(host.querySelector('.dr-reconnect')).toBeNull();
    expect(host.querySelector('.ssh-toggle')).toBeNull();
  });

  it('connects as soon as a device is put to use and keeps it in use when the connection fails', async () => {
    const { save, connect } = mountPanel({
      devices: [sshDevice('devbox', {
        host: 'dev@example.test',
        enabled: false,
        status: 'disconnected',
        connectError: 'ssh: connect to host dev port 22: Connection refused',
        connectFailure: 'connection_refused',
      })],
    });
    await flush();
    expect(host.querySelector('.ssh-toggle--failure')).toBeNull();
    expect(host.querySelector('.dr-reconnect')).toBeNull();
    host.querySelector<HTMLButtonElement>('.dr-use')!.click();
    await vi.waitFor(() => expect(connect).toHaveBeenCalledExactlyOnceWith('devbox'));

    expect(save).toHaveBeenCalledWith('devbox', { connection: 'ssh', host: 'dev@example.test' });
    expect(save.mock.calls[0]![1].enabled).toBeUndefined();
    await flush();
    expect(host.querySelector('.ssh-toggle--failure')).not.toBeNull();
    expect(groups()).toEqual([{ label: 'In use', names: ['devbox'] }]);
    expect(host.querySelector('.dr--dimmed')).toBeNull();
    expect(host.querySelector('.dr-use')).toBeNull();

    host.querySelector<HTMLButtonElement>('.dr-reconnect')!.click();
    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(2));
    expect(save).toHaveBeenCalledOnce();
  });
});

describe('DevicesPanel SSH config hosts', () => {
  const hosts: AppSshConfigHosts = {
    configPath: '/home/me/.ssh/config',
    exists: true,
    hosts: [
      { alias: 'devbox' },
      { alias: 'gpu', hostName: 'gpu.example.test', user: 'me', port: 2222 },
      { alias: 'staging' },
    ],
  };

  function hostRow(alias: string): HTMLElement {
    return [...host.querySelectorAll<HTMLElement>('.re-host')].find((row) => row.querySelector('.re-host-name')?.textContent === alias)!;
  }

  function hostNames(): (string | null | undefined)[] {
    return [...host.querySelectorAll('.re-host .re-host-name')].map((node) => node.textContent);
  }

  function sourceTabs(): NodeListOf<HTMLButtonElement> {
    return host.querySelectorAll<HTMLButtonElement>('.re-hosts-head [role="tab"]');
  }

  async function mountHosts(options: Parameters<typeof mountPanel>[0] = {}) {
    const mounted = mountPanel({ devices: [sshDevice('devbox')], loadSshHosts: async () => hosts, ...options });
    await flush();
    expect(host.querySelector('.re-hosts')).toBeNull();
    await openSshAdd();
    await vi.waitFor(() => expect(host.querySelector('.re-host')).not.toBeNull());
    return mounted;
  }

  it('lists unconfigured hosts on the add page and shows the target only when it differs', async () => {
    const openSshConfig = vi.fn();
    await mountHosts({ openSshConfig });

    expect(hostNames()).toEqual(['gpu', 'staging']);
    expect(hostRow('gpu').querySelector('.re-host-target')?.textContent).toBe('me@gpu.example.test:2222');
    expect(hostRow('staging').querySelector('.re-host-target')).toBeNull();
    host.querySelector<HTMLButtonElement>('.re-hosts-open')!.click();
    expect(openSshConfig).toHaveBeenCalledExactlyOnceWith('/home/me/.ssh/config');
  });

  it('keeps every configured host out of the list after navigating away and back', async () => {
    await mountHosts();
    host.querySelector<HTMLButtonElement>('.re-nav')!.click();
    await flush();
    await openRowEditor('devbox');
    host.querySelector<HTMLButtonElement>('.re-nav')!.click();
    await flush();
    await openSshAdd();
    expect(hostNames()).toEqual(['gpu', 'staging']);

    expect(host.querySelector('.re-page-head .ui-button')).toBeNull();
    expect(sourceTabs()).toHaveLength(2);
    sourceTabs()[1]!.click();
    await nextTick();
    expect(host.querySelector('.re-hosts')).toBeNull();
    await fillForm('draft', 'draft@example.test');
    sourceTabs()[0]!.click();
    await nextTick();
    expect(hostNames()).toEqual(['gpu', 'staging']);
    sourceTabs()[1]!.click();
    await nextTick();
    expect(host.querySelector<HTMLInputElement>('.re-page .ui-input')?.value).toBe('draft');
    host.querySelector<HTMLButtonElement>('.re-nav')!.click();
    await flush();
    expect(host.querySelector('.re-page')).toBeNull();
    expect(host.querySelector('.re-hosts')).toBeNull();
    expect(rowNames()).toEqual(['devbox']);
  });

  it('adds a host in one click by saving it and connecting, without testing first', async () => {
    const { save, test, connect } = await mountHosts();

    hostRow('gpu').querySelector<HTMLButtonElement>('.re-host-add')!.click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledWith(NEW_ID, { connection: 'ssh', name: 'gpu', host: 'gpu' }));
    await flush();

    expect(test).not.toHaveBeenCalled();
    expect(connect).toHaveBeenCalledExactlyOnceWith(NEW_ID);
    expect(host.querySelector('.re-hosts')).toBeNull();
    expect(rowNames()).toEqual(['devbox', 'gpu']);
    expect(host.querySelector('.re-page')).toBeNull();
    await openSshAdd();
    expect(hostNames()).toEqual(['staging']);
  });

  it('avoids a device name that is already taken', async () => {
    const { save } = await mountHosts({ devices: [sshDevice('other', { name: 'gpu', host: 'other' })] });
    hostRow('gpu').querySelector<HTMLButtonElement>('.re-host-add')!.click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledWith(NEW_ID, expect.objectContaining({ name: 'gpu-2', host: 'gpu' })));
  });

  it('auto-expands a failed added device in its row with reconnect and edit actions', async () => {
    const save = vi.fn(async (deviceId: string, definition: AppDeviceDefinition) => {
      devicesStore().byId = {
        ...devicesStore().byId,
        [deviceId]: { id: deviceId, ...definition, status: 'disconnected', connectError: 'Permission denied (publickey)', connectFailure: 'authentication_failed' },
      };
    });
    await mountHosts({ save });
    hostRow('gpu').querySelector<HTMLButtonElement>('.re-host-add')!.click();
    await vi.waitFor(() => expect(host.querySelector('.ssh-failure .etr-hint')).not.toBeNull());
    expect(rowById(NEW_ID).querySelector('.dr-reconnect')).not.toBeNull();
    host.querySelector<HTMLButtonElement>('.ssh-failure .ssh-edit')!.click();
    await flush();
    const inputs = host.querySelectorAll<HTMLInputElement>('.re-page .ui-input');
    expect(inputs[0]!.value).toBe('gpu');
    expect(inputs[1]!.value).toBe('gpu');
  });

  it('adds one host at a time', async () => {
    let finish: () => void = () => undefined;
    const save = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    await mountHosts({ save });

    hostRow('gpu').querySelector<HTMLButtonElement>('.re-host-add')!.click();
    await flush();
    expect(hostRow('staging').querySelector<HTMLButtonElement>('.re-host-add')!.disabled).toBe(true);
    hostRow('staging').querySelector<HTMLButtonElement>('.re-host-add')!.click();
    await flush();
    expect(save).toHaveBeenCalledOnce();

    finish();
    await flush();
    await openSshAdd();
    expect(hostRow('staging').querySelector<HTMLButtonElement>('.re-host-add')!.disabled).toBe(false);
  });

  it('reports a read failure on the add page and reads again on request', async () => {
    const loadSshHosts = vi.fn<() => Promise<AppSshConfigHosts>>()
      .mockResolvedValueOnce(hosts)
      .mockRejectedValueOnce(new Error('nope'))
      .mockResolvedValueOnce(hosts);
    await mountHosts({ loadSshHosts });

    host.querySelector<HTMLButtonElement>('.re-hosts-refresh')!.click();
    await vi.waitFor(() => expect(host.querySelector('.re-hosts-note')).not.toBeNull());

    host.querySelector<HTMLButtonElement>('.re-hosts-refresh')!.click();
    await vi.waitFor(() => expect(hostNames()).toEqual(['gpu', 'staging']));
    expect(loadSshHosts).toHaveBeenCalledTimes(3);
  });

  it('goes straight to the form when the SSH config cannot be read', async () => {
    mountPanel({ devices: [sshDevice('devbox')], loadSshHosts: async () => { throw new Error('nope'); } });
    await flush();

    await openSshAdd();
    await vi.waitFor(() => expect(host.querySelector('.re-page .ui-input')).not.toBeNull());
    expect(host.querySelector('.re-hosts')).toBeNull();
  });

  it('opens the host picker first when ~/.ssh/config has hosts to add', async () => {
    mountPanel({ loadSshHosts: async () => hosts });
    await flush();
    expect(hostNames()).toEqual([]);

    await openSshAdd();
    expect(host.querySelector('.re-nav')).not.toBeNull();
    expect(hostNames()).toEqual(['devbox', 'gpu', 'staging']);
    expect(sourceTabs()).toHaveLength(2);
    sourceTabs()[1]!.click();
    await nextTick();
    expect(host.querySelectorAll('.re-page .ui-input')).toHaveLength(3);
    expect(host.querySelectorAll('.re-foot-actions .ui-button')).toHaveLength(2);
  });

  it('keeps the source switcher visible with an empty state and reload button when ~/.ssh/config is missing or fully added', async () => {
    const loadSshHosts = vi.fn<() => Promise<AppSshConfigHosts>>()
      .mockResolvedValueOnce({ configPath: '/home/me/.ssh/config', exists: false, hosts: [] })
      .mockResolvedValueOnce({ configPath: '/home/me/.ssh/config', exists: true, hosts: [{ alias: 'devbox' }] });
    mountPanel({ devices: [sshDevice('devbox')], loadSshHosts });
    await flush();

    await openSshAdd();
    expect(sourceTabs()).toHaveLength(2);
    sourceTabs()[0]!.click();
    await nextTick();
    expect(host.querySelector('.re-hosts-note')?.textContent).toContain('No ~/.ssh/config found');

    host.querySelector<HTMLButtonElement>('.re-hosts-refresh')!.click();
    await vi.waitFor(() => expect(host.querySelector('.re-hosts-note')?.textContent).toContain('All hosts from ~/.ssh/config'));
  });

  it('picks an identity file starting in the SSH config folder', async () => {
    const pickIdentityFile = vi.fn(async () => '/home/me/.ssh/work_ed25519');
    mountPanel({
      loadSshHosts: async () => ({ configPath: '/home/me/.ssh/config', exists: true, hosts: [] }),
      pickIdentityFile,
    });
    await flush();

    await openSshAdd();
    [...host.querySelectorAll<HTMLButtonElement>('.re-page .ui-button')].find((button) => button.textContent?.includes('Choose'))!.click();
    await vi.waitFor(() => expect(pickIdentityFile).toHaveBeenCalledExactlyOnceWith('/home/me/.ssh'));
    await flush();
    expect(host.querySelectorAll<HTMLInputElement>('.re-page .ui-input')[2]!.value).toBe('/home/me/.ssh/work_ed25519');
  });
});

describe('DevicesPanel navigation and row actions', () => {
  it('opens the add page for a focus request when there is no SSH device and consumes the request', async () => {
    const { store } = mountPanel({
      devices: [],
      loadSshHosts: async () => ({ configPath: '/home/me/.ssh/config', exists: true, hosts: [{ alias: 'devbox' }] }),
    });
    await flush();

    store.requestFocus(null, { addIfEmpty: true });
    await vi.waitFor(() => expect(host.querySelector('.re-hosts')).not.toBeNull());
    expect(host.querySelector('.re-page .ui-input')).toBeNull();
    expect(store.addIfEmpty).toBe(false);

    host.querySelector<HTMLButtonElement>('.re-nav')!.click();
    await flush();
    expect(host.querySelector('.re-page')).toBeNull();
    store.requestFocus(null, { addIfEmpty: true });
    await vi.waitFor(() => expect(host.querySelector('.re-hosts')).not.toBeNull());
    expect(store.addIfEmpty).toBe(false);
  });

  it('offers New project in the menu of ready rows without jumping to edit on row click, and expands focused devices', async () => {
    const createProject = vi.fn();
    const { connect, store } = mountPanel({
      devices: [
        sshDevice('ready-box', { status: 'ready' }),
        sshDevice('broken-box', { status: 'disconnected', connectError: 'refused', connectFailure: 'connection_refused' }),
        sshDevice('paused', { enabled: false }),
      ],
      createProject,
    });
    await flush();

    rowById('ready-box').querySelector<HTMLElement>('.dr-lead')!.click();
    await nextTick();
    expect(host.querySelector('.re-page')).toBeNull();

    await openRowMenu(rowById('broken-box'));
    expect(menuItem('.dr-menu-project')).toBeNull();
    await openRowMenu(rowById('ready-box'));
    menuItem('.dr-menu-project')!.click();
    expect(createProject).toHaveBeenCalledExactlyOnceWith('ready-box');

    store.requestFocus('broken-box');
    await flush();
    expect(store.focusDeviceId).toBeNull();
    expect(rowById('broken-box').querySelector('.ssh-failure')).not.toBeNull();

    store.connecting = { 'broken-box': true };
    await nextTick();
    expect(rowById('broken-box').querySelector('.dr-state')?.textContent).toContain('Retrying');
    expect(rowById('broken-box').querySelector('.ssh-failure')).not.toBeNull();
    store.connecting = {};
    await nextTick();

    const items = await openRowMenu(rowById('ready-box'));
    items.find((item) => item.textContent?.includes('Reconnect'))!.click();
    await vi.waitFor(() => expect(connect).toHaveBeenCalledExactlyOnceWith('ready-box'));
  });
});

describe('DevicesPanel model setup', () => {
  function statusOf(id: string): string {
    return statusParts(rowById(id)).join(' ');
  }

  it('flags only connected devices without models and offers both fixes inline', async () => {
    const { signIn, copyProviders } = mountPanel({
      devices: [sshDevice('devbox', { status: 'ready' }), sshDevice('named', { status: 'ready' }), sshDevice('idle-box')],
      accounts: {
        devbox: { status: 'signedOut', modelsReady: false },
        named: { status: 'signedIn', modelsReady: true },
        'idle-box': { status: 'signedOut', modelsReady: false },
      },
    });
    await flush();

    expect(rowById('named').querySelector('.ssh-toggle--notice')).toBeNull();
    expect(rowById('idle-box').querySelector('.ssh-toggle--notice')).toBeNull();
    const flag = rowById('devbox').querySelector<HTMLButtonElement>('.ssh-toggle--notice')!;
    expect(flag.getAttribute('aria-expanded')).toBe('false');
    expect(rowById('devbox').querySelector('.ssh-panel')).toBeNull();

    flag.click();
    await flush();
    expect(flag.getAttribute('aria-expanded')).toBe('true');
    rowById('devbox').querySelector<HTMLButtonElement>('.ssh-sign-in')!.click();
    expect(signIn).toHaveBeenCalledExactlyOnceWith('devbox');
    rowById('devbox').querySelector<HTMLButtonElement>('.ssh-copy-local')!.click();
    await vi.waitFor(() => expect(useConfirmDialog().current.value?.title).toContain('devbox'));
    useConfirmDialog().settle(true);
    await vi.waitFor(() => expect(copyProviders).toHaveBeenCalledExactlyOnceWith('devbox'));
  });

  it('keeps model actions in the row menu and surfaces sign-out errors', async () => {
    const signOut = vi.fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(undefined);
    const { signIn, loadAccount } = mountPanel({
      devices: [sshDevice('devbox', { status: 'ready' }), sshDevice('named', { status: 'ready' }), sshDevice('idle-box')],
      accounts: { named: { status: 'signedIn', modelsReady: true } },
      signOut,
    });
    await flush();

    await openRowMenu(rowById('idle-box'));
    expect(menuItem('.dr-menu-sign-in')).toBeNull();
    expect(menuItem('.dr-menu-copy')).toBeNull();

    await openRowMenu(rowById('devbox'));
    expect(menuItem('.dr-menu-sign-out')).toBeNull();
    expect(menuItem('.dr-menu-sign-in')).toBeNull();
    expect(loadAccount).toHaveBeenCalledExactlyOnceWith('devbox');
    devicesStore().accounts = { ...devicesStore().accounts, devbox: { status: 'signedOut', modelsReady: true } };
    await flush();
    expect(menuItem('.dr-menu-copy')).not.toBeNull();
    menuItem('.dr-menu-sign-in')!.click();
    await flush();
    expect(signIn).toHaveBeenCalledExactlyOnceWith('devbox');
    await vi.waitFor(() => expect(host.querySelector('.dr-menu')).toBeNull());

    await openRowMenu(rowById('named'));
    menuItem('.dr-menu-sign-out')!.click();
    await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).not.toBeNull());
    expect(signOut).toHaveBeenCalledExactlyOnceWith('named');

    await openRowMenu(rowById('named'));
    menuItem('.dr-menu-edit')!.click();
    await flush();
    expect(host.querySelector('.re-page-title')?.textContent).toContain('named');
  });

  it('reports a copy started from the menu on the status line', async () => {
    vi.useFakeTimers();
    try {
      const { store, copyProviders } = mountPanel({
        devices: [sshDevice('devbox', { status: 'ready' })],
        accounts: { devbox: { status: 'signedIn', modelsReady: true } },
      });
      store.providerCopies = { devbox: { status: 'failed' } };
      await flush();
      expect(statusOf('devbox')).toBe('Connected');

      await openRowMenu(rowById('devbox'));
      menuItem('.dr-menu-copy')!.click();
      await flush();
      expect(useConfirmDialog().current.value?.title).toContain('devbox');
      useConfirmDialog().settle(false);
      await flush();
      expect(copyProviders).not.toHaveBeenCalled();

      await openRowMenu(rowById('devbox'));
      menuItem('.dr-menu-copy')!.click();
      await flush();
      useConfirmDialog().settle(true);
      await flush();
      expect(copyProviders).toHaveBeenCalledExactlyOnceWith('devbox');

      store.providerCopies = { devbox: { status: 'copying' } };
      await flush();

      store.providerCopies = { devbox: { status: 'failed' } };
      await flush();
      rowById('devbox').querySelector<HTMLButtonElement>('.ssh-toggle--notice')!.click();
      await flush();
      rowById('devbox').querySelector<HTMLButtonElement>('.ssh-copy-retry')!.click();
      expect(copyProviders).toHaveBeenCalledTimes(2);

      store.providerCopies = { devbox: { status: 'done', result: { providers: ['gateway', 'backup'] } } };
      await flush();
      expect(statusOf('devbox')).toContain('gateway');
      vi.advanceTimersByTime(4000);
      await flush();
      expect(statusOf('devbox')).toBe('Connected');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('DevicesPanel connection test steps', () => {
  function pendingTest() {
    const signals: AbortSignal[] = [];
    const resolvers: Array<() => void> = [];
    const test = vi.fn((_definition: unknown, signal: AbortSignal) => {
      signals.push(signal);
      return new Promise<AppDeviceTestResult>((resolve) => resolvers.push(() => resolve({ connected: true })));
    });
    return { test, signals, resolvers };
  }

  function cancelButton(): HTMLButtonElement {
    return host.querySelectorAll<HTMLButtonElement>('.re-foot-actions .ui-button')[0]!;
  }

  function saveAnywayButton(): HTMLButtonElement | null {
    return host.querySelector<HTMLButtonElement>('.re-foot .re-save-anyway');
  }

  it('shows one line while testing, blocks saving, and saves as soon as the test passes', async () => {
    const { test, resolvers } = pendingTest();
    const { save } = mountPanel({ test });
    await openDraft();
    expect(host.querySelector('.etr')).toBeNull();

    saveButton().click();
    await flush();
    expect(host.querySelector('.re-foot .etr-line--running')).not.toBeNull();
    expect(host.querySelector('.etr-endpoint')?.textContent).toBe('dev@example.test');
    expect(host.querySelector('.etr-step')).toBeNull();
    expect(saveButton().disabled).toBe(true);
    saveButton().click();
    await flush();
    expect(save).not.toHaveBeenCalled();

    resolvers[0]!();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    await flush();
    expect(host.querySelector('.re-page')).toBeNull();
  });

  it('offers retry and save anyway after a failure and saves once the device is reachable', async () => {
    const test = vi.fn<() => Promise<AppDeviceTestResult>>()
      .mockResolvedValueOnce(failedTest('unreachable'))
      .mockResolvedValueOnce({ connected: true });
    const { save } = mountPanel({ test });
    await openDraft();
    expect(saveAnywayButton()).toBeNull();

    saveButton().click();
    await vi.waitFor(() => expect(saveAnywayButton()).not.toBeNull());
    expect(save).not.toHaveBeenCalled();

    await fillForm('devbox', 'other.example.test');
    expect(host.querySelector('.etr')).toBeNull();
    expect(saveAnywayButton()).toBeNull();

    saveButton().click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(test).toHaveBeenCalledTimes(2);
  });

  it('tests changed connection settings on devices in use only and keeps the old ones on failure', async () => {
    const test = vi.fn(async () => failedTest('unreachable'));
    const { save, store } = mountPanel({
      test,
      devices: [
        sshDevice('paused', { name: 'Paused box', host: 'old.example.test', enabled: false }),
        sshDevice('devbox', { name: 'Build box', host: 'old.example.test' }),
      ],
    });
    await openRowEditor('paused');
    await fillForm('Paused box', 'new.example.test');
    saveButton().click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith('paused', { connection: 'ssh', name: 'Paused box', host: 'new.example.test', enabled: false }));
    expect(test).not.toHaveBeenCalled();

    await openRowEditor('devbox');
    await fillForm('Build box', 'new.example.test');
    saveButton().click();
    await vi.waitFor(() => expect(saveAnywayButton()).not.toBeNull());
    expect(save).toHaveBeenCalledOnce();
    expect(store.byId['devbox']).toMatchObject({ name: 'Build box', host: 'old.example.test' });
  });

  it('shows the failure itself without a step list', async () => {
    const test = vi.fn<() => Promise<AppDeviceTestResult>>()
      .mockResolvedValueOnce(failedTest('ssh failed', 'authentication_failed'))
      .mockResolvedValueOnce(failedTest('kimi: not found', 'executor_not_found'));
    mountPanel({ test });
    await openDraft();

    saveButton().click();
    await vi.waitFor(() => expect(host.querySelector('.etr-failure')).not.toBeNull());
    expect(host.querySelector('.etr-step')).toBeNull();
    expect(host.querySelector('.etr-reason')?.textContent).toContain('SSH authentication failed');
    expect(host.querySelector('.etr-install-command')).toBeNull();

    saveButton().click();
    await vi.waitFor(() => expect(host.querySelector('.etr-install-command')).not.toBeNull());
    expect(host.querySelector('.etr-step')).toBeNull();
    expect(host.querySelector('.etr-reason')?.textContent).toContain('Kimi Code CLI');
  });

  it('opens the raw output when an unclassified failure has no reason and copies it', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const test = vi.fn(async () => failedTest('ssh: Could not connect', 'unknown'));
    mountPanel({ test });
    await openDraft();

    saveButton().click();
    await vi.waitFor(() => expect(host.querySelector('.etr-failure')).not.toBeNull());
    expect(host.querySelector('.etr-reason')).toBeNull();
    expect(host.querySelector('.etr-detail')?.textContent).toContain('ssh: Could not connect');

    host.querySelector<HTMLButtonElement>('.etr-copy')!.click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith('ssh: Could not connect'));
  });

  it('aborts a running test in place and ignores its late result', async () => {
    const { test, signals, resolvers } = pendingTest();
    const { save } = mountPanel({ test });
    await openDraft();

    saveButton().click();
    await flush();
    expect(cancelButton().disabled).toBe(false);
    cancelButton().click();
    await flush();
    expect(signals[0]!.aborted).toBe(true);
    expect(host.querySelector('.re-page')).not.toBeNull();
    expect(host.querySelector('.etr')).toBeNull();

    resolvers[0]!();
    await flush();
    expect(host.querySelector('.etr')).toBeNull();
    expect(save).not.toHaveBeenCalled();
  });

  it.each([
    ['leaving the form', () => { host.querySelector<HTMLButtonElement>('.re-nav')!.click(); }],
    ['the panel going away', () => { app!.unmount(); app = undefined; }],
  ])('aborts a running test when %s', async (_label, leave) => {
    const { test, signals } = pendingTest();
    mountPanel({ test });
    await openDraft();

    saveButton().click();
    await flush();
    leave();
    await flush();
    expect(signals[0]!.aborted).toBe(true);
  });

  it('saves an unreachable device anyway and shows it in the list', async () => {
    const test = vi.fn(async () => failedTest('unreachable'));
    const connect = vi.fn(async () => { throw new Error('unreachable'); });
    const { save } = mountPanel({ test, connect });
    await openDraft();

    saveButton().click();
    await vi.waitFor(() => expect(saveAnywayButton()).not.toBeNull());
    expect(save).not.toHaveBeenCalled();

    saveAnywayButton()!.click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    await flush();
    expect(test).toHaveBeenCalledOnce();
    expect(connect).toHaveBeenCalledExactlyOnceWith(NEW_ID);
    expect(host.querySelector('.re-page')).toBeNull();
    expect(rowNames()).toEqual(['devbox']);
  });

  it('reports a failed save and keeps the form open', async () => {
    const save = vi.fn(async () => { throw new Error('write failed'); });
    mountPanel({ save });
    await openDraft();

    saveButton().click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    await flush();
    expect(host.querySelector('.re-page')).not.toBeNull();
    expect(host.querySelector('.re-foot [role="alert"]')).not.toBeNull();
  });
});

describe('DevicesPanel layout', () => {
  function titles(): (string | null)[] {
    return [...host.querySelectorAll('h3')].map((title) => title.textContent);
  }

  it('shows this computer above my devices, and only the SSH page while it is open', async () => {
    mountPanel({ thisDevice: true, devices: [sshDevice('devbox')] });
    await flush();
    expect(titles()).toEqual(['This computer', 'My devices']);
    expect(host.querySelector('.this-device-probe')?.textContent).toBe('Remote Control');
    expect(groups()).toEqual([{ label: 'In use', names: ['devbox'] }]);

    await openRowEditor('devbox');
    expect(host.querySelector<HTMLElement>('.dp-this-device')!.style.display).toBe('none');
    expect(host.querySelector('.dp-others')).toBeNull();
    expect(host.querySelector('section.re-page')).not.toBeNull();
    host.querySelector<HTMLButtonElement>('.re-nav')!.click();
    await flush();
    expect(host.querySelector<HTMLElement>('.dp-this-device')!.style.display).toBe('');
    expect(host.querySelector('.dp-others')).not.toBeNull();
  });

  it('leaves out this computer when the app has nothing to show for it', async () => {
    mountPanel();
    await flush();
    expect(host.querySelector('.dp-this-device')).toBeNull();
    expect(titles()).toEqual(['My devices']);
  });

  it('groups account and SSH devices by whether they are in use and names how each one connects', async () => {
    mountPanel({
      signedIn: true,
      devices: [
        { id: 'rc-pc', connection: 'account', status: 'ready', alias: 'Gaming PC' },
        sshDevice('gpu', { name: 'GPU box', host: 'me@gpu.example.test', status: 'ready' }),
        sshDevice('staging', { enabled: false }),
      ],
      registrations: [registration('rc-pc', { alias: 'Gaming PC' }), registration('rc-mac', { alias: 'Work Mac' })],
    });
    await flush();

    expect(groups()).toEqual([
      { label: 'In use', names: ['Gaming PC', 'GPU box'] },
      { label: 'Not in use', names: ['Work Mac', 'staging'] },
    ]);
    expect(rowByName('Gaming PC').querySelector('.dr-via')?.textContent).toBe('Kimi account');
    expect(rowByName('GPU box').querySelector('.dr-via')?.textContent).toBe('SSH · me@gpu.example.test');
    expect(rowByName('staging').querySelector('.dr-via')?.textContent).toBe('SSH');
    expect(host.querySelector('.ui-switch')).toBeNull();
    expect(rowByName('Work Mac').querySelector('.dr-use')).not.toBeNull();
    expect(rowByName('staging').querySelector('.dr-use')).not.toBeNull();
    expect(rowByName('GPU box').querySelector('.dr-use')).toBeNull();
  });

  it('explains where account devices come from behind a small link next to the title and adds SSH devices directly', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    mountPanel();
    await flush();

    const trigger = host.querySelector<HTMLButtonElement>('.dp-title-row .dhp-trigger')!;
    expect(trigger.textContent?.trim()).toBe("Don't see your computer?");
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('.dhp')).toBeNull();

    trigger.click();
    await vi.waitFor(() => expect(host.querySelector('.dhp')).not.toBeNull());
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelector('.dhp-lead')?.textContent).toBe('Devices signed in to the same Kimi account with Remote Control on show up here');
    expect([...host.querySelectorAll('.dhp-label')].map((node) => node.textContent)).toEqual(['Desktop App', 'CLI']);
    host.querySelector<HTMLButtonElement>('.dhp-command')!.click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith('kimi rc --background'));
    await vi.waitFor(() => expect(host.querySelector('.dhp-command [data-icon="check"]')).not.toBeNull());

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await vi.waitFor(() => expect(host.querySelector('.dhp')).toBeNull());
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    expect(host.querySelector('.dp-add')?.textContent?.trim()).toBe('Add SSH device');
    await openSshAdd();
    expect(host.querySelector('.re-page-title')?.textContent).toBe('Add SSH device');
  });
});

describe('DevicesPanel account devices', () => {
  async function openAccountMenu(name: string): Promise<HTMLButtonElement[]> {
    return openRowMenu(rowByName(name));
  }

  it('asks to sign in before listing account devices', async () => {
    const onLogin = vi.fn();
    const { loadRegistrations } = mountPanel({ onLogin });
    await flush();

    expect(host.querySelector('.dp-notice-text')?.textContent).toBe('Sign in to see your other devices');
    expect(host.querySelector('.dp-log-in')?.textContent?.trim()).toBe('Sign in');
    host.querySelector<HTMLButtonElement>('.dp-log-in')!.click();
    expect(onLogin).toHaveBeenCalledOnce();
    expect(loadRegistrations).not.toHaveBeenCalled();
  });

  it('loads the account devices once signed in and says when this computer is the only one', async () => {
    const { loadRegistrations } = mountPanel({ signedIn: true, registrations: [registration('this-mac')], maxDevices: 3 });
    await flush();

    expect(loadRegistrations).toHaveBeenCalledOnce();
    expect(host.querySelector('.dp-notice--empty')?.textContent).toContain('or run kimi rc --background on a server');
    expect(host.querySelector('.dp-usage')).toBeNull();
    expect(host.querySelector('.dr')).toBeNull();
  });

  it('mentions the device limit only once the account has reached it', async () => {
    mountPanel({
      signedIn: true,
      registrations: [registration('this-mac'), registration('rc-mac', { alias: 'Work Mac' }), registration('rc-pc', { alias: 'Gaming PC' })],
      maxDevices: 3,
    });
    await flush();

    expect(host.querySelector('.dp-usage')?.textContent).toBe('Device limit reached (3)');
  });

  it('describes each device and puts it to use or stops using it', async () => {
    const { addAccountDevice, remove } = mountPanel({
      signedIn: true,
      devices: [{ id: 'rc-pc', connection: 'account', status: 'ready', alias: 'Gaming PC' }],
      registrations: [
        registration('rc-mac', { alias: 'Work Mac' }),
        registration('rc-pc', { alias: 'Gaming PC', platform: 'win32', client_version: 'kimi-code-cli/1.2.0' }),
      ],
    });
    await flush();

    expect(statusParts(rowByName('Work Mac'))).toEqual(['Online']);
    expect(statusParts(rowByName('Gaming PC'))).toEqual(['Connected']);
    expect(groups()).toEqual([{ label: 'In use', names: ['Gaming PC'] }, { label: 'Not in use', names: ['Work Mac'] }]);

    rowByName('Work Mac').querySelector<HTMLButtonElement>('.dr-use')!.click();
    await vi.waitFor(() => expect(addAccountDevice).toHaveBeenCalledExactlyOnceWith('rc-mac'));
    await flush();
    expect(groups()).toEqual([{ label: 'In use', names: ['Work Mac', 'Gaming PC'] }]);

    const items = await openAccountMenu('Gaming PC');
    items.find((item) => item.textContent?.trim() === 'Stop using')!.click();
    await vi.waitFor(() => expect(remove).toHaveBeenCalledExactlyOnceWith('rc-pc'));
    await flush();
    expect(groups()).toEqual([{ label: 'In use', names: ['Work Mac'] }, { label: 'Not in use', names: ['Gaming PC'] }]);
  });

  it('shows why a device in use cannot connect', async () => {
    mountPanel({
      signedIn: true,
      devices: [{ id: 'rc-mac', connection: 'account', status: 'disconnected', connectError: 'old', connectFailure: 'outdated', alias: 'Work Mac' }],
      registrations: [registration('rc-mac', { alias: 'Work Mac', client_version: 'kimi-code-desktop/1.0.0' })],
    });
    await flush();

    expect(statusParts(rowByName('Work Mac'))).toEqual(['Outdated', 'Update Kimi Code on Work Mac, then reconnect']);
  });

  it('tells how to bring an offline command-line device back', async () => {
    mountPanel({
      signedIn: true,
      registrations: [
        registration('rc-box', { alias: 'Build box', status: 'offline', platform: 'linux', client_version: 'kimi-code-cli/1.2.0' }),
        registration('rc-mac', { alias: 'Work Mac', status: 'offline' }),
      ],
    });
    await flush();

    expect(statusParts(rowByName('Build box'))).toEqual(['Offline', 'Run kimi rc on that machine']);
    expect(statusParts(rowByName('Work Mac'))).toEqual(['Offline']);
  });

  it('reconnects a device that failed to connect from its row', async () => {
    const { connect } = mountPanel({
      signedIn: true,
      devices: [{ id: 'rc-mac', connection: 'account', status: 'disconnected', connectError: 'relay closed', connectFailure: 'relay_unavailable', alias: 'Work Mac' }],
      registrations: [registration('rc-mac', { alias: 'Work Mac' })],
    });
    await flush();

    rowByName('Work Mac').querySelector<HTMLButtonElement>('.dr-reconnect')!.click();
    await vi.waitFor(() => expect(connect).toHaveBeenCalledExactlyOnceWith('rc-mac'));
  });

  it('leaves out a machine that is used over SSH until that SSH device is no longer in use', async () => {
    const { store } = mountPanel({
      signedIn: true,
      devices: [sshDevice('devbox', { status: 'ready', deviceId: 'rc-server', name: 'Dev box' })],
      registrations: [registration('rc-server', { alias: 'Server', platform: 'linux' }), registration('rc-mac', { alias: 'Work Mac' })],
    });
    await flush();
    expect(rowNames()).toEqual(['Dev box', 'Work Mac']);

    store.byId = { devbox: sshDevice('devbox', { enabled: false, deviceId: 'rc-server', name: 'Dev box' }) };
    await flush();
    expect(groups()).toEqual([{ label: 'Not in use', names: ['Server', 'Work Mac', 'Dev box'] }]);
    expect(rowByName('Server').querySelector<HTMLButtonElement>('.dr-use')!.disabled).toBe(false);
  });

  it('folds devices that have been offline for a long time', async () => {
    mountPanel({
      signedIn: true,
      registrations: [
        registration('rc-old', { alias: 'Old laptop', status: 'offline', updated_at: '2026-01-01T00:00:00.000Z' }),
        registration('rc-mac', { alias: 'Work Mac' }),
        registration('rc-pc', { alias: 'Gaming PC', status: 'offline' }),
      ],
    });
    await flush();

    expect(rowNames()).toEqual(['Work Mac', 'Gaming PC']);
    const fold = host.querySelector<HTMLButtonElement>('.dp-fold')!;
    expect(fold.textContent).toContain('1 devices offline for more than 7 days');
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    fold.click();
    await nextTick();
    expect(rowNames()).toEqual(['Work Mac', 'Gaming PC', 'Old laptop']);
  });

  it('says no device was online recently instead of the first-run hint when every listed device has been offline for a long time', async () => {
    mountPanel({
      signedIn: true,
      registrations: [registration('rc-old', { alias: 'Old laptop', status: 'offline', updated_at: '2026-01-01T00:00:00.000Z' })],
    });
    await flush();

    const empty = host.querySelector('.dp-notice--empty')?.textContent ?? '';
    expect(empty).toContain('No devices have been online in the last 7 days');
    expect(empty).toContain('or run kimi rc --background on a server');
    expect(host.querySelector('.dp-fold')?.textContent).toContain('1 devices offline for more than 7 days');
  });

  it('renames, stops using, takes offline and deletes devices through the row menu', async () => {
    const createProject = vi.fn();
    const { renameRegistration, deactivateRegistration, deleteRegistration } = mountPanel({
      signedIn: true,
      createProject,
      devices: [{ id: 'rc-mac', connection: 'account', status: 'ready', alias: 'Work Mac' }],
      registrations: [registration('rc-mac', { alias: 'Work Mac' }), registration('rc-old', { alias: 'Old laptop', status: 'offline' })],
    });
    await flush();

    let items = await openAccountMenu('Work Mac');
    expect(menuTexts(items)).toEqual(['New project', 'Reconnect', 'Rename', 'Stop using', 'Take offline']);
    items[0]!.click();
    expect(createProject).toHaveBeenCalledExactlyOnceWith('rc-mac');

    items = await openAccountMenu('Work Mac');
    items[2]!.click();
    await flush();
    const input = host.querySelector<HTMLInputElement>('.acc-rename input')!;
    expect(input.value).toBe('Work Mac');
    input.value = 'Studio';
    input.dispatchEvent(new Event('input'));
    host.querySelector<HTMLFormElement>('.acc-rename')!.dispatchEvent(new Event('submit'));
    await vi.waitFor(() => expect(renameRegistration).toHaveBeenCalledExactlyOnceWith('rc-mac', 'Studio'));
    await flush();
    expect(host.querySelector('.acc-rename')).toBeNull();

    items = await openAccountMenu('Work Mac');
    items[4]!.click();
    await vi.waitFor(() => expect(useConfirmDialog().current.value?.title).toBe('Take Work Mac offline'));
    await useConfirmDialog().runAction();
    expect(deactivateRegistration).toHaveBeenCalledExactlyOnceWith('rc-mac');

    items = await openAccountMenu('Old laptop');
    expect(menuTexts(items)).toEqual(['Rename', 'Delete']);
    items[1]!.click();
    await vi.waitFor(() => expect(useConfirmDialog().current.value?.title).toBe('Delete Old laptop'));
    await useConfirmDialog().runAction();
    expect(deleteRegistration).toHaveBeenCalledExactlyOnceWith('rc-old');
  });

  it('reports a device that could not be put to use', async () => {
    const { addAccountDevice } = mountPanel({ signedIn: true, registrations: [registration('rc-mac', { alias: 'Work Mac' })] });
    addAccountDevice.mockRejectedValueOnce(new Error('validation failed'));
    await flush();

    rowByName('Work Mac').querySelector<HTMLButtonElement>('.dr-use')!.click();
    await vi.waitFor(() => expect(host.querySelector('.dp-others [role="alert"]')?.textContent).toContain("Couldn't save. Please try again"));
    expect(groups()).toEqual([{ label: 'Not in use', names: ['Work Mac'] }]);
  });
});

describe('DevicesPanel upgrades', () => {
  function sshStatus(id: string): string[] {
    return statusParts(rowById(id));
  }

  async function sshMenuTexts(id: string): Promise<(string | undefined)[]> {
    return menuTexts(await openRowMenu(rowById(id)));
  }

  it('upgrades an outdated account device from its row and shows the upgrade on its status line', async () => {
    const outdated: AppDevice = { id: 'rc-box', connection: 'account', status: 'disconnected', connectError: 'old', connectFailure: 'outdated', alias: 'Build box', install: 'cli', remoteUpgrade: true };
    const { store } = mountPanel({
      signedIn: true,
      devices: [outdated],
      registrations: [
        registration('rc-box', { alias: 'Build box', platform: 'linux', client_version: 'kimi-code-cli/1.0.0' }),
        registration('rc-mac', { alias: 'Work Mac', client_version: 'kimi-code-cli/1.0.0' }),
      ],
    });
    const upgrade = vi.spyOn(store, 'upgrade').mockResolvedValue();
    await flush();

    expect(statusParts(rowByName('Build box'))).toEqual(['Outdated']);
    expect(rowByName('Work Mac').querySelector('.dr-upgrade')).toBeNull();
    expect(menuTexts(await openRowMenu(rowByName('Work Mac')))).toEqual(['Rename', 'Take offline']);
    expect(menuTexts(await openRowMenu(rowByName('Build box')))).toEqual(['Reconnect', 'Rename', 'Stop using', 'Take offline']);
    await closeMenus();
    rowByName('Build box').querySelector<HTMLButtonElement>('.dr-upgrade')!.click();
    expect(upgrade).toHaveBeenCalledExactlyOnceWith('rc-box');

    store.byId = { 'rc-box': { ...outdated, upgradeStatus: 'installing' } };
    await flush();
    expect(statusParts(rowByName('Build box'))).toEqual(['Upgrading…']);
    expect(rowByName('Build box').querySelector('.kw-dot--running')).not.toBeNull();
    expect(rowByName('Build box').querySelector('.dr-upgrade')).toBeNull();
    expect(menuTexts(await openRowMenu(rowByName('Build box')))).not.toContain('Upgrade Kimi Code');
    await closeMenus();

    store.byId = { 'rc-box': { ...outdated, status: 'connecting', upgradeStatus: 'restarting' } };
    await flush();
    expect(statusParts(rowByName('Build box'))[0]).toBe('Restarting…');

    store.byId = { 'rc-box': { ...outdated, upgradeStatus: 'failed', upgradeError: 'installer exited with 1\nsee the log' } };
    await flush();
    expect(statusParts(rowByName('Build box'))).toEqual(['Upgrade failed', 'installer exited with 1']);
    expect(rowByName('Build box').querySelector('.dr-status--danger .kw-dot--error')).not.toBeNull();
  });

  it('keeps a connection problem on the status line after an upgrade that could not help', async () => {
    const busy = sshDevice('devbox', {
      status: 'disconnected',
      connectError: 'a kimi server of version 2.6.3 is still running work on this device; retry after it finishes',
      connectFailure: 'remote_busy',
      remoteUpgrade: true,
      upgradeStatus: 'failed',
      upgradeError: 'Kimi Code is already up to date (v2.7.0).',
    });
    mountPanel({ devices: [busy] });
    await flush();

    expect(sshStatus('devbox')[0]).toBe('Connection failed');
    expect(sshStatus('devbox').join(' ')).not.toContain('already up to date');
    expect(rowById('devbox').querySelector('.dr-reconnect')).not.toBeNull();
    expect(rowById('devbox').querySelector('.dr-upgrade')).toBeNull();
    expect(await sshMenuTexts('devbox')).not.toContain('Upgrade Kimi Code');
  });

  it('upgrades an outdated SSH device from its row and shows the upgrade on its status line', async () => {
    const outdated = sshDevice('devbox', { status: 'disconnected', connectError: 'old', connectFailure: 'outdated', remoteVersion: '0.40.0', remoteUpgrade: true });
    const { store } = mountPanel({ devices: [outdated, sshDevice('paused', { enabled: false, remoteUpgrade: true })] });
    const upgrade = vi.spyOn(store, 'upgrade').mockResolvedValue();
    await flush();

    expect(rowById('paused').querySelector('.dr-upgrade')).toBeNull();
    expect(await sshMenuTexts('paused')).not.toContain('Upgrade Kimi Code');
    expect(await sshMenuTexts('devbox')).not.toContain('Upgrade Kimi Code');
    await closeMenus();
    rowById('devbox').querySelector<HTMLButtonElement>('.dr-upgrade')!.click();
    expect(upgrade).toHaveBeenCalledExactlyOnceWith('devbox');

    store.byId = { ...store.byId, devbox: { ...outdated, upgradeStatus: 'installing' } };
    await flush();
    expect(sshStatus('devbox')).toEqual(['Upgrading…']);
    expect(rowById('devbox').querySelector('.ssh-toggle')).toBeNull();
    expect(rowById('devbox').querySelector('.dr-upgrade')).toBeNull();
    expect(await sshMenuTexts('devbox')).not.toContain('Upgrade Kimi Code');
    await closeMenus();

    store.byId = { ...store.byId, devbox: { ...outdated, upgradeStatus: 'failed', upgradeError: 'permission denied\nat step 2' } };
    await flush();
    expect(sshStatus('devbox')).toEqual(['Upgrade failed', 'permission denied']);
    expect(rowById('devbox').querySelector('.dr-status--danger .kw-dot--error')).not.toBeNull();
    expect(rowById('devbox').querySelector('.dr-upgrade')).not.toBeNull();
  });
});
