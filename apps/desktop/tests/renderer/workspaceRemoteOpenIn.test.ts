// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App, type VNode } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../src/renderer/i18n';
import { OpenInServiceKey } from '../../src/renderer/client/contracts';
import { panelApiKey } from '../../src/renderer/client/panel';
import type { AppHost, AppWorkspace } from '../../src/renderer/core/api';
import type { FileData } from '../../src/renderer/core/client/types';
import { clientPinia, hostsStore, sessionsStore, workspacesStore } from '../../src/renderer/client/stores';
import { initClientApi, resetClientApi } from '../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../src/renderer/client/testing/fakeKimiWebApi';
import { useWorkspaceViews } from '../../src/renderer/client/composables';
import { saveDefaultOpenInTarget } from '../../src/renderer/features';
import FilePreview from '../../src/renderer/features/FilePreview.vue';
import { createWorkspaceOpenIn } from '../../src/renderer/lib/workspaceOpenIn';
import ChatHeader from '../../src/renderer/components/chat/ChatHeader.vue';
import WorkspaceHome from '../../src/renderer/components/chat/WorkspaceHome.vue';

vi.mock('../../src/renderer/lib/browserOverlayMenu', () => ({
  registerBrowserOverlayMenu: () => ({ available: false, open: ref(false), close() {}, refresh() {}, toggle() {} }),
}));
vi.mock('../../src/renderer/composables/useNativeTerminal', () => ({
  useNativeTerminal: () => ({ available: true, open: ref(false), toggle: vi.fn() }),
}));

const LOCAL_WS = { id: 'ws-local', root: '/Users/dev/local-repo', name: 'local-repo', kind: 'managed', additionalDirs: [], sessionCount: 1 } as AppWorkspace;
const REMOTE_WS = { ...LOCAL_WS, id: 'ws-remote', root: '/srv/remote-repo', name: 'remote-repo', hostId: 'host-ssh-1' };

let app: App | null = null;
let rootEl: HTMLDivElement;
let bridge: {
  listOpenInApps: ReturnType<typeof vi.fn>;
  openInApp: ReturnType<typeof vi.fn>;
  openRemoteInApp: ReturnType<typeof vi.fn>;
};

async function openDropdownLabels(): Promise<string[]> {
  document.querySelector<HTMLButtonElement>('.open-in-caret')!.click();
  await nextTick();
  return Array.from(document.querySelectorAll<HTMLElement>('.open-in-menu .om-label')).map((el) => el.textContent ?? '');
}

function setupShell(renderChild: () => VNode) {
  const onRemoteOpenFailed = vi.fn();
  const { isLocalWorkspace, visibleWorkspace, activePanelRoot } = useWorkspaceViews();
  const { openInService, openWorkspaceInDefaultApp } = createWorkspaceOpenIn({
    isLocalWorkspace: () => isLocalWorkspace.value,
    remoteSshHost: () => {
      const hostId = visibleWorkspace.value?.hostId;
      return hostId === undefined ? undefined : hostsStore().hostFor(hostId)?.host?.trim() || undefined;
    },
    activeRoot: () => activePanelRoot.value,
    onRemoteOpenFailed,
  });
  app = createApp({ render: renderChild });
  app.use(clientPinia);
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(panelApiKey, undefined);
  app.provide(OpenInServiceKey, openInService);
  app.mount(rootEl);
  return { onRemoteOpenFailed, openWorkspaceInDefaultApp };
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  initClientApi(createFakeKimiWebApi());
  saveDefaultOpenInTarget('');
  rootEl = document.createElement('div');
  document.body.append(rootEl);
  hostsStore().byId = { 'host-ssh-1': { id: 'host-ssh-1', host: 'dev@sample-remote-box', status: 'connecting' } as AppHost };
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
  it.each([
    ['ChatHeader', () => ({ render: () => h(ChatHeader), toLocal: () => workspacesStore().selectWorkspace(LOCAL_WS.id) })],
    [
      'WorkspaceHome',
      () => {
        const hostId = ref<string | undefined>('host-ssh-1');
        return {
          render: () =>
            h(WorkspaceHome, { workspaceName: 'remote-repo', workspaceRoot: '/srv/remote-repo', workspaceHostId: hostId.value }),
          toLocal: () => {
            workspacesStore().selectWorkspace(LOCAL_WS.id);
            hostId.value = undefined;
          },
        };
      },
    ],
  ])('opens the SSH workspace directory from %s and reloads for local', async (_name, setup) => {
    workspacesStore().selectWorkspace(REMOTE_WS.id);
    const { render, toLocal } = setup();
    setupShell(render);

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

    toLocal();
    await vi.waitFor(async () => {
      expect(await openDropdownLabels()).toEqual(['VS Code', 'Cursor', 'Zed', 'Finder', 'Ghostty']);
    });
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

  it('keeps the file preview More actions download menu available when no native bridge is present', async () => {
    delete (window as unknown as { kimiDesktop?: unknown }).kimiDesktop;
    workspacesStore().selectWorkspace(LOCAL_WS.id);
    const csvFile: FileData = {
      path: 'notes.csv',
      content: 'col1,col2\n1,2',
      encoding: 'utf-8',
      mime: 'text/csv',
      isBinary: false,
      size: 13,
    };
    const downloadUrl = 'https://code-rc.example.com/devices/dev-1/api/v1/sessions/s1/fs/notes.csv:download';
    const downloads: string[] = [];
    const onDownload = (event: Event) => {
      const target = event.target as HTMLElement | null;
      if (!target?.matches('a[download]')) return;
      event.preventDefault();
      downloads.push((target as HTMLAnchorElement).href);
    };
    document.addEventListener('click', onDownload);
    try {
      setupShell(() =>
        h(FilePreview, {
          file: csvFile,
          loading: false,
          displayPath: '/Users/dev/local-repo/notes.csv',
          downloadUrl,
          externalActions: false,
        }),
      );
      await nextTick();

      expect(rootEl.querySelector('.open-in')).toBeNull();
      const moreActions = rootEl.querySelector<HTMLButtonElement>('button[aria-label="More actions"]');
      expect(moreActions).not.toBeNull();
      moreActions!.click();
      await nextTick();

      const items = Array.from(document.querySelectorAll<HTMLButtonElement>('.fp-menu button'));
      expect(items.map((el) => el.textContent?.trim())).toEqual(['Copy', 'Download']);
      items[1]!.click();
      expect(downloads).toEqual([downloadUrl]);
    } finally {
      document.removeEventListener('click', onDownload);
    }
  });
});
