// @vitest-environment jsdom
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue';
import { createPinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';
import { getIcon, type IconName } from '../../src/renderer/ui/icons/icons';
import { initClientApi } from '../../src/renderer/client/client';
import { __resetPluginsForTests, usePanelTabs, usePlugins } from '../../src/renderer/client/composables';
import { panelApiKey } from '../../src/renderer/client/panel';
import {
  __resetUiPluginHostForTests,
  attachUiPluginPort,
  reportPluginSandboxCrash,
  startUiPluginHost,
  useUiPlugins,
} from '../../src/renderer/client/plugins';
import { createFakeKimiWebApi, showOnlyWorkspace } from '../../src/renderer/client/testing';

vi.mock('../../src/renderer/client/composables', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<typeof import('../../src/renderer/client/composables')>()),
    useConversationStatus: () => ({ status: ref({ cwd: '/workspace' }) }),
    useSideChat: () => ({
      sideChatRunningOf: () => false,
      sideChatSendingOf: () => false,
      sideChatTurnsOf: () => [],
      sideChatTargetsOfSession: () => [],
      closeSideChat: vi.fn(),
      openSideChatOn: vi.fn(async () => ({ target: null, sent: false })),
    }),
    usePromptPipeline: () => ({ startSessionAndOpenSideChat: vi.fn(async () => null) }),
    useMainTranscript: () => ({ turns: vue.ref([]) }),
    useConversations: () => ({
      auxiliaryConversations: {
        getEntry: vi.fn(() => undefined),
        activate: vi.fn(),
        deactivate: vi.fn(),
        loadOlder: vi.fn(async () => {}),
      },
    }),
    useTaskViews: () => ({ activeAppTasks: vue.ref([]) }),
    useActiveSession: () => ({ activeSessionId: vue.ref('session-1') }),
  };
});
vi.mock('../../src/renderer/core/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/core/composables')>();
  return { ...actual, useAppearance: () => ({ fontScale: ref('medium') }) };
});

vi.mock('../../src/renderer/markdown', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/renderer/markdown')>()),
  Markdown: { render: () => null },
}));

vi.mock('../../src/renderer/composables/useNativeTerminal', () => ({
  useNativeTerminal: () => ({
    available: false,
    allTabs: ref([]),
    panelTabOf: () => undefined,
    moveTabToBottom: () => null,
    inspect: () => ({}),
  }),
}));

vi.mock('../../src/renderer/lib/browserOverlayMenu', () => ({
  registerBrowserOverlayMenu: () => ({
    available: false,
    open: ref(false),
    dispose() {},
    close() {},
    toggle() {},
    show() {},
    refresh() {},
  }),
}));

vi.mock('../../src/renderer/components/terminal/PanelTermTab.vue', () => ({
  default: defineComponent({ render: () => null }),
}));

import PanelTabs from '../../src/renderer/components/panel/PanelTabs.vue';

describe('PanelTabs plugin crash bar dismiss', () => {
  let app: App | null = null;
  let host: HTMLDivElement | null = null;

  beforeEach(() => {
    __resetUiPluginHostForTests();
    __resetPluginsForTests();
    initClientApi(
      createFakeKimiWebApi({
        reportPluginDiagnostic: vi.fn(async () => ({ ok: true as const })),
      }),
    );
    showOnlyWorkspace('workspace-1');
    localStorage.clear();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
        unobserve() {}
      },
    );
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }));
    host = document.createElement('div');
    document.body.append(host);
  });

  afterEach(() => {
    app?.unmount();
    app = null;
    host?.remove();
    host = null;
    __resetUiPluginHostForTests();
    __resetPluginsForTests();
    localStorage.clear();
  });

  it('clears pluginCrashErrors[pluginId] when clicking plugin-crash-dismiss-btn in PanelTabs', async () => {
    usePlugins().state.uiPluginsEnabled = true;
    usePlugins().state.installed = [
      {
        id: 'acme-board',
        displayName: 'Acme Board',
        version: '1.0.0',
        enabled: true,
        state: 'ok',
        skillCount: 0,
        mcpServerCount: 0,
        enabledMcpServerCount: 0,
        hookCount: 0,
        commandCount: 0,
        hasErrors: false,
        source: 'git',
        origin: 'custom',
        installedAt: '2026-12-01T00:00:00.000Z',
        ui: {
          panels: [{ id: 'sidebar', title: 'Board Panel' }],
        },
      },
    ];

    startUiPluginHost({ theme: () => 'light', locale: () => 'en' });
    const fakePort = {
      postMessage: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      start: vi.fn(),
      close: vi.fn(),
    };
    attachUiPluginPort(
      {
        pluginId: 'acme-board',
        displayName: 'Acme Board',
        manifest: {
          panels: [{ id: 'sidebar', title: 'Board Panel' }],
        },
      },
      fakePort,
    );

    const panel = usePanelTabs({
      client: {
        activeSessionId: ref('session-1'),
        turns: ref([]),
        activeAppTasks: ref([]),
        auxiliaryConversations: {
          getEntry: vi.fn(() => undefined),
          activate: vi.fn(),
          deactivate: vi.fn(),
          loadOlder: vi.fn(async () => {}),
        },
        getDraftPromotion: vi.fn(() => null),
        startSessionAndOpenSideChat: vi.fn(async () => null),
        openSideChatOn: vi.fn(async () => ({ target: null, sent: false })),
        closeSideChat: vi.fn(),
        sideChatTargetsOfSession: vi.fn(() => []),
      } as never,
      sideWidth: ref(280),
      t: (key) => key,
    });

    const uiPlugins = useUiPlugins();
    const entry = uiPlugins.panels.value.find((item) => item.key === 'acme-board:sidebar')!;
    expect(entry).toBeDefined();
    panel.openPluginPanel({
      pluginId: entry.pluginId,
      panelId: entry.id,
      title: entry.title,
      expandable: entry.expandable,
    });

    reportPluginSandboxCrash('acme-board', 'Temporary hydration glitch');
    expect(uiPlugins.pluginCrashErrors['acme-board']).toBe('Temporary hydration glitch');

    app = createApp(
      defineComponent({
        render: () =>
          h(PanelTabs, {
            activeProjectId: undefined,
            project: undefined,
            panel,
            filePreview: {
              previewLoadStartedSeq: ref(0),
              previewLoadedSeq: ref(0),
              previewTarget: ref(null),
              openFilePreview: vi.fn(async () => {}),
              closeFilePreview: vi.fn(),
            } as never,
            onOpenMedia: vi.fn(),
            onOpenBtw: vi.fn(),
            onOpenTerm: vi.fn(),
            canOpenTerm: false,
            canOpenBrowser: false,
            browserOccluded: false,
            onQuoteAction: vi.fn(),
          }),
      }),
    );
    app.use(createPinia());
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(IconResolverKey, (name: string) => getIcon(name as IconName)?.component);
    app.provide(panelApiKey, undefined);
    app.mount(host!);
    await nextTick();

    const crashBar = host!.querySelector('.pt-plugin-bar.is-crash');
    expect(crashBar).not.toBeNull();
    const dismissBtn = host!.querySelector<HTMLButtonElement>(
      '[data-testid="plugin-crash-dismiss-btn"]',
    );
    expect(dismissBtn).not.toBeNull();

    dismissBtn!.click();
    await nextTick();

    expect(uiPlugins.pluginCrashErrors['acme-board']).toBeUndefined();
    expect(host!.querySelector('.pt-plugin-bar.is-crash')).toBeNull();
  });

  it('places plugin-panel-reload-btn inside the top tab bar without rendering a 32px .pt-plugin-bar for healthy local-path plugins', async () => {
    usePlugins().state.uiPluginsEnabled = true;
    usePlugins().state.installed = [
      {
        id: 'local-workbench',
        displayName: 'Local Workbench',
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
        originalSource: '/workspace/local-workbench',
        origin: 'custom',
        installedAt: '2026-12-01T00:00:00.000Z',
        ui: {
          panels: [{ id: 'inspector', title: 'Local Inspector' }],
        },
      },
    ];

    startUiPluginHost({ theme: () => 'light', locale: () => 'en' });
    const fakePort = {
      postMessage: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      start: vi.fn(),
      close: vi.fn(),
    };
    attachUiPluginPort(
      {
        pluginId: 'local-workbench',
        displayName: 'Local Workbench',
        manifest: {
          panels: [{ id: 'inspector', title: 'Local Inspector' }],
        },
      },
      fakePort,
    );

    const panel = usePanelTabs({
      client: {
        activeSessionId: ref('session-1'),
        turns: ref([]),
        activeAppTasks: ref([]),
        auxiliaryConversations: {
          getEntry: vi.fn(() => undefined),
          activate: vi.fn(),
          deactivate: vi.fn(),
          loadOlder: vi.fn(async () => {}),
        },
        getDraftPromotion: vi.fn(() => null),
        startSessionAndOpenSideChat: vi.fn(async () => null),
        openSideChatOn: vi.fn(async () => ({ target: null, sent: false })),
        closeSideChat: vi.fn(),
        sideChatTargetsOfSession: vi.fn(() => []),
      } as never,
      sideWidth: ref(280),
      t: (key) => key,
    });

    const uiPlugins = useUiPlugins();
    const entry = uiPlugins.panels.value.find((item) => item.key === 'local-workbench:inspector')!;
    expect(entry).toBeDefined();
    panel.openPluginPanel({
      pluginId: entry.pluginId,
      panelId: entry.id,
      title: entry.title,
      expandable: entry.expandable,
    });

    app = createApp(
      defineComponent({
        render: () =>
          h(PanelTabs, {
            activeProjectId: undefined,
            project: undefined,
            panel,
            filePreview: {
              previewLoadStartedSeq: ref(0),
              previewLoadedSeq: ref(0),
              previewTarget: ref(null),
              openFilePreview: vi.fn(async () => {}),
              closeFilePreview: vi.fn(),
            } as never,
            onOpenMedia: vi.fn(),
            onOpenBtw: vi.fn(),
            onOpenTerm: vi.fn(),
            canOpenTerm: false,
            canOpenBrowser: false,
            browserOccluded: false,
            onQuoteAction: vi.fn(),
          }),
      }),
    );
    app.use(createPinia());
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(IconResolverKey, (name: string) => getIcon(name as IconName)?.component);
    app.provide(panelApiKey, undefined);
    app.mount(host!);
    await nextTick();

    expect(host!.querySelector('.pt-plugin-bar')).toBeNull();
    const hostSlot = host!.querySelector('.pt-plugin-host-slot');
    expect(hostSlot).not.toBeNull();
    expect(hostSlot?.classList.contains('has-bar')).toBe(false);

    const headerReloadBtn = host!.querySelector<HTMLButtonElement>(
      '.panel-tab-bar .ptb-tail [data-testid="plugin-panel-reload-btn"]',
    );
    expect(headerReloadBtn).not.toBeNull();
  });
});
