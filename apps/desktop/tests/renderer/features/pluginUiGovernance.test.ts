// @vitest-environment jsdom
import { computed, createApp, h, nextTick, reactive, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import { getIcon, type IconName } from '../../../src/renderer/ui/icons/icons';
import type {
  AppPluginCapabilities,
  AppPluginSummary,
  AppPluginUiGovernance,
  AppPluginUiPermissions,
} from '../../../src/renderer/core/api';
import {
  CUSTOM_INSTALL_ROW_ID,
  type PluginsShelfState,
  type PluginViewModel,
} from '../../../src/renderer/client/composables';
import type { UiPluginSessionCardEntry } from '../../../src/renderer/client/plugins';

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
  clearPluginData: vi.fn(),
  updatePluginSettings: vi.fn(),
  sessionCards: [] as UiPluginSessionCardEntry[],
  triggerSessionCardAction: vi.fn(),
  triggerSessionCardToggle: vi.fn(),
  ensureSessionCardFrame: vi.fn(),
  teardownSessionCardFrame: vi.fn(),
  registerSessionCardIframeWindow: vi.fn(),
  reloadPluginSandbox: vi.fn(),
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
      installedGroups: computed(() => ({ marketplace: [], custom: [], managed: [] })),
      previewSource: fakes.previewSource,
      installSource: fakes.installSource,
      installRow: fakes.installRow,
      reloadLocalPlugin: fakes.reloadLocalPlugin,
      remove: fakes.remove,
      setEnabled: fakes.setEnabled,
      loadPluginCapabilities: fakes.loadPluginCapabilities,
      getGovernance: fakes.getGovernance,
      approvePendingPermissions: fakes.approvePendingPermissions,
      clearPluginData: fakes.clearPluginData,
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
      pluginCrashErrors: reactive({}),
      triggerSessionCardAction: fakes.triggerSessionCardAction,
      triggerSessionCardToggle: fakes.triggerSessionCardToggle,
      ensureSessionCardFrame: fakes.ensureSessionCardFrame,
      teardownSessionCardFrame: fakes.teardownSessionCardFrame,
      registerSessionCardIframeWindow: fakes.registerSessionCardIframeWindow,
    }),
  };
});

import AddPluginDialog, { type CustomPluginConfirmRequest } from '../../../src/renderer/features/plugins/AddPluginDialog.vue';
import PluginActions from '../../../src/renderer/features/plugins/PluginActions.vue';
import PluginDetails from '../../../src/renderer/features/plugins/PluginDetails.vue';
import ItemIcon from '../../../src/renderer/features/plugins/ItemIcon.vue';
import PluginPermissionDialog from '../../../src/renderer/features/plugins/PluginPermissionDialog.vue';
import SessionInfoPluginCards from '../../../src/renderer/features/plugins/SessionInfoPluginCards.vue';
import PanelTabLabel from '../../../src/renderer/features/panel/PanelTabLabel.vue';

describe('UI Plugin Governance, Unified Permission Dialog, Local-Process Trust, and Position ③ Cards', () => {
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
    fakes.shelfState = reactive<PluginsShelfState>({
      entries: [],
      installed: [],
      capabilities: [],
      uiPluginsEnabled: true,
      hostVersion: '1.5.0',
      loaded: true,
      catalogLoaded: true,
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

  it('hands off from clean AddPluginDialog input form to unified PluginPermissionDialog with entry overview, aggregated permissions, and local-process trust check', async () => {
    const declared: AppPluginUiPermissions = {
      network: ['https://api.example.com'],
      sandbox: ['openExternal'],
      scopes: ['tools:register'],
    };
    const preview: AppPluginCapabilities = {
      target: {
        id: 'canvas-studio',
        displayName: 'Canvas Studio',
        version: '0.1.0',
        description: 'Visual studio workbench',
        hookCount: 1,
      },
      skills: [],
      mcpServers: [],
      trustLevel: 'local-process',
      ui: {
        apiVersion: 1,
        main: './dist/index.js',
        entryPath: 'dist/index.js',
        trustLevel: 'local-process',
        pages: [{ id: 'studio', title: 'Studio Canvas' }],
        permissions: declared,
      },
    };
    fakes.previewSource.mockResolvedValue(preview);

    const pendingReq = ref<CustomPluginConfirmRequest | null>(null);
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp({
      render: () =>
        h('div', [
          h(AddPluginDialog, {
            open: true,
            suspended: pendingReq.value !== null,
            onConfirmInstall: (req: CustomPluginConfirmRequest) => {
              pendingReq.value = req;
            },
          }),
          h(PluginPermissionDialog, {
            open: pendingReq.value !== null,
            pluginName: pendingReq.value?.pluginDisplayName ?? '',
            version: pendingReq.value?.version,
            description: pendingReq.value?.description,
            source: pendingReq.value?.source,
            permissions: pendingReq.value?.permissions,
            ui: pendingReq.value?.ui,
            trustLevel: pendingReq.value?.trustLevel,
            overwriteWarning: pendingReq.value?.overwriteWarning ?? false,
            overwriteExistingVersion: pendingReq.value?.overwriteExistingVersion ?? false,
            onConfirm: async (payload: { trustLocalProcess: boolean }) => {
              await fakes.installSource(pendingReq.value!.source, {
                overwrite: true,
                grantPermissions: true,
                trustLocalProcess: payload.trustLocalProcess,
              });
              pendingReq.value = null;
            },
            onCancel: () => {
              pendingReq.value = null;
            },
          }),
        ]),
    });
    app.use(createKimiI18n('en'));
    app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
    app.mount(host);
    await settle();

    const input = document.body.querySelector<HTMLInputElement>('input')!;
    input.value = '/tmp/canvas-studio';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();

    const form = document.body.querySelector<HTMLFormElement>('#plugin-custom-install-form')!;
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle();

    expect(fakes.installSource).not.toHaveBeenCalled();

    const permDialog = document.body.querySelector('.plugin-permission-dialog')!;
    expect(permDialog).not.toBeNull();
    expect(permDialog.textContent).toContain('Provides: Sidebar page · Agent tools');
    expect(permDialog.textContent).toContain('Access network service (api.example.com)');
    expect(permDialog.textContent).toContain('Open external links');
    expect(document.body.querySelector('[data-testid="plugin-local-process-warning"]')).not.toBeNull();

    const confirmBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="plugin-permission-confirm"]',
    )!;
    expect(confirmBtn.disabled).toBe(true);

    const trustCheckbox = document.body.querySelector<HTMLElement>(
      '[data-testid="plugin-local-process-checkbox"]',
    )!;
    (trustCheckbox.querySelector<HTMLInputElement>('input[type="checkbox"]') ?? trustCheckbox).click();
    await settle();

    expect(confirmBtn.disabled).toBe(false);
    confirmBtn.click();
    await settle();

    expect(fakes.installSource).toHaveBeenCalledExactlyOnceWith('/tmp/canvas-studio', {
      overwrite: true,
      grantPermissions: true,
      trustLocalProcess: true,
    });
    expect(fakes.shelfState.rowErrors[CUSTOM_INSTALL_ROW_ID]).toBeUndefined();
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

  it('renders unified Hero metadata, settings form, read-only capability summary without granular switches, and Clear data when dataDirBytes > 0', async () => {
    const declared: AppPluginUiPermissions = {
      network: ['https://api.example.com'],
      sandbox: ['clipboardRead'],
      scopes: ['commands:register'],
    };
    const governance: AppPluginUiGovernance = {
      pluginId: 'acme-board',
      trustLevel: 'sandbox',
      localProcessTrusted: false,
      declaredPermissions: declared,
      grantedPermissions: declared,
      pendingPermissions: {},
      hasPendingPermissions: false,
      disabledCapabilities: [],
      effectivePermissions: declared,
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
      commandCount: 1,
      hasErrors: false,
      source: 'local-path',
      origin: 'custom',
      installedAt: '2026-12-17T00:00:00.000Z',
      originalSource: '/tmp/acme-board',
      ui: {
        apiVersion: 1,
        main: './dist/index.js',
        entryPath: 'dist/index.js',
        panels: [{ id: 'p1', title: 'Panel 1' }],
        permissions: declared,
      },
      uiGovernance: governance,
    };

    const row: PluginViewModel = {
      id: 'acme-board',
      installId: 'acme-board',
      catalogEntry: {
        id: 'acme-board',
        tier: 'curated',
        displayName: 'Acme Board',
        source: 'https://extensions.example.com/acme-board.zip',
        homepage: 'https://acme.example.com/docs',
      },
      installedPlugin: summary,
      capabilityRequired: false,
      capabilityUnavailable: false,
      cloudOnly: false,
      official: false,
      displayName: 'Acme Board',
      shortDescription: 'Project tracker integration',
      updateAvailable: false,
    };

    fakes.updatePluginSettings.mockResolvedValue(governance);
    fakes.clearPluginData.mockResolvedValue({ ...governance, dataDirBytes: 0 });

    mountComponent(PluginDetails, { row, sourceView: 'installed' });
    await settle();

    const meta = document.body.querySelector('[data-testid="plugin-details-meta"]');
    expect(meta?.textContent).toContain('v1.1.0');
    expect(meta?.textContent).toContain('/tmp/acme-board');
    expect(meta?.textContent).toContain('Homepage');

    expect(document.body.querySelector('[data-plugin-capability]')).toBeNull();
    expect(document.body.querySelector('[data-testid="plugin-workspace-scope-row"]')).toBeNull();
    expect(document.body.querySelector('[data-testid="plugin-diagnostics-list"]')).toBeNull();

    expect(
      document.body.querySelector('[data-testid="plugin-details-entry-overview"]')?.textContent,
    ).toContain('Provides: Split panel · Slash commands');

    const usageRow = document.body.querySelector('[data-testid="plugin-data-usage-row"]');
    expect(usageRow?.textContent).toContain('2.0 KB');
    const clearBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="plugin-clear-data-btn"]',
    )!;
    clearBtn.click();
    await settle();
    expect(fakes.clearPluginData).toHaveBeenCalledWith('acme-board');

    const reloadBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="plugin-reload-btn"]',
    )!;
    reloadBtn.click();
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
    expect(section.textContent).toContain('Quota Usage');
    expect(section.textContent).toContain('26.6%');
    expect(section.querySelector('iframe')).toBeNull();
    expect(fakes.teardownSessionCardFrame).toHaveBeenCalledWith('quota-ext:quota');

    const headingBtn = section.querySelector<HTMLButtonElement>('.sipc-heading')!;
    headingBtn.click();
    await settle();

    expect(fakes.ensureSessionCardFrame).toHaveBeenCalledWith('quota-ext:quota');
    const iframe = section.querySelector<HTMLIFrameElement>('iframe.sipc-frame')!;
    expect(iframe.style.height).toBe('260px');

    headingBtn.click();
    await settle();
    expect(section.querySelector('iframe')).toBeNull();
  });

  it('renders Chinese aggregated permission summaries and inline overwrite warnings without raw code rows', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    const zhI18n = createKimiI18n({ locale: 'zh' });
    app = createApp({
      render: () =>
        h(PluginPermissionDialog, {
          open: true,
          pluginName: '扩展目录',
          version: '0.3.0',
          source: 'https://extensions.example.com/packages/kimi-work-0.3.0.zip',
          overwriteWarning: true,
          trustLevel: 'local-process',
          permissions: {
            scopes: ['plugins:manage', 'workspace:read', 'session:read', 'session:write'],
          },
        }),
    });
    app.use(zhI18n);
    app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
    app.mount(host);
    await settle();

    expect(document.body.textContent).toContain('来源：extensions.example.com');
    expect(document.body.textContent).toContain('读取并操作当前会话消息');
    expect(document.body.textContent).toContain('读取当前项目与分支会话摘要');
    expect(document.body.textContent).toContain('管理与安装扩展插件');
    expect(document.body.textContent).toContain('包含沙箱外本地后台进程');
    expect(document.body.textContent).toContain('允许此插件在本机运行不受沙箱限制的后台进程');
    expect(document.body.querySelector('[data-testid="plugin-overwrite-local-warning"]')).not.toBeNull();
    expect(document.body.textContent).not.toContain('workspace:read');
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
    img!.dispatchEvent(new Event('error'));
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
    expect(host!.querySelector<HTMLImageElement>('img.panel-tab-favicon')?.getAttribute('src')).toBe(svgDataUri);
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
    checkbox!.click();
    await settle();

    const confirmBtn = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="plugin-permission-confirm"]',
    )!;
    confirmBtn.click();
    await settle();

    expect(fakes.approvePendingPermissions).toHaveBeenCalledWith('first-proc', {
      localProcessTrusted: true,
    });
    expect(fakes.setEnabled).toHaveBeenCalledWith('first-proc', true);
    expect(host.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('true');
  });
});
