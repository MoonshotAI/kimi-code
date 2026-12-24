// @vitest-environment jsdom
import { computed, createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../src/renderer/i18n';
import { OpenInServiceKey } from '../../src/renderer/client/contracts';
import { panelApiKey } from '../../src/renderer/client/panel';
import type { AppHost, AppWorkspace } from '../../src/renderer/core/api';
import { hostsStore, sessionsStore, workspacesStore } from '../../src/renderer/client/stores';
import { initClientApi, resetClientApi } from '../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../src/renderer/client/testing/fakeKimiWebApi';
import { useWorkspaceViews } from '../../src/renderer/client/composables';
import { saveDefaultOpenInTarget } from '../../src/renderer/features';
import { createWorkspaceOpenIn } from '../../src/renderer/lib/workspaceOpenIn';
import ChatHeader from '../../src/renderer/components/chat/ChatHeader.vue';
import WorkspaceHome from '../../src/renderer/components/chat/WorkspaceHome.vue';

const mocks = vi.hoisted(() => ({
  client: null as unknown,
}));

vi.mock('../../src/renderer/client/client', () => ({
  useKimiWebClient: () => mocks.client,
}));

vi.mock('../../src/renderer/lib/browserOverlayMenu', () => ({
  registerBrowserOverlayMenu: () => ({
    available: false,
    open: ref(false),
    close() {},
    refresh() {},
    toggle() {},
  }),
}));

vi.mock('../../src/renderer/composables/useNativeTerminal', () => ({
  useNativeTerminal: () => ({ available: true, open: ref(false), toggle: vi.fn() }),
}));

interface BridgeMock {
  listOpenInApps: ReturnType<typeof vi.fn>;
  openInApp: ReturnType<typeof vi.fn>;
  openRemoteInApp: ReturnType<typeof vi.fn>;
}

const LOCAL_WS: AppWorkspace = {
  id: 'ws-local',
  root: '/Users/dev/local-repo',
  name: 'local-repo',
  kind: 'managed',
  additionalDirs: [],
  sessionCount: 1,
};

const REMOTE_WS: AppWorkspace = {
  id: 'ws-remote',
  root: '/srv/remote-repo',
  name: 'remote-repo',
  hostId: 'host-ssh-1',
  kind: 'managed',
  additionalDirs: [],
  sessionCount: 1,
};

let app: App | null = null;
let rootEl: HTMLDivElement;
let bridge: BridgeMock;

async function openDropdownLabels(): Promise<string[]> {
  const caret = document.querySelector<HTMLButtonElement>('.open-in-caret');
  expect(caret).not.toBeNull();
  caret!.click();
  await nextTick();
  return Array.from(document.querySelectorAll<HTMLElement>('.open-in-menu .om-label')).map(
    (el) => el.textContent ?? '',
  );
}

function setupShell(renderChild: () => ReturnType<typeof h>) {
  const onRemoteOpenFailed = vi.fn();
  mocks.client = {
    activeSessionId: computed(() => sessionsStore().activeSessionId ?? ''),
    activeSessionArchived: ref(false),
    activeSessionEnvironment: ref('local'),
  };
  app = createApp({
    setup() {
      const { isLocalWorkspace, visibleWorkspace, activePanelRoot } = useWorkspaceViews();
      const workspaceOpenIn = createWorkspaceOpenIn({
        isLocalWorkspace: () => isLocalWorkspace.value,
        remoteSshHost: () => {
          const hostId = visibleWorkspace.value?.hostId;
          return hostId === undefined ? undefined : hostsStore().hostFor(hostId)?.host?.trim() || undefined;
        },
        activeRoot: () => activePanelRoot.value,
        onRemoteOpenFailed,
      });
      return { workspaceOpenIn };
    },
    render() {
      return renderChild();
    },
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(panelApiKey, undefined);

  let openWorkspaceInDefaultApp!: () => Promise<void>;
  app.mixin({
    beforeCreate() {
      const exposed = (this.$root as unknown as { workspaceOpenIn?: ReturnType<typeof createWorkspaceOpenIn> })
        ?.workspaceOpenIn;
      if (exposed && this === this.$root) {
        this.$.provides[OpenInServiceKey as symbol] = exposed.openInService;
        openWorkspaceInDefaultApp = exposed.openWorkspaceInDefaultApp;
      }
    },
  });

  app.mount(rootEl);
  return { onRemoteOpenFailed, openWorkspaceInDefaultApp: () => openWorkspaceInDefaultApp() };
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  initClientApi(createFakeKimiWebApi());
  saveDefaultOpenInTarget('');
  rootEl = document.createElement('div');
  document.body.append(rootEl);
  hostsStore().byId = {
    'host-ssh-1': { id: 'host-ssh-1', host: 'dev@sample-remote-box', status: 'connecting' } as AppHost,
  };
  workspacesStore().workspaces = [LOCAL_WS, REMOTE_WS];
  workspacesStore().hiddenWorkspaceIds = [];
  workspacesStore().sessionsHasMoreByWorkspace = {};
  sessionsStore().setSessions([]);
  bridge = {
    listOpenInApps: vi.fn(async () => [
      { id: 'vscode', label: 'VS Code' },
      { id: 'cursor', label: 'Cursor' },
      { id: 'zed', label: 'Zed' },
      { id: 'finder', label: 'Finder' },
      { id: 'ghostty', label: 'Ghostty' },
    ]),
    openInApp: vi.fn(async () => ({ ok: true })),
    openRemoteInApp: vi.fn(async () => ({ ok: true })),
  };
  (window as unknown as { kimiDesktop?: unknown }).kimiDesktop = bridge;
});

afterEach(() => {
  app?.unmount();
  app = null;
  document.body.innerHTML = '';
  workspacesStore().workspaces = [];
  workspacesStore().storedActiveWorkspaceId = null;
  hostsStore().byId = {};
  saveDefaultOpenInTarget('');
  delete (window as unknown as { kimiDesktop?: unknown }).kimiDesktop;
  resetClientApi();
  vi.unstubAllGlobals();
});

describe('Workspace-level Open in for SSH workspaces', () => {
  it('opens the SSH workspace directory from ChatHeader and reloads catalog when switching workspaces', async () => {
    workspacesStore().selectWorkspace(REMOTE_WS.id);
    setupShell(() => h(ChatHeader));

    await vi.waitFor(() => expect(rootEl.querySelector('.open-in-main')).not.toBeNull());
    expect(await openDropdownLabels()).toEqual(['VS Code', 'Cursor', 'Zed']);

    rootEl.querySelector<HTMLButtonElement>('.open-in-main')!.click();
    await vi.waitFor(() =>
      expect(bridge.openRemoteInApp).toHaveBeenCalledExactlyOnceWith({
        appId: 'vscode',
        host: 'dev@sample-remote-box',
        path: '/srv/remote-repo',
        isDirectory: true,
      }),
    );
    expect(bridge.openInApp).not.toHaveBeenCalled();

    workspacesStore().selectWorkspace(LOCAL_WS.id);
    await nextTick();
    await vi.waitFor(async () => {
      const caret = document.querySelector<HTMLButtonElement>('.open-in-caret');
      expect(caret).not.toBeNull();
      caret!.click();
      await nextTick();
      const labels = Array.from(document.querySelectorAll<HTMLElement>('.open-in-menu .om-label')).map(
        (el) => el.textContent ?? '',
      );
      expect(labels).toEqual(['VS Code', 'Cursor', 'Zed', 'Finder', 'Ghostty']);
    });
  });

  it('opens the SSH workspace directory from WorkspaceHome and hides for non-POSIX remote paths', async () => {
    workspacesStore().selectWorkspace(REMOTE_WS.id);
    const rootRef = ref('/srv/remote-repo');
    setupShell(() =>
      h(WorkspaceHome, {
        workspaceName: 'remote-repo',
        workspaceRoot: rootRef.value,
        workspaceHostId: 'host-ssh-1',
      }),
    );

    await vi.waitFor(() => expect(rootEl.querySelector('.open-in-main')).not.toBeNull());
    expect(await openDropdownLabels()).toEqual(['VS Code', 'Cursor', 'Zed']);

    rootEl.querySelector<HTMLButtonElement>('.open-in-main')!.click();
    await vi.waitFor(() =>
      expect(bridge.openRemoteInApp).toHaveBeenCalledExactlyOnceWith({
        appId: 'vscode',
        host: 'dev@sample-remote-box',
        path: '/srv/remote-repo',
        isDirectory: true,
      }),
    );

    rootRef.value = 'C:\\work\\remote-repo';
    await nextTick();
    expect(rootEl.querySelector('.open-in')).toBeNull();
  });

  it('opens the SSH workspace via openWorkspaceInDefaultApp shortcut fallback and reports failures', async () => {
    workspacesStore().selectWorkspace(REMOTE_WS.id);
    saveDefaultOpenInTarget('ghostty');
    bridge.openRemoteInApp.mockResolvedValueOnce({ ok: false, error: 'URI handler missing' });

    const { openWorkspaceInDefaultApp, onRemoteOpenFailed } = setupShell(() => h('div'));
    await openWorkspaceInDefaultApp();

    expect(bridge.openRemoteInApp).toHaveBeenCalledExactlyOnceWith({
      appId: 'vscode',
      host: 'dev@sample-remote-box',
      path: '/srv/remote-repo',
      isDirectory: true,
    });
    expect(onRemoteOpenFailed).toHaveBeenCalledExactlyOnceWith('URI handler missing');
  });
});
