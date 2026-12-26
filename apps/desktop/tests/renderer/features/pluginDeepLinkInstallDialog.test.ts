// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import { getIcon, type IconName } from '../../../src/renderer/ui/icons/icons';
import type {
  AppPluginCapabilities,
  AppPluginSummary,
  KimiWebApi,
} from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client';
import { __resetPluginsForTests } from '../../../src/renderer/client/composables';

import PluginDeepLinkInstallDialog from '../../../src/renderer/features/plugins/PluginDeepLinkInstallDialog.vue';

const SOURCE = 'https://plugins.example.com/demo-1.0.0.zip';

function summary(overrides: Partial<AppPluginSummary> = {}): AppPluginSummary {
  return {
    id: 'demo',
    displayName: 'Demo Board',
    version: '1.0.0',
    enabled: true,
    state: 'ok',
    skillCount: 1,
    mcpServerCount: 0,
    enabledMcpServerCount: 0,
    hookCount: 0,
    commandCount: 0,
    hasErrors: false,
    source: 'url',
    origin: 'custom',
    installedAt: '2026-12-20T00:00:00.000Z',
    originalSource: SOURCE,
    ...overrides,
  } as AppPluginSummary;
}

function capabilities(overrides: Partial<AppPluginCapabilities> = {}): AppPluginCapabilities {
  return {
    target: {
      id: 'demo',
      displayName: 'Demo Board',
      version: '1.0.0',
      description: 'A demo plugin for testing.',
      hookCount: 0,
    },
    skills: [],
    mcpServers: [],
    ...overrides,
  };
}

const api = {
  previewPlugin: vi.fn(),
  installPlugin: vi.fn(),
  listPluginMarketplace: vi.fn(),
  listPluginsState: vi.fn(),
  listCapabilities: vi.fn(),
};

describe('PluginDeepLinkInstallDialog', () => {
  let app: App | null = null;
  let host: HTMLDivElement | null = null;
  const source = ref<string | null>(SOURCE);
  const onClose = vi.fn(() => {
    source.value = null;
  });
  const onInstalled = vi.fn();

  function mount(): void {
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp({
      render: () =>
        h(PluginDeepLinkInstallDialog, {
          source: source.value,
          onClose,
          onInstalled,
        }),
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
    app.mount(host);
  }

  async function settle(): Promise<void> {
    for (let i = 0; i < 4; i += 1) {
      await nextTick();
      await Promise.resolve();
    }
  }

  function query<T extends HTMLElement = HTMLElement>(testId: string): T | null {
    return document.body.querySelector<T>(`[data-testid="${testId}"]`);
  }

  function dialogText(): string {
    return document.body.querySelector('.plugin-deep-link-install-dialog')?.textContent ?? '';
  }

  beforeEach(() => {
    vi.clearAllMocks();
    __resetPluginsForTests();
    source.value = SOURCE;
    api.listPluginMarketplace.mockResolvedValue([]);
    api.listPluginsState.mockResolvedValue({ plugins: [], uiPluginsEnabled: true, hostVersion: '1.5.0' });
    api.listCapabilities.mockResolvedValue([]);
    api.installPlugin.mockResolvedValue(summary());
    initClientApi(api as unknown as KimiWebApi);
  });

  afterEach(() => {
    app?.unmount();
    app = null;
    host?.remove();
    host = null;
    document.body.innerHTML = '';
    resetClientApi();
  });

  it('shows the real source while loading and keeps confirm disabled', async () => {
    api.previewPlugin.mockReturnValue(new Promise(() => {}));
    mount();
    await settle();

    expect(api.previewPlugin).toHaveBeenCalledExactlyOnceWith({ source: SOURCE });
    expect(query('plugin-deep-link-install-loading')?.textContent).toContain('Fetching plugin info');
    expect(query('plugin-deep-link-install-source')?.textContent).toContain(SOURCE);
    expect(query<HTMLButtonElement>('plugin-deep-link-install-confirm')?.disabled).toBe(true);
    expect(api.installPlugin).not.toHaveBeenCalled();
  });

  it('previews without installing and installs only after the user confirms', async () => {
    api.previewPlugin.mockResolvedValue(
      capabilities({
        ui: {
          apiVersion: 1,
          main: './dist/index.js',
          entryPath: 'dist/index.js',
          pages: [{ id: 'board', title: 'Board' }],
          permissions: { network: ['https://api.example.com'], scopes: ['session:read'] },
        },
      }),
    );
    mount();
    await settle();

    expect(api.installPlugin).not.toHaveBeenCalled();
    expect(query('plugin-deep-link-install-name')?.textContent).toBe('Demo Board');
    expect(dialogText()).toContain('1.0.0');
    expect(dialogText()).toContain('A demo plugin for testing.');
    expect(query('plugin-deep-link-install-source')?.textContent).toContain(SOURCE);
    const permissions = query('plugin-deep-link-install-permissions');
    expect(permissions?.textContent).toContain('Add "Board" page to the left navigation rail');
    expect(permissions?.textContent).toContain('Access external network https://api.example.com');
    expect(permissions?.querySelector('[data-permission-code="session:read"] svg')).not.toBeNull();
    expect(query('plugin-local-process-warning')).toBeNull();

    const confirm = query<HTMLButtonElement>('plugin-deep-link-install-confirm')!;
    expect(confirm.textContent).toContain('Install & allow');
    expect(confirm.disabled).toBe(false);
    confirm.click();
    await settle();

    expect(api.installPlugin).toHaveBeenCalledExactlyOnceWith(
      {
        source: SOURCE,
        grantPermissions: true,
      },
      { overwrite: true },
    );
    expect(onInstalled).toHaveBeenCalledExactlyOnceWith({
      plugin: expect.objectContaining({ id: 'demo' }),
      updated: false,
    });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('preserves localProcessTrusted when updating an already-trusted local-process plugin via deep link', async () => {
    const trustedSummary = summary({
      version: '1.0.0',
      trustLevel: 'local-process',
      uiGovernance: {
        grantedPermissions: {},
        pendingPermissions: {},
        hasPendingApproval: false,
        localProcessTrusted: true,
        disabledCapabilities: [],
        scopeMode: 'all',
        enabledWorkspaceIds: [],
        dataDirBytes: 0,
      },
    });
    api.listPluginsState.mockResolvedValue({
      plugins: [trustedSummary],
      uiPluginsEnabled: true,
      hostVersion: '1.5.0',
    });
    api.previewPlugin.mockResolvedValue(
      capabilities({
        target: {
          id: 'demo',
          displayName: 'Demo Board',
          version: '1.1.0',
          description: 'Updated local-process plugin.',
          hookCount: 1,
        },
        trustLevel: 'local-process',
      }),
    );
    api.installPlugin.mockResolvedValue(summary({ ...trustedSummary, version: '1.1.0' }));

    mount();
    await settle();

    expect(query('plugin-local-process-warning')).toBeNull();
    const confirm = query<HTMLButtonElement>('plugin-deep-link-install-confirm')!;
    expect(confirm.textContent).toContain('Update');
    expect(confirm.disabled).toBe(false);
    confirm.click();
    await settle();

    expect(api.installPlugin).toHaveBeenCalledExactlyOnceWith(
      {
        source: SOURCE,
        grantPermissions: true,
      },
      { overwrite: true },
    );
    expect(onInstalled).toHaveBeenCalledExactlyOnceWith({
      plugin: expect.objectContaining({ id: 'demo', version: '1.1.0' }),
      updated: true,
    });
  });

  it('gates local-process plugins behind the trust checkbox', async () => {
    api.previewPlugin.mockResolvedValue(capabilities({ trustLevel: 'local-process' }));
    mount();
    await settle();

    expect(query('plugin-local-process-warning')).not.toBeNull();
    const confirm = query<HTMLButtonElement>('plugin-deep-link-install-confirm')!;
    expect(confirm.textContent).toContain('Install & allow');
    expect(confirm.disabled).toBe(true);
    confirm.click();
    await settle();
    expect(api.installPlugin).not.toHaveBeenCalled();

    const checkbox = query('plugin-local-process-checkbox')!;
    (checkbox.querySelector<HTMLInputElement>('input[type="checkbox"]') ?? checkbox).click();
    await settle();
    expect(confirm.disabled).toBe(false);
    confirm.click();
    await settle();

    expect(api.installPlugin).toHaveBeenCalledExactlyOnceWith(
      {
        source: SOURCE,
        grantPermissions: true,
        trustLocalProcess: true,
      },
      { overwrite: true },
    );
  });

  it('never installs when the user cancels', async () => {
    api.previewPlugin.mockResolvedValue(capabilities());
    mount();
    await settle();

    expect(dialogText()).toContain('It adds no UI and requests no extra permissions');
    expect(query('plugin-deep-link-install-confirm')?.textContent).toContain('Install');
    query<HTMLButtonElement>('plugin-deep-link-install-cancel')!.click();
    await settle();

    expect(onClose).toHaveBeenCalledOnce();
    expect(api.installPlugin).not.toHaveBeenCalled();
    expect(document.body.querySelector('.plugin-deep-link-install-dialog')).toBeNull();
  });

  it('warns before overwriting a locally modified install and labels the action as an update', async () => {
    api.listPluginsState.mockResolvedValue({
      plugins: [summary({ locallyModified: true })],
      uiPluginsEnabled: true,
      hostVersion: '1.5.0',
    });
    api.previewPlugin.mockResolvedValue(capabilities());
    mount();
    await settle();

    expect(query('plugin-overwrite-local-warning')).not.toBeNull();
    expect(query('plugin-deep-link-install-confirm')?.textContent).toContain('Update');
  });

  it('shows preview errors with retry and cancel', async () => {
    api.previewPlugin.mockRejectedValueOnce(new Error('Plugin source not found'));
    mount();
    await settle();

    expect(query('plugin-deep-link-install-error')?.textContent).toContain('Plugin source not found');
    expect(query('plugin-deep-link-install-confirm')).toBeNull();
    expect(query('plugin-deep-link-install-cancel')).not.toBeNull();

    api.previewPlugin.mockResolvedValueOnce(capabilities());
    query<HTMLButtonElement>('plugin-deep-link-install-retry')!.click();
    await settle();

    expect(api.previewPlugin).toHaveBeenCalledTimes(2);
    expect(query('plugin-deep-link-install-error')).toBeNull();
    expect(query('plugin-deep-link-install-name')?.textContent).toBe('Demo Board');
    expect(api.installPlugin).not.toHaveBeenCalled();
  });

  it('keeps the dialog open with the install error when installing fails', async () => {
    api.previewPlugin.mockResolvedValue(capabilities());
    api.installPlugin.mockRejectedValueOnce(new Error('Download failed'));
    mount();
    await settle();

    query<HTMLButtonElement>('plugin-deep-link-install-confirm')!.click();
    await settle();

    expect(api.installPlugin).toHaveBeenCalledOnce();
    expect(dialogText()).toContain('Download failed');
    expect(onInstalled).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each(['/tmp/evil-plugin', 'file:///tmp/evil.zip', '\\\\attacker\\share\\plugin'])(
    'renders nothing and never previews a local source %s',
    async (unsafe) => {
      source.value = unsafe;
      mount();
      await settle();

      expect(document.body.querySelector('.plugin-deep-link-install-dialog')).toBeNull();
      expect(api.previewPlugin).not.toHaveBeenCalled();
      expect(api.installPlugin).not.toHaveBeenCalled();
    },
  );
});
