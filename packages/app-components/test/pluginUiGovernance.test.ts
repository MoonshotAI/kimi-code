// @vitest-environment jsdom
import { computed, createApp, h, nextTick, reactive, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import { getIcon, type IconName } from '@moonshot-ai/app-ui/icons';
import type {
  AppPluginSummary,
  AppPluginUiGovernance,
  AppPluginUiPermissions,
} from '@moonshot-ai/app-core/api';
import {
  CUSTOM_INSTALL_ROW_ID,
  type PluginsShelfState,
  type PluginViewModel,
} from '@moonshot-ai/app-client/composables';
import type { UiPluginSessionCardEntry } from '@moonshot-ai/app-client/plugins';

const fakes = vi.hoisted(() => ({
  shelfState: null as unknown as PluginsShelfState,
  installSource: vi.fn(),
  installRow: vi.fn(),
  reinstallPlugin: vi.fn(),
  remove: vi.fn(),
  setEnabled: vi.fn(),
  loadPluginCapabilities: vi.fn(),
  getGovernance: vi.fn(),
  approvePendingPermissions: vi.fn(),
  updateDisabledCapabilities: vi.fn(),
  updatePluginSettings: vi.fn(),
  sessionCards: [] as UiPluginSessionCardEntry[],
  triggerSessionCardAction: vi.fn(),
}));

vi.mock('@moonshot-ai/app-client/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-client/composables')>();
  return {
    ...actual,
    canPickLocalPluginDirectory: () => false,
    pickLocalPluginDirectory: vi.fn(async () => null),
    usePlugins: () => ({
      state: fakes.shelfState,
      rows: computed(() => []),
      marketplaceRows: computed(() => []),
      officialRows: computed(() => []),
      curatedRows: computed(() => []),
      capabilityRows: computed(() => []),
      installedRows: computed(() => []),
      installedGroups: computed(() => ({ marketplace: [], custom: [] })),
      installSource: fakes.installSource,
      installRow: fakes.installRow,
      reinstallPlugin: fakes.reinstallPlugin,
      remove: fakes.remove,
      setEnabled: fakes.setEnabled,
      loadPluginCapabilities: fakes.loadPluginCapabilities,
      getGovernance: fakes.getGovernance,
      approvePendingPermissions: fakes.approvePendingPermissions,
      updateDisabledCapabilities: fakes.updateDisabledCapabilities,
      updatePluginSettings: fakes.updatePluginSettings,
      busyKey: (id: string, action: string) => `${id}:${action}`,
    }),
    useMcpAuthorization: () => ({
      states: reactive({}),
      refresh: vi.fn(async () => {}),
      authorize: vi.fn(async () => {}),
      cancel: vi.fn(),
      reset: vi.fn(async () => {}),
      authorizePlugin: vi.fn(async () => {}),
    }),
    useCodeMembership: () => ({
      signedIn: computed(() => true),
      hasCodeMembership: computed(() => true),
      refreshMembership: vi.fn(async () => {}),
      openLogin: vi.fn(),
    }),
  };
});

vi.mock('@moonshot-ai/app-client/plugins', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-client/plugins')>();
  return {
    ...actual,
    useUiPlugins: () => ({
      sessionCards: computed(() => fakes.sessionCards),
      triggerSessionCardAction: fakes.triggerSessionCardAction,
    }),
  };
});

import AddPluginDialog from '../src/extensions/plugins/AddPluginDialog.vue';
import PluginDetails from '../src/extensions/plugins/PluginDetails.vue';
import SessionInfoPluginCards from '../src/extensions/plugins/SessionInfoPluginCards.vue';

describe('UI Plugin Governance, Settings Form, 360px Permission Dialog, and Position ③ Cards', () => {
  let app: App | null = null;
  let host: HTMLDivElement | null = null;

  function mountComponent(component: unknown, props: Record<string, unknown>) {
    host = document.createElement('div');
    document.body.appendChild(host);
    const i18n = createKimiI18n('en');
    app = createApp({
      render: () => h(component as never, props),
    });
    app.use(i18n);
    app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
    app.mount(host);
  }

  async function settle(): Promise<void> {
    await nextTick();
    await Promise.resolve();
    await nextTick();
  }

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    fakes.sessionCards = [];
    fakes.shelfState = reactive<PluginsShelfState>({
      entries: [],
      installed: [],
      capabilities: [],
      uiPluginsEnabled: true,
      assetToken: 'tok-1',
      loaded: true,
      loading: false,
      error: null,
      catalogError: null,
      unsupported: false,
      capabilitiesUnsupported: false,
      capabilitiesLoadFailed: false,
      busy: {},
      rowErrors: {},
    });
    fakes.loadPluginCapabilities.mockResolvedValue({ skills: [], mcpServers: [] });
  });

  afterEach(() => {
    app?.unmount();
    app = null;
    host?.remove();
    host = null;
    document.body.innerHTML = '';
  });

  it('prompts in the 360px permission dialog during custom folder install and passes grantPermissions: true on confirm', async () => {
    const declared: AppPluginUiPermissions = {
      network: ['https://api.example.com'],
      openExternal: true,
      kimi: ['ui:page', 'tools:register'],
    };
    const pendingSummary: AppPluginSummary = {
      id: 'canvas-studio',
      displayName: 'Canvas Studio',
      version: '0.1.0',
      enabled: true,
      state: 'ok',
      skillCount: 0,
      mcpServerCount: 0,
      enabledMcpServerCount: 0,
      hookCount: 0,
      commandCount: 0,
      hasErrors: false,
      source: 'local-path',
      origin: 'custom',
      installedAt: '2026-12-17T00:00:00.000Z',
      originalSource: '/Users/dev/canvas-studio',
      ui: { main: './dist/index.js', entryPath: 'dist/index.js', permissions: declared },
      uiGovernance: {
        pluginId: 'canvas-studio',
        declaredPermissions: declared,
        grantedPermissions: {},
        pendingPermissions: declared,
        hasPendingPermissions: true,
        disabledCapabilities: [],
        effectivePermissions: {},
        settingsSchema: [],
        settings: {},
        secretSetKeys: [],
      },
    };

    fakes.installSource
      .mockResolvedValueOnce(pendingSummary)
      .mockResolvedValueOnce({
        ...pendingSummary,
        uiGovernance: {
          ...pendingSummary.uiGovernance!,
          grantedPermissions: declared,
          pendingPermissions: {},
          hasPendingPermissions: false,
          effectivePermissions: declared,
        },
      });

    const onInstalled = vi.fn();
    mountComponent(AddPluginDialog, { open: true, onInstalled });
    await settle();

    const input = document.body.querySelector<HTMLInputElement>('input');
    expect(input).not.toBeNull();
    input!.value = '/Users/dev/canvas-studio';
    input!.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();

    const form = document.body.querySelector<HTMLFormElement>('#plugin-custom-install-form');
    form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle();

    expect(fakes.installSource).toHaveBeenNthCalledWith(1, '/Users/dev/canvas-studio', {
      grantPermissions: false,
    });

    const permDialog = document.body.querySelector('.plugin-permission-dialog');
    expect(permDialog).not.toBeNull();
    expect(permDialog?.textContent).toContain('Canvas Studio');
    expect(permDialog?.textContent).toContain('https://api.example.com');

    const confirmBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="plugin-permission-confirm"]',
    );
    expect(confirmBtn).not.toBeNull();
    confirmBtn!.click();
    await settle();

    expect(fakes.installSource).toHaveBeenNthCalledWith(2, '/Users/dev/canvas-studio', {
      grantPermissions: true,
    });
    expect(fakes.shelfState.rowErrors[CUSTOM_INSTALL_ROW_ID]).toBeUndefined();
    expect(onInstalled).toHaveBeenCalledOnce();
  });

  it('renders pending authorization banner, settings form (string/boolean/select/secret), and UI & Permissions capability switches', async () => {
    const declared: AppPluginUiPermissions = {
      network: ['https://api.example.com'],
      clipboard: true,
      kimi: ['ui:panel', 'commands:register'],
    };
    const granted: AppPluginUiPermissions = {
      network: ['https://api.example.com'],
      kimi: ['ui:panel'],
    };
    const pending: AppPluginUiPermissions = {
      clipboard: true,
      kimi: ['commands:register'],
    };
    const governance: AppPluginUiGovernance = {
      pluginId: 'acme-board',
      declaredPermissions: declared,
      grantedPermissions: granted,
      pendingPermissions: pending,
      hasPendingPermissions: true,
      disabledCapabilities: [],
      effectivePermissions: granted,
      settingsSchema: [
        { key: 'baseUrl', title: 'Base URL', type: 'string', default: 'https://api.example.com' },
        { key: 'autoSync', title: 'Auto Sync', type: 'boolean', default: true },
        {
          key: 'mode',
          title: 'Sync Mode',
          type: 'select',
          default: 'fast',
          options: [
            { label: 'Fast', value: 'fast' },
            { label: 'Full', value: 'full' },
          ],
        },
        { key: 'apiToken', title: 'API Token', type: 'secret' },
      ],
      settings: { baseUrl: 'https://api.example.com', autoSync: true, mode: 'fast' },
      secretSetKeys: ['apiToken'],
    };

    const summary: AppPluginSummary = {
      id: 'acme-board',
      displayName: 'Acme Board',
      version: '1.1.0',
      enabled: true,
      state: 'ok',
      skillCount: 0,
      mcpServerCount: 0,
      enabledMcpServerCount: 0,
      hookCount: 0,
      commandCount: 0,
      hasErrors: false,
      source: 'local-path',
      origin: 'custom',
      installedAt: '2026-12-17T00:00:00.000Z',
      originalSource: '/Users/dev/acme-board',
      ui: { main: './dist/index.js', entryPath: 'dist/index.js', permissions: declared },
      uiGovernance: governance,
    };

    const row: PluginViewModel = {
      id: 'acme-board',
      installId: 'acme-board',
      installedPlugin: summary,
      capabilityRequired: false,
      capabilityUnavailable: false,
      cloudOnly: false,
      official: false,
      displayName: 'Acme Board',
      shortDescription: 'Project tracker integration',
      updateAvailable: false,
    };

    fakes.approvePendingPermissions.mockResolvedValue({
      ...governance,
      grantedPermissions: declared,
      pendingPermissions: {},
      hasPendingPermissions: false,
    });
    fakes.updatePluginSettings.mockResolvedValue(governance);
    fakes.updateDisabledCapabilities.mockResolvedValue({
      ...governance,
      disabledCapabilities: ['ui:panel'],
    });

    mountComponent(PluginDetails, { row, sourceView: 'installed' });
    await settle();

    const banner = document.body.querySelector('[data-testid="plugin-pending-permissions-banner"]');
    expect(banner).not.toBeNull();

    const authorizeBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="plugin-authorize-pending-btn"]',
    );
    authorizeBtn!.click();
    await settle();

    const dialogConfirm = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="plugin-permission-confirm"]',
    );
    expect(dialogConfirm).not.toBeNull();
    dialogConfirm!.click();
    await settle();
    expect(fakes.approvePendingPermissions).toHaveBeenCalledWith('acme-board');

    const autoSyncSwitch = document.body.querySelector<HTMLButtonElement>(
      '[data-plugin-setting="autoSync"] [role="switch"]',
    );
    autoSyncSwitch!.click();
    await settle();
    expect(fakes.updatePluginSettings).toHaveBeenCalledWith('acme-board', { autoSync: false });

    const secretRow = document.body.querySelector('[data-plugin-setting="apiToken"]')!;
    expect(secretRow.textContent).toContain('Secret saved');
    const secretButtons = [...secretRow.querySelectorAll<HTMLButtonElement>('button')];
    const clearBtn = secretButtons.find((b) => b.textContent?.trim() === 'Clear');
    expect(clearBtn).toBeDefined();
    clearBtn!.click();
    await settle();
    expect(fakes.updatePluginSettings).toHaveBeenCalledWith('acme-board', { apiToken: null });

    const panelCapSwitch = document.body.querySelector<HTMLButtonElement>(
      '[data-plugin-capability="ui:panel"] [role="switch"]',
    );
    expect(panelCapSwitch).not.toBeNull();
    panelCapSwitch!.click();
    await settle();
    expect(fakes.updateDisabledCapabilities).toHaveBeenCalledWith('acme-board', ['ui:panel']);
  });

  it('renders Position ③ flat collapsible session info sections without sunken boxes and collapses multiple cards by default', async () => {
    fakes.sessionCards = [
      {
        key: 'acme-board:sprint',
        pluginId: 'acme-board',
        id: 'sprint',
        title: 'Sprint Progress',
        order: 1,
        data: {
          badge: 'Active',
          tone: 'info',
          progress: { ratio: 0.5, tone: 'normal' },
          rows: [{ label: 'Open', value: '4', tone: 'neutral' }],
          summary: 'Halfway complete',
          actions: [
            { id: 'sync', label: 'Sync Now', targetId: 'sprint:sync' },
            { id: 'open', label: 'Open Board', targetId: 'sprint:open' },
            { id: 'check', label: 'Inspect', targetId: 'sprint:check' },
            { id: 'extra', label: 'Overflow Hidden', targetId: 'sprint:extra' },
          ],
        },
      },
      {
        key: 'canvas-studio:preview',
        pluginId: 'canvas-studio',
        id: 'preview',
        title: 'Canvas Preview',
        order: 2,
        data: {
          rows: [{ label: 'Frames', value: '12', tone: 'success' }],
        },
      },
      {
        key: 'empty-plugin:hidden',
        pluginId: 'empty-plugin',
        id: 'hidden',
        title: 'Hidden Empty Card',
        order: 3,
        data: null,
      },
    ];
    fakes.triggerSessionCardAction.mockResolvedValue(undefined);

    mountComponent(SessionInfoPluginCards, {});
    await settle();

    expect(host?.querySelector('.sipc-card')).toBeNull();
    const sections = [...(host?.querySelectorAll<HTMLElement>('.sipc-section') ?? [])];
    expect(sections).toHaveLength(2);
    expect(host?.textContent).not.toContain('Hidden Empty Card');

    const firstHeading = sections[0]!.querySelector<HTMLButtonElement>('.sipc-heading')!;
    const secondHeading = sections[1]!.querySelector<HTMLButtonElement>('.sipc-heading')!;
    expect(firstHeading.getAttribute('aria-expanded')).toBe('false');
    expect(secondHeading.getAttribute('aria-expanded')).toBe('false');
    expect(sections[0]!.querySelector('.sipc-body')).toBeNull();
    expect(firstHeading.textContent).toContain('Sprint Progress');
    expect(firstHeading.textContent).toContain('Active');
    expect(secondHeading.textContent).toContain('12');

    firstHeading.click();
    await settle();

    expect(firstHeading.getAttribute('aria-expanded')).toBe('true');
    expect(localStorage.getItem('kimi.pluginCardExpanded:acme-board:sprint')).toBe('true');
    expect(sections[0]!.querySelector('.sipc-body')).not.toBeNull();
    expect(sections[0]!.textContent).toContain('Open');
    expect(sections[0]!.textContent).toContain('Halfway complete');

    const actionBtns = [...sections[0]!.querySelectorAll<HTMLButtonElement>('.sipc-actions button')];
    expect(actionBtns).toHaveLength(3);
    expect(actionBtns[0]?.textContent).toContain('Sync Now');
    actionBtns[0]!.click();
    await settle();
    expect(fakes.triggerSessionCardAction).toHaveBeenCalledWith('acme-board', 'sprint:sync');

    firstHeading.click();
    await settle();
    expect(firstHeading.getAttribute('aria-expanded')).toBe('false');
    expect(localStorage.getItem('kimi.pluginCardExpanded:acme-board:sprint')).toBe('false');
    expect(sections[0]!.querySelector('.sipc-body')).toBeNull();
  });
});
