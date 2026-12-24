// @vitest-environment jsdom
import { createApp, h, nextTick, ref, unref, type App, type Ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { OpenInServiceKey, OpenWithDefaultAppKey, type OpenInService } from '../../../src/renderer/client/contracts';
import type { AppHost } from '../../../src/renderer/core/api';
import type { FileData } from '../../../src/renderer/core/client/types';
import { hostsStore } from '../../../src/renderer/client/stores/hosts';
import FilePreview from '../../../src/renderer/features/FilePreview.vue';

const fakes = vi.hoisted(() => ({
  setWorkspace: (_local: boolean, _hostId?: string): void => {},
  pushWarning: vi.fn(),
}));

vi.mock('../../../src/renderer/client/composables/useWorkspaceViews', async (importOriginal) => {
  const { computed: vueComputed, ref: vueRef } = await import('vue');
  const localFiles = vueRef(true);
  const hostId = vueRef<string | undefined>(undefined);
  fakes.setWorkspace = (nextLocal: boolean, nextHostId?: string) => {
    localFiles.value = nextLocal;
    hostId.value = nextHostId;
  };
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/composables/useWorkspaceViews')>()),
    useWorkspaceViews: () => ({
      isLocalWorkspace: vueComputed(() => localFiles.value),
      activeWorkspaceId: vueComputed(() => null),
      visibleWorkspace: vueComputed(() =>
        hostId.value === undefined ? null : { id: 'ws1', hostId: hostId.value },
      ),
      mergedWorkspaces: vueComputed(() => []),
      workspaceRecencyKeys: vueComputed(() => new Map()),
    }),
  };
});

vi.mock('../../../src/renderer/client/stores/warnings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/renderer/client/stores/warnings')>()),
  useWarningsStore: () => ({ pushWarning: fakes.pushWarning }),
}));

vi.mock('../../../src/renderer/markdown', () => ({
  Markdown: { render: () => null },
}));

vi.mock('../../../src/renderer/features/HighlightedCode.vue', () => ({
  default: { render: () => null },
}));

interface BridgeMock {
  listOpenInApps: ReturnType<typeof vi.fn>;
  openInApp: ReturnType<typeof vi.fn>;
  openRemoteInApp: ReturnType<typeof vi.fn>;
}

const REMOTE_FILE = '/srv/sample-notes-app/notes.md';
const TEXT_FILE: FileData = {
  path: REMOTE_FILE,
  content: 'sample note body',
  encoding: 'utf-8',
  mime: 'text/markdown',
  isBinary: false,
  size: 15,
};

let app: App | null = null;
let host: HTMLDivElement;
let bridge: BridgeMock;

function localService(): OpenInService & { catalog: ReturnType<typeof vi.fn>; open: ReturnType<typeof vi.fn> } {
  return {
    catalog: vi.fn(async () => [{ id: 'typora', label: 'Typora' }]),
    open: vi.fn(async () => true),
    icon: () => 'data:image/png;base64,icon',
  };
}

async function mountPreview(options: {
  local: boolean;
  line?: number;
  service?: OpenInService;
  openWithDefaultApp?: (path: string) => Promise<boolean>;
  file?: FileData | null;
  error?: string;
  loading?: boolean;
  displayPath?: string | Ref<string>;
  downloadUrl?: string;
}) {
  fakes.setWorkspace(options.local, options.local ? undefined : 'host-ssh-1');
  host = document.createElement('div');
  document.body.append(host);
  const service = options.service ?? localService();
  app = createApp({
    render: () =>
      h(FilePreview, {
        file: options.file === undefined ? TEXT_FILE : options.file,
        error: options.error,
        loading: options.loading ?? false,
        displayPath: unref(options.displayPath) ?? REMOTE_FILE,
        downloadUrl: options.downloadUrl,
        line: options.line,
        externalActions: options.local,
      }),
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(OpenInServiceKey, service);
  if (options.openWithDefaultApp !== undefined) {
    app.provide(OpenWithDefaultAppKey, options.openWithDefaultApp);
  }
  app.mount(host);
  await nextTick();
  return { host, service };
}

async function openDropdownAndLabels(): Promise<{ labels: string[]; buttons: HTMLButtonElement[] }> {
  const caret = document.querySelector<HTMLButtonElement>('.open-in-caret');
  expect(caret).not.toBeNull();
  caret!.click();
  await nextTick();
  const labels = Array.from(document.querySelectorAll<HTMLElement>('.open-in-menu .om-label'));
  return {
    labels: labels.map((el) => el.textContent ?? ''),
    buttons: labels.map((el) => el.closest('button')!),
  };
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  fakes.pushWarning.mockReset();
  hostsStore().byId = {
    'host-ssh-1': { id: 'host-ssh-1', host: 'dev@sample-remote-box' } as AppHost,
  };
  bridge = {
    listOpenInApps: vi.fn(async () => [
      { id: 'vscode', label: 'VS Code' },
      { id: 'vscode-insiders', label: 'VS Code Insiders' },
      { id: 'cursor', label: 'Cursor' },
      { id: 'zed', label: 'Zed' },
      { id: 'finder', label: 'Finder' },
      { id: 'typora', label: 'Typora' },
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
  delete (window as unknown as { kimiDesktop?: unknown }).kimiDesktop;
  vi.unstubAllGlobals();
});

describe('FilePreview Open in for SSH workspaces', () => {
  it('keeps local workspace catalog and open calls unchanged', async () => {
    const { host: root, service } = await mountPreview({ local: true, line: 4 });
    await vi.waitFor(() => expect(root.querySelector('.open-in-main')).not.toBeNull());

    root.querySelector<HTMLButtonElement>('.open-in-main')!.click();
    await vi.waitFor(() =>
      expect(service.open).toHaveBeenCalledExactlyOnceWith('typora', { path: REMOTE_FILE }),
    );

    expect(service.catalog).toHaveBeenCalledWith('file', REMOTE_FILE);
    expect(bridge.openInApp).not.toHaveBeenCalled();
    expect(bridge.openRemoteInApp).not.toHaveBeenCalled();
  });

  it('lists only installed whitelisted remote editors and opens with ssh host and line', async () => {
    bridge.listOpenInApps.mockResolvedValue([
      { id: 'vscode', label: 'VS Code' },
      { id: 'cursor', label: 'Cursor' },
      { id: 'finder', label: 'Finder' },
      { id: 'typora', label: 'Typora' },
      { id: 'iterm', label: 'iTerm2' },
    ]);
    const { host: root, service } = await mountPreview({ local: false, line: 4 });

    await vi.waitFor(() => expect(root.querySelector('.open-in')).not.toBeNull());
    expect(root.querySelector('button[aria-label="Copy path"]')).toBeNull();
    expect(bridge.listOpenInApps).toHaveBeenCalledWith(REMOTE_FILE);

    const menu = await openDropdownAndLabels();
    expect(menu.labels).toEqual(['VS Code', 'Cursor']);

    menu.buttons[1]!.click();
    await vi.waitFor(() =>
      expect(bridge.openRemoteInApp).toHaveBeenCalledExactlyOnceWith({
        appId: 'cursor',
        path: REMOTE_FILE,
        host: 'dev@sample-remote-box',
        line: 4,
      }),
    );
    expect(service.open).not.toHaveBeenCalled();
    expect(bridge.openInApp).not.toHaveBeenCalled();
  });

  it('omits line from remote open request when preview has no line', async () => {
    bridge.listOpenInApps.mockResolvedValue([{ id: 'zed', label: 'Zed' }]);
    const { host: root } = await mountPreview({ local: false });

    await vi.waitFor(() => expect(root.querySelector('.open-in-main')).not.toBeNull());
    root.querySelector<HTMLButtonElement>('.open-in-main')!.click();

    await vi.waitFor(() =>
      expect(bridge.openRemoteInApp).toHaveBeenCalledExactlyOnceWith({
        appId: 'zed',
        path: REMOTE_FILE,
        host: 'dev@sample-remote-box',
      }),
    );
  });

  it('does not render an empty OpenInMenu when none of the four editors is installed', async () => {
    bridge.listOpenInApps.mockResolvedValue([
      { id: 'finder', label: 'Finder' },
      { id: 'typora', label: 'Typora' },
    ]);
    const { host: root } = await mountPreview({ local: false });

    await vi.waitFor(() => expect(root.querySelector('button[aria-label="Copy path"]')).not.toBeNull());
    expect(root.querySelector('.open-in')).toBeNull();
  });

  it('pushes a warning with error detail when remote open fails', async () => {
    bridge.listOpenInApps.mockResolvedValue([{ id: 'vscode', label: 'VS Code' }]);
    bridge.openRemoteInApp.mockResolvedValue({ ok: false, error: 'Failed to open URI' });
    const { host: root } = await mountPreview({ local: false });

    await vi.waitFor(() => expect(root.querySelector('.open-in-main')).not.toBeNull());
    root.querySelector<HTMLButtonElement>('.open-in-main')!.click();

    await vi.waitFor(() => expect(fakes.pushWarning).toHaveBeenCalledOnce());
    expect(fakes.pushWarning).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: 'warning',
        message: 'Failed to open URI',
      }),
    );
  });

  it('keeps copy content and download in the more-actions menu alongside Open in for SSH previews', async () => {
    bridge.listOpenInApps.mockResolvedValue([{ id: 'vscode', label: 'VS Code' }]);
    const { host: root } = await mountPreview({
      local: false,
      downloadUrl: 'http://127.0.0.1:58627/files/notes.md',
    });

    await vi.waitFor(() => expect(root.querySelector('.open-in')).not.toBeNull());
    const moreButton = root.querySelector<HTMLButtonElement>('button[aria-label="More actions"]');
    expect(moreButton).not.toBeNull();
    moreButton!.click();
    await nextTick();

    const labels = Array.from(root.querySelectorAll('.fp-menu button')).map((el) => el.textContent?.trim());
    expect(labels).toEqual(['Copy', 'Download']);
  });

  it('keeps the more-actions menu hidden for local desktop previews with Open in', async () => {
    const { host: root } = await mountPreview({
      local: true,
      downloadUrl: 'http://127.0.0.1:58627/files/notes.md',
    });

    await vi.waitFor(() => expect(root.querySelector('.open-in-main')).not.toBeNull());
    expect(root.querySelector('button[aria-label="More actions"]')).toBeNull();
  });

  it('hides Open in for SSH previews when the target path is not a POSIX absolute path', async () => {
    bridge.listOpenInApps.mockResolvedValue([{ id: 'vscode', label: 'VS Code' }]);
    const displayPath = ref(REMOTE_FILE);
    const { host: root } = await mountPreview({
      local: false,
      file: null,
      loading: true,
      displayPath,
    });

    await vi.waitFor(() => expect(root.querySelector('.open-in')).not.toBeNull());
    for (const nonPosixPath of ['notes.md', 'C:\\work\\notes.md', '\\\\server\\share\\notes.md']) {
      displayPath.value = nonPosixPath;
      await nextTick();
      expect(root.querySelector('.open-in')).toBeNull();
      expect(root.querySelector('button[aria-label="Copy path"]')).not.toBeNull();
    }
  });

  it('reloads OpenInMenu catalog when switching from SSH workspace to local workspace', async () => {
    bridge.listOpenInApps.mockResolvedValue([{ id: 'vscode', label: 'VS Code' }]);
    const { host: root, service } = await mountPreview({ local: false });

    await vi.waitFor(() => expect(root.querySelector('.open-in-caret')).not.toBeNull());
    const remoteMenu = await openDropdownAndLabels();
    expect(remoteMenu.labels).toEqual(['VS Code']);

    fakes.setWorkspace(true, undefined);
    await nextTick();

    await vi.waitFor(() => expect(service.catalog).toHaveBeenCalledWith('file', REMOTE_FILE));
    const localMenu = await openDropdownAndLabels();
    expect(localMenu.labels).toEqual(['Typora']);
  });

  it('passes target filePath when querying remote editors so PDF previews hide code editors', async () => {
    bridge.listOpenInApps.mockImplementation(async (filePath?: string) =>
      filePath?.endsWith('.pdf')
        ? [{ id: 'preview', label: 'Preview', preferred: true }, { id: 'finder', label: 'Finder' }]
        : [{ id: 'vscode', label: 'VS Code' }],
    );
    const displayPath = ref('/srv/docs/manual.pdf');
    const { host: root } = await mountPreview({
      local: false,
      file: null,
      loading: true,
      displayPath,
    });

    await vi.waitFor(() => expect(bridge.listOpenInApps).toHaveBeenCalledWith('/srv/docs/manual.pdf'));
    expect(root.querySelector('.open-in')).toBeNull();
    expect(root.querySelector('button[aria-label="Copy path"]')).not.toBeNull();

    displayPath.value = REMOTE_FILE;
    await vi.waitFor(() => expect(root.querySelector('.open-in')).not.toBeNull());
  });

  it('hides Open in default app for Office documents in SSH workspaces', async () => {
    const officeFile: FileData = {
      path: '/srv/docs/report.docx',
      content: '',
      encoding: 'base64',
      mime: 'application/octet-stream',
      isBinary: true,
      size: 4096,
    };
    const openWithDefaultApp = vi.fn(async () => true);
    const { host: root } = await mountPreview({
      local: false,
      file: officeFile,
      displayPath: officeFile.path,
      openWithDefaultApp,
    });

    await nextTick();
    expect(root.textContent).not.toContain('Open in default app');
  });
});
