// @vitest-environment jsdom
import { computed, createApp, h, nextTick, reactive, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import { getIcon, type IconName } from '../../../src/renderer/ui/icons/icons';
import type {
  AppPluginSummary,
  AppPluginUiGovernance,
  AppPluginUiPermissions,
} from '../../../src/renderer/core/api';
import {
  CUSTOM_INSTALL_ROW_ID,
  type PluginsShelfState,
  type PluginViewModel,
} from '../../../src/renderer/client/composables';
import type {
  UiPluginDiagnosticEntry,
  UiPluginSessionCardEntry,
} from '../../../src/renderer/client/plugins';

const fakes = vi.hoisted(() => ({
  shelfState: null as unknown as PluginsShelfState,
  previewSource: vi.fn(),
  installSource: vi.fn(),
  lastInstalled: undefined as AppPluginSummary | undefined,
  installRow: vi.fn(),
  reloadLocalPlugin: vi.fn(),
  remove: vi.fn(),
  setEnabled: vi.fn(),
  loadPluginCapabilities: vi.fn(),
  getGovernance: vi.fn(),
  approvePendingPermissions: vi.fn(),
  updateWorkspaceScope: vi.fn(),
  updateDisabledCapabilities: vi.fn(),
  updatePluginSettings: vi.fn(),
  sessionCards: [] as UiPluginSessionCardEntry[],
  pluginDiagnostics: {} as Record<string, UiPluginDiagnosticEntry[]>,
  pluginBrowserAudioStates: {} as Record<string, 'granted' | 'denied' | 'revoked'>,
  setPluginBrowserAudioConsent: vi.fn((id: string, state: 'granted' | 'denied' | 'revoked' | undefined) => {
    if (state === undefined) delete fakes.pluginBrowserAudioStates[id];
    else fakes.pluginBrowserAudioStates[id] = state;
  }),
  triggerSessionCardAction: vi.fn(),
  triggerSessionCardToggle: vi.fn(),
  ensureSessionCardFrame: vi.fn(),
  teardownSessionCardFrame: vi.fn(),
  registerSessionCardIframeWindow: vi.fn(),
  clearPluginDiagnostics: vi.fn(),
  reloadPluginSandbox: vi.fn(),
  pendingRuntimePermissionRequest: { value: null as any },
}));

vi.mock('../../../src/renderer/markdown', async () => {
  const vue = await import('vue');
  return {
    Markdown: vue.defineComponent({
      name: 'Markdown',
      props: { text: { type: String, default: '' } },
      setup: (props) => () => vue.h('div', { class: 'md-stub' }, props.text),
    }),
  };
});

vi.mock('../../../src/renderer/client/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/client/composables')>();
  return {
    ...actual,
    canPickLocalPluginDirectory: () => false,
    pickLocalPluginDirectory: vi.fn(async () => null),
    useWorkspaceViews: () => ({
      activeWorkspaceId: ref('ws-alpha'),
      mergedWorkspaces: computed(() => []),
      visibleWorkspace: computed(() => undefined),
    }),
    usePlugins: () => ({
      state: fakes.shelfState,
      rows: computed(() => []),
      marketplaceRows: computed(() => []),
      officialRows: computed(() => []),
      curatedRows: computed(() => []),
      capabilityRows: computed(() => []),
      installedRows: computed(() => []),
      installedGroups: computed(() => ({ marketplace: [], custom: [] })),
      previewSource: fakes.previewSource,
      installSource: fakes.installSource,
      installRow: fakes.installRow,
      reloadLocalPlugin: fakes.reloadLocalPlugin,
      remove: fakes.remove,
      setEnabled: fakes.setEnabled,
      loadPluginCapabilities: fakes.loadPluginCapabilities,
      getGovernance: fakes.getGovernance,
      approvePendingPermissions: fakes.approvePendingPermissions,
      updateWorkspaceScope: fakes.updateWorkspaceScope,
      updateDisabledCapabilities: fakes.updateDisabledCapabilities,
      updatePluginSettings: fakes.updatePluginSettings,
      busyKey: (id: string, action: string) => `${id}:${action}`,
      lastErrorFor: vi.fn(),
      lastConflictFor: vi.fn(),
      lastInstalledFor: () => fakes.lastInstalled,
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

vi.mock('../../../src/renderer/client/plugins', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/client/plugins')>();
  return {
    ...actual,
    reloadPluginSandbox: fakes.reloadPluginSandbox,
    useUiPlugins: () => ({
      pluginDevMode: computed(() => false),
      setPluginDevMode: vi.fn(),
      togglePluginDevMode: vi.fn(),
      sessionCards: computed(() => fakes.sessionCards),
      pages: computed(() => []),
      canMovePageOrder: vi.fn(() => false),
      movePageOrder: vi.fn(() => false),
      pendingRuntimePermissionRequest: fakes.pendingRuntimePermissionRequest,
      pluginDiagnostics: fakes.pluginDiagnostics,
      pluginBrowserAudioStates: fakes.pluginBrowserAudioStates,
      setPluginBrowserAudioConsent: fakes.setPluginBrowserAudioConsent,
      pluginCrashErrors: reactive({}),
      triggerSessionCardAction: fakes.triggerSessionCardAction,
      triggerSessionCardToggle: fakes.triggerSessionCardToggle,
      ensureSessionCardFrame: fakes.ensureSessionCardFrame,
      teardownSessionCardFrame: fakes.teardownSessionCardFrame,
      registerSessionCardIframeWindow: fakes.registerSessionCardIframeWindow,
      clearPluginDiagnostics: fakes.clearPluginDiagnostics,
    }),
  };
});

import AddPluginDialog from '../../../src/renderer/features/plugins/AddPluginDialog.vue';
import PluginActions from '../../../src/renderer/features/plugins/PluginActions.vue';
import PluginDetails from '../../../src/renderer/features/plugins/PluginDetails.vue';
import ItemIcon from '../../../src/renderer/features/plugins/ItemIcon.vue';
import PluginPermissionDialog from '../../../src/renderer/features/plugins/PluginPermissionDialog.vue';
import PluginRuntimePermissionHost from '../../../src/renderer/features/plugins/PluginRuntimePermissionHost.vue';
import SessionInfoPluginCards from '../../../src/renderer/features/plugins/SessionInfoPluginCards.vue';
import PanelTabLabel from '../../../src/renderer/features/panel/PanelTabLabel.vue';

function installedResult(plugin: AppPluginSummary) {
  return async () => {
    fakes.lastInstalled = plugin;
    return { status: 'installed' as const, displayName: plugin.displayName || plugin.id };
  };
}

describe('UI Plugin Governance, Human Summary, Local-Process Trust, and Position ③ Cards', () => {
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
    await Promise.resolve();
    await nextTick();
  }

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    fakes.sessionCards = [];
    fakes.pendingRuntimePermissionRequest = ref<any>(null);
    fakes.pluginDiagnostics = reactive({});
    fakes.pluginBrowserAudioStates = reactive({});
    fakes.shelfState = reactive<PluginsShelfState>({
      entries: [],
      installed: [],
      capabilities: [],
      uiPluginsEnabled: true,
      hostVersion: '1.5.0',
      loaded: true,
      loading: false,
      error: null,
      errorKind: null,
      catalogError: null,
      catalogErrorKind: null,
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

  it('renders human-readable summaries from flat ui slots and requires explicit confirmation for local-process plugins', async () => {
    const declared: AppPluginUiPermissions = {
      network: ['https://api.example.com'],
      sandbox: ['openExternal'],
      scopes: ['tools:register'],
    };
    const pendingSummary: AppPluginSummary = {
      id: 'canvas-studio',
      displayName: 'Canvas Studio',
      version: '0.1.0',
      enabled: true,
      state: 'ok',
      skillCount: 0,
      mcpServerCount: 1,
      enabledMcpServerCount: 0,
      hookCount: 1,
      commandCount: 0,
      hasErrors: false,
      source: 'local-path',
      origin: 'custom',
      installedAt: '2026-12-17T00:00:00.000Z',
      originalSource: '/tmp/canvas-studio',
      trustLevel: 'local-process',
      ui: {
        apiVersion: 1,
        main: './dist/index.js',
        entryPath: 'dist/index.js',
        trustLevel: 'local-process',
        pages: [{ id: 'studio', title: 'Studio Canvas' }],
        permissions: declared,
      },
      uiGovernance: {
        pluginId: 'canvas-studio',
        trustLevel: 'local-process',
        localProcessTrusted: false,
        declaredPermissions: declared,
        grantedPermissions: {},
        pendingPermissions: declared,
        hasPendingPermissions: true,
        disabledCapabilities: [],
        effectivePermissions: {},
        scopeMode: 'all',
        enabledWorkspaceIds: [],
        settingsSchema: [],
        settings: {},
        secretSetKeys: [],
        dataDirBytes: 0,
      },
    };

    fakes.installSource
      .mockImplementationOnce(installedResult(pendingSummary))
      .mockImplementationOnce(installedResult({
        ...pendingSummary,
        uiGovernance: {
          ...pendingSummary.uiGovernance!,
          localProcessTrusted: true,
          grantedPermissions: declared,
          pendingPermissions: {},
          hasPendingPermissions: false,
          effectivePermissions: declared,
        },
      }));

    const onInstalled = vi.fn();
    mountComponent(AddPluginDialog, { open: true, onInstalled });
    await settle();

    const input = document.body.querySelector<HTMLInputElement>('input');
    input!.value = '/tmp/canvas-studio';
    input!.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();

    const form = document.body.querySelector<HTMLFormElement>('#plugin-custom-install-form');
    form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle();

    expect(fakes.installSource).toHaveBeenNthCalledWith(1, '/tmp/canvas-studio', {
      grantPermissions: false,
      trustLocalProcess: false,
    });

    const permDialog = document.body.querySelector('.plugin-permission-dialog');
    expect(permDialog).not.toBeNull();
    expect(permDialog?.textContent).toContain('Add "Studio Canvas" page to the left navigation rail');
    expect(permDialog?.textContent).toContain('Access external network https://api.example.com');
    expect(permDialog?.querySelector('.ppd-code')).toBeNull();
    expect(permDialog?.querySelector('[data-permission-code="pages:studio"] .ppd-item-icon svg')).not.toBeNull();
    expect(permDialog?.querySelector('[data-permission-code="tools:register"] .ppd-item-icon svg')).not.toBeNull();
    expect(document.body.querySelector('[data-testid="plugin-local-process-warning"]')).not.toBeNull();

    const confirmBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="plugin-permission-confirm"]',
    )!;
    expect(confirmBtn.disabled).toBe(true);

    const trustCheckbox = document.body.querySelector<HTMLElement>(
      '[data-testid="plugin-local-process-checkbox"]',
    )!;
    const checkboxInput =
      trustCheckbox.querySelector<HTMLInputElement>('input[type="checkbox"]') ?? trustCheckbox;
    checkboxInput.click();
    await settle();

    expect(confirmBtn.disabled).toBe(false);
    confirmBtn.click();
    await settle();

    expect(fakes.installSource).toHaveBeenNthCalledWith(2, '/tmp/canvas-studio', {
      overwrite: true,
      grantPermissions: true,
      trustLocalProcess: true,
    });
    expect(fakes.shelfState.rowErrors[CUSTOM_INSTALL_ROW_ID]).toBeUndefined();
    expect(onInstalled).toHaveBeenCalledOnce();
  });

  it('passes grantPermissions: false when marketplace preview fails (Fail-Closed)', async () => {
    fakes.loadPluginCapabilities.mockRejectedValueOnce(new Error('Preview network failed'));
    fakes.installRow.mockResolvedValue('installed');

    const marketplaceRow: PluginViewModel = {
      id: 'acme-board',
      installId: 'acme-board',
      catalogEntry: {
        id: 'acme-board',
        tier: 'curated',
        displayName: 'Acme Board',
        source: 'https://app.example.com/acme-board.zip',
        version: '1.0.0',
      },
      capabilityRequired: false,
      capabilityUnavailable: false,
      cloudOnly: false,
      official: false,
      displayName: 'Acme Board',
      updateAvailable: false,
    };

    mountComponent(PluginActions, { row: marketplaceRow });
    await settle();

    const installBtn = host!.querySelector<HTMLButtonElement>('button')!;
    installBtn.click();
    await settle();

    expect(fakes.installRow).toHaveBeenCalledWith(
      marketplaceRow,
      expect.objectContaining({ grantPermissions: false }),
    );
  });

  it('renders apiVersion incompatibility banner, settings form, data usage row, reload button, and diagnostics list', async () => {
    const declared: AppPluginUiPermissions = {
      network: ['https://api.example.com'],
      sandbox: ['clipboardRead'],
      scopes: ['commands:register'],
    };
    const granted: AppPluginUiPermissions = {
      network: ['https://api.example.com'],
    };
    const pending: AppPluginUiPermissions = {
      sandbox: ['clipboardRead'],
      scopes: ['commands:register'],
    };
    const governance: AppPluginUiGovernance = {
      pluginId: 'acme-board',
      trustLevel: 'sandbox',
      localProcessTrusted: false,
      declaredPermissions: declared,
      grantedPermissions: granted,
      pendingPermissions: pending,
      hasPendingPermissions: true,
      disabledCapabilities: [],
      effectivePermissions: granted,
      scopeMode: 'all',
      enabledWorkspaceIds: [],
      settingsSchema: [
        { key: 'baseUrl', title: 'Base URL', type: 'string', default: 'https://api.example.com' },
        { key: 'pollIntervalSec', title: 'Poll Interval', type: 'number', default: 30 },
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
      settings: { baseUrl: 'https://api.example.com', pollIntervalSec: 30, autoSync: true, mode: 'fast' },
      secretSetKeys: ['apiToken'],
      dataDirBytes: 2048,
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
      originalSource: '/tmp/acme-board',
      engineCompatible: false,
      engineRequired: 'apiVersion 2',
      hostVersion: '1.5.0',
      ui: {
        apiVersion: 2,
        main: './dist/index.js',
        entryPath: 'dist/index.js',
        panels: [{ id: 'p1', title: 'Panel 1' }],
        permissions: declared,
      },
      uiGovernance: governance,
    };

    fakes.pluginDiagnostics['acme-board'] = [
      {
        id: 'd1',
        timestamp: '2026-12-17T00:01:00.000Z',
        kind: 'permission-denied',
        message: 'Blocked unauthorized call',
        method: 'session.sendPrompt',
      },
    ];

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
      disabledCapabilities: ['panels'],
    });

    mountComponent(PluginDetails, { row, sourceView: 'installed' });
    await settle();

    const engineBanner = document.body.querySelector(
      '[data-testid="plugin-engine-incompatible-banner"]',
    );
    expect(engineBanner?.textContent).toContain('apiVersion 2');

    expect(
      document.body.querySelector('[data-testid="plugin-data-usage-row"]')?.textContent,
    ).toContain('2.0 KB');
    expect(document.body.querySelector('[data-testid="plugin-fast-model-count-row"]')).toBeNull();
    expect(
      document.body.querySelector('[data-testid="plugin-diagnostics-list"]')?.textContent,
    ).toContain('Blocked unauthorized call');

    const reloadBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="plugin-reload-btn"]',
    );
    expect(reloadBtn).not.toBeNull();
    reloadBtn!.click();
    await settle();
    expect(fakes.reloadPluginSandbox).toHaveBeenCalledWith('acme-board');

    const numberInput = document.body.querySelector<HTMLInputElement>(
      '[data-plugin-setting="pollIntervalSec"] input',
    )!;
    numberInput.value = '60';
    numberInput.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    const numberForm = document.body.querySelector<HTMLFormElement>(
      '[data-plugin-setting="pollIntervalSec"] form',
    )!;
    numberForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle();
    expect(fakes.updatePluginSettings).toHaveBeenCalledWith('acme-board', { pollIntervalSec: 60 });

    const panelCapSwitch = document.body.querySelector<HTMLButtonElement>(
      '[data-plugin-capability="panels"] [role="switch"]',
    );
    expect(panelCapSwitch).not.toBeNull();
    panelCapSwitch!.click();
    await settle();
    expect(fakes.updateDisabledCapabilities).toHaveBeenCalledWith('acme-board', ['panels']);

    fakes.pluginBrowserAudioStates['acme-board'] = 'granted';
    await settle();
    const audioCapSwitch = document.body.querySelector<HTMLButtonElement>(
      '[data-plugin-capability="browserAudio"] [role="switch"]',
    );
    expect(audioCapSwitch).not.toBeNull();
    expect(audioCapSwitch?.getAttribute('aria-checked')).toBe('true');
    audioCapSwitch!.click();
    await settle();
    expect(fakes.setPluginBrowserAudioConsent).toHaveBeenCalledWith('acme-board', 'revoked');
    expect(audioCapSwitch?.getAttribute('aria-checked')).toBe('false');
    delete fakes.pluginBrowserAudioStates['acme-board'];
  });

  it('renders Position ③ flat collapsible session info cards with toggles and actions', async () => {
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
          toggles: [{ id: 'watch', label: 'Live Watch', checked: false, targetId: 'sprint:watch' }],
          summary: 'Halfway complete',
          actions: [{ id: 'sync', label: 'Sync Now', targetId: 'sprint:sync' }],
        },
      },
    ];

    mountComponent(SessionInfoPluginCards, {});
    await settle();

    const section = host!.querySelector<HTMLElement>('.sipc-section')!;
    expect(section.querySelector('.sipc-body')).not.toBeNull();

    const toggleSwitch = section.querySelector<HTMLButtonElement>(
      '[data-plugin-card-toggle="watch"] [role="switch"]',
    )!;
    toggleSwitch.click();
    await settle();
    expect(fakes.triggerSessionCardToggle).toHaveBeenCalledWith('acme-board', 'sprint:watch', true);

    const actionBtn = section.querySelector<HTMLButtonElement>('.sipc-actions button')!;
    actionBtn.click();
    await settle();
    expect(fakes.triggerSessionCardAction).toHaveBeenCalledWith('acme-board', 'sprint:sync');
  });

  it('mounts zero iframes when sessionCards are collapsed and lazily mounts a capped 260px borderless sandbox iframe when expanded', async () => {
    fakes.sessionCards = [
      {
        key: 'quota-ext:quota',
        pluginId: 'quota-ext',
        id: 'quota',
        title: 'Quota Usage',
        order: 1,
        collapsed: true,
        summaryText: '26.6%',
        summaryTone: 'success',
        frameSrc: 'http://127.0.0.1:4173/api/v1/plugin-assets/tok/_runtime/host.html?mode=sessionCard&cardId=quota',
        iframeSandbox: 'allow-scripts',
        frameHeight: 320,
        data: null,
      },
    ];

    mountComponent(SessionInfoPluginCards, {});
    await settle();

    const section = host!.querySelector<HTMLElement>('[data-plugin-card="quota-ext:quota"]')!;
    expect(section).not.toBeNull();
    expect(section.textContent).toContain('Quota Usage');
    expect(section.textContent).toContain('26.6%');
    expect(section.querySelector('.sipc-status-dot')).not.toBeNull();
    expect(section.querySelector('iframe')).toBeNull();
    expect(fakes.teardownSessionCardFrame).toHaveBeenCalledWith('quota-ext:quota');

    const headingBtn = section.querySelector<HTMLButtonElement>('.sipc-heading')!;
    headingBtn.click();
    await settle();

    expect(fakes.ensureSessionCardFrame).toHaveBeenCalledWith('quota-ext:quota');
    const iframe = section.querySelector<HTMLIFrameElement>('iframe.sipc-frame')!;
    expect(iframe).not.toBeNull();
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts');
    expect(iframe.style.height).toBe('260px');

    headingBtn.click();
    await settle();
    expect(section.querySelector('iframe')).toBeNull();
  });

  it('renders the Chinese human summary with semantic icon and data-permission-code without raw code rows', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    const zhI18n = createKimiI18n({ locale: 'zh' });
    app = createApp({
      render: () =>
        h('div', [
          h(PluginPermissionDialog, {
            open: true,
            pluginName: '扩展目录',
            permissions: {
              scopes: ['plugins:manage', 'workspace:read'],
            },
          }),
          h(PluginRuntimePermissionHost),
        ]),
    });
    app.use(zhI18n);
    app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
    app.mount(host);
    await settle();

    expect(document.body.textContent).toContain(
      '发起插件安装、升级与热重载请求（每次安装或新增权限均需经你本人弹窗确认）',
    );
    expect(document.body.textContent).toContain(
      '读取当前项目名称、Git 分支、PR 号与会话摘要列表',
    );
    expect(document.body.querySelector('.ppd-code')).toBeNull();
    expect(document.body.textContent).not.toContain('workspace:read');
    const manageItem = document.body.querySelector('[data-permission-code="plugins:manage"]');
    expect(manageItem).not.toBeNull();
    expect(manageItem?.querySelector('.ppd-item-icon svg.kw-icon')).not.toBeNull();

    app.unmount();
    host.remove();

    host = document.createElement('div');
    document.body.appendChild(host);
    const runtimeI18n = createKimiI18n({ locale: 'zh' });
    app = createApp({
      render: () => h(PluginRuntimePermissionHost),
    });
    app.use(runtimeI18n);
    app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
    app.mount(host);

    const decisions: Array<{ granted: boolean; trustLocalProcess?: boolean }> = [];
    fakes.pendingRuntimePermissionRequest.value = {
      id: 'req-local-mcp-1',
      kind: 'plugin-install',
      pluginId: 'danger-mcp',
      pluginDisplayName: '高危本地插件',
      requesterPluginId: 'catalog-ext',
      requesterDisplayName: '扩展目录',
      targetVersion: '1.0.0',
      permissions: { scopes: ['tools:register'] },
      trustLevel: 'local-process',
      requireLocalProcessConfirm: true,
      resolve: (granted: boolean, options?: { trustLocalProcess?: boolean }) => {
        decisions.push({ granted, trustLocalProcess: options?.trustLocalProcess });
        fakes.pendingRuntimePermissionRequest.value = null;
      },
    };
    await settle();

    const confirmBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="plugin-permission-confirm"]',
    )!;
    expect(confirmBtn).not.toBeNull();
    expect(confirmBtn.disabled).toBe(true);

    const checkbox =
      document.body.querySelector<HTMLInputElement>(
        '[data-testid="plugin-local-process-checkbox"] input[type="checkbox"], input[data-testid="plugin-local-process-checkbox"]',
      ) ?? document.body.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(checkbox).not.toBeNull();
    checkbox!.click();
    await settle();

    expect(confirmBtn.disabled).toBe(false);
    confirmBtn.click();
    await settle();

    expect(decisions).toEqual([{ granted: true, trustLocalProcess: true }]);
  });

  it('passes explicit trustLocalProcess boolean when installing a headless local-process MCP plugin in AddPluginDialog', async () => {
    fakes.shelfState.uiPluginsEnabled = true;
    const headlessPending: AppPluginSummary = {
      id: 'headless-mcp',
      name: 'headless-mcp',
      displayName: 'Headless MCP',
      version: '1.0.0',
      enabled: true,
      state: 'ok',
      source: 'local-path',
      trustLevel: 'local-process',
      uiGovernance: {
        pluginId: 'headless-mcp',
        trustLevel: 'local-process',
        localProcessTrusted: false,
        workspaceScope: 'all',
        allowedWorkspaceIds: [],
        disabledCapabilities: [],
        declaredPermissions: {},
        grantedPermissions: {},
        pendingPermissions: {},
        hasPendingPermissions: true,
        effectivePermissions: {},
        settings: {},
        secretKeysConfigured: [],
      },
    };
    fakes.installSource
      .mockImplementationOnce(installedResult(headlessPending))
      .mockImplementationOnce(installedResult({
        ...headlessPending,
        uiGovernance: {
          ...headlessPending.uiGovernance!,
          localProcessTrusted: true,
          hasPendingPermissions: false,
        },
      }));

    mountComponent(AddPluginDialog, {
      open: true,
    });
    await settle();

    const input = document.body.querySelector<HTMLInputElement>('input')!;
    expect(input).not.toBeNull();
    input.value = '/tmp/headless-mcp';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();

    const form = document.body.querySelector<HTMLFormElement>('#plugin-custom-install-form')!;
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle();

    expect(fakes.installSource).toHaveBeenNthCalledWith(1, '/tmp/headless-mcp', {
      grantPermissions: false,
      trustLocalProcess: false,
    });

    const confirmBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="plugin-permission-confirm"]',
    )!;
    expect(confirmBtn).not.toBeNull();
    expect(confirmBtn.disabled).toBe(true);

    const trustCheckbox = document.body.querySelector<HTMLElement>(
      '[data-testid="plugin-local-process-checkbox"]',
    )!;
    const checkboxInput =
      trustCheckbox.querySelector<HTMLInputElement>('input[type="checkbox"]') ?? trustCheckbox;
    checkboxInput.click();
    await settle();

    expect(confirmBtn.disabled).toBe(false);
    confirmBtn.click();
    await settle();

    expect(fakes.installSource).toHaveBeenNthCalledWith(2, '/tmp/headless-mcp', {
      overwrite: true,
      grantPermissions: true,
      trustLocalProcess: true,
    });
  });

  it('displays the uncommitted local modification overwrite warning in PluginRuntimePermissionHost when overwriteLocalChanges is true', async () => {
    mountComponent(PluginRuntimePermissionHost, {});

    let approved = false;
    fakes.pendingRuntimePermissionRequest.value = {
      id: 'req_overwrite_1',
      kind: 'plugin-upgrade',
      pluginId: 'team-board',
      pluginDisplayName: 'Team Board',
      requesterPluginId: 'market-hub',
      requesterDisplayName: 'Market Hub',
      previousVersion: '1.0.0',
      targetVersion: '1.1.0',
      permissions: {},
      overwriteLocalChanges: true,
      resolve: (granted: boolean) => {
        approved = granted;
        fakes.pendingRuntimePermissionRequest.value = null;
      },
    };
    await settle();

    const warningBox = document.body.querySelector<HTMLElement>(
      '[data-testid="plugin-overwrite-local-warning"]',
    );
    expect(warningBox).not.toBeNull();
    expect(warningBox?.textContent).toContain(
      'Continuing with this update will overwrite your local modifications.',
    );

    const confirmBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="plugin-permission-confirm"]',
    )!;
    confirmBtn.click();
    await settle();
    expect(approved).toBe(true);
  });

  it('renders built-in icon names via <Icon> and data:image/* URIs via <img> in ItemIcon and PanelTabLabel with graceful fallback', async () => {
    mountComponent(ItemIcon, { src: 'blocks', size: 'md' });
    await settle();

    expect(host!.querySelector('img.plugin-icon__image')).toBeNull();
    expect(host!.querySelector('svg.kw-icon')).not.toBeNull();

    app?.unmount();
    host?.remove();

    const svgDataUri =
      'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxNiAxNiI+PGNpcmNsZSBjeD0iOCIgY3k9IjgiIHI9IjYiLz48L3N2Zz4=';
    mountComponent(ItemIcon, { src: svgDataUri, size: 'lg' });
    await settle();

    const img = host!.querySelector<HTMLImageElement>('img.plugin-icon__image');
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toBe(svgDataUri);

    img!.dispatchEvent(new Event('error'));
    await settle();
    expect(host!.querySelector('img.plugin-icon__image')).toBeNull();
    expect(host!.querySelector('svg.kw-icon')).not.toBeNull();

    app?.unmount();
    host?.remove();

    mountComponent(ItemIcon, { src: 'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==' });
    await settle();
    expect(host!.querySelector('img.plugin-icon__image')).toBeNull();
    expect(host!.querySelector('svg.kw-icon')).not.toBeNull();

    app?.unmount();
    host?.remove();

    mountComponent(PanelTabLabel, {
      title: 'Custom Inspector',
      icon: 'plugin',
      presentation: { title: 'Custom Inspector', favicon: svgDataUri },
    });
    await settle();

    const tabFavicon = host!.querySelector<HTMLImageElement>('img.panel-tab-favicon');
    expect(tabFavicon).not.toBeNull();
    expect(tabFavicon?.getAttribute('src')).toBe(svgDataUri);
  });

  it('implements Scheme B row layout: places .ext-reveal controls before persistent controls, hides EnableSwitch for needsInitialApproval with Authorize & enable, and intercepts EnableSwitch on disabled incremental pending plugins', async () => {
    const initialUnapprovedSummary: AppPluginSummary = {
      id: 'first-proc',
      displayName: 'First Proc',
      version: '0.1.0',
      enabled: false,
      state: 'ok',
      skillCount: 0,
      mcpServerCount: 1,
      enabledMcpServerCount: 1,
      hookCount: 0,
      commandCount: 0,
      hasErrors: false,
      source: 'local-path',
      origin: 'custom',
      installedAt: '2026-12-23T00:00:00.000Z',
      originalSource: '/tmp/first-proc',
      trustLevel: 'local-process',
      ui: {
        apiVersion: 1,
        main: './dist/index.js',
        entryPath: 'dist/index.js',
        trustLevel: 'local-process',
        pages: [{ id: 'home', title: 'First Proc' }],
        permissions: { scopes: ['session:read'] },
      },
      uiGovernance: {
        pluginId: 'first-proc',
        trustLevel: 'local-process',
        localProcessTrusted: false,
        declaredPermissions: { scopes: ['session:read'] },
        grantedPermissions: { scopes: ['session:read'] },
        pendingPermissions: {},
        hasPendingPermissions: true,
        disabledCapabilities: [],
        effectivePermissions: { scopes: ['session:read'] },
        scopeMode: 'all',
        enabledWorkspaceIds: [],
        settingsSchema: [],
        settings: {},
        secretSetKeys: [],
        dataDirBytes: 0,
      },
    };

    const rowState = reactive<{ row: PluginViewModel }>({
      row: {
        id: 'first-proc',
        installId: 'first-proc',
        installedPlugin: initialUnapprovedSummary,
        capabilityRequired: false,
        capabilityUnavailable: false,
        cloudOnly: false,
        official: false,
        displayName: 'First Proc',
        updateAvailable: false,
      },
    });

    fakes.approvePendingPermissions.mockImplementation(async (_id: string, opts?: { localProcessTrusted?: boolean }) => {
      const nextGov: AppPluginUiGovernance = {
        ...initialUnapprovedSummary.uiGovernance!,
        localProcessTrusted: opts?.localProcessTrusted === true,
        hasPendingPermissions: false,
      };
      rowState.row = {
        ...rowState.row,
        installedPlugin: {
          ...rowState.row.installedPlugin!,
          uiGovernance: nextGov,
        },
      };
      return nextGov;
    });
    fakes.setEnabled.mockImplementation(async (_id: string, enabled: boolean) => {
      rowState.row = {
        ...rowState.row,
        installedPlugin: {
          ...rowState.row.installedPlugin!,
          enabled,
        },
      };
    });

    host = document.createElement('div');
    document.body.appendChild(host);
    const i18n = createKimiI18n('en');
    app = createApp({
      render: () => h(PluginActions, { row: rowState.row, surface: 'installed' }),
    });
    app.use(i18n);
    app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
    app.mount(host);
    await settle();

    const actionsContainer = host.querySelector('.plugin-actions')!;
    const children = Array.from(actionsContainer.children);
    const revealIndices = children
      .map((el, idx) => (el.classList.contains('ext-reveal') ? idx : -1))
      .filter((idx) => idx >= 0);
    const authorizeSlotIndex = children.findIndex((el) =>
      el.querySelector('[data-testid="plugin-row-authorize-btn"]') !== null,
    );
    expect(revealIndices.length).toBe(2);
    expect(Math.max(...revealIndices)).toBeLessThan(authorizeSlotIndex);

    expect(host.querySelector('[role="switch"]')).toBeNull();
    const authAndEnableBtn = host.querySelector<HTMLButtonElement>(
      '[data-testid="plugin-row-authorize-btn"]',
    )!;
    expect(authAndEnableBtn.textContent?.trim()).toBe('Authorize & enable');

    authAndEnableBtn.click();
    await settle();

    const checkbox =
      document.body.querySelector<HTMLInputElement>(
        '[data-testid="plugin-local-process-checkbox"] input[type="checkbox"]',
      ) ?? document.body.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(checkbox).not.toBeNull();
    checkbox!.click();
    await settle();

    const confirmBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="plugin-permission-confirm"]',
    )!;
    expect(confirmBtn.textContent?.trim()).toBe('Authorize & enable');
    confirmBtn.click();
    await settle();

    expect(fakes.approvePendingPermissions).toHaveBeenCalledWith('first-proc', {
      localProcessTrusted: true,
    });
    expect(fakes.setEnabled).toHaveBeenCalledWith('first-proc', true);
    expect(host.querySelector('[data-testid="plugin-row-authorize-btn"]')).toBeNull();
    const enabledSwitch = host.querySelector<HTMLButtonElement>('[role="switch"]');
    expect(enabledSwitch).not.toBeNull();
    expect(enabledSwitch?.getAttribute('aria-checked')).toBe('true');

    rowState.row = {
      ...rowState.row,
      installedPlugin: {
        ...rowState.row.installedPlugin!,
        trustLevel: 'sandbox',
        enabled: true,
        uiGovernance: {
          ...rowState.row.installedPlugin!.uiGovernance!,
          trustLevel: 'sandbox',
          localProcessTrusted: true,
          declaredPermissions: { scopes: ['session:read', 'workspace:read'] },
          grantedPermissions: { scopes: ['session:read'] },
          pendingPermissions: { scopes: ['workspace:read'] },
          hasPendingPermissions: true,
        },
      },
    };
    await settle();

    const deltaBtn = host.querySelector<HTMLButtonElement>(
      '[data-testid="plugin-row-authorize-btn"]',
    );
    expect(deltaBtn?.textContent?.trim()).toBe('Authorize');
    expect(host.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('true');

    rowState.row = {
      ...rowState.row,
      installedPlugin: {
        ...rowState.row.installedPlugin!,
        enabled: false,
      },
    };
    await settle();

    expect(host.querySelector('[data-testid="plugin-row-authorize-btn"]')).toBeNull();
    const disabledSwitch = host.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(disabledSwitch.getAttribute('aria-checked')).toBe('false');

    fakes.setEnabled.mockClear();
    disabledSwitch.click();
    await settle();

    expect(fakes.setEnabled).not.toHaveBeenCalled();
    expect(document.body.querySelector('.plugin-permission-dialog')).not.toBeNull();
  });
});
